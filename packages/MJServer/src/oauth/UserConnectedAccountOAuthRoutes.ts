import crypto from 'node:crypto';
import express, { type Request, type Response, type Router } from 'express';
import { LogError, type UserInfo } from '@memberjunction/core';
import { GetImpersonationSession } from '../auth/impersonationGuard.js';
import { IsScopeLimitedPrincipal } from '../auth/scopeLimitedPrincipal.js';
import { CreateRouteRateLimiter } from '../rest/routeRateLimit.js';
import type { RouteRateLimitSettings } from '../routeRateLimitConfigUnits.js';
import { ResolveAllowedConnectedAccountOrigin } from './connectedAccountOrigins.js';
import {
    AssertOAuthStateSecretConfigured,
    BuildSanitizedProviderAuthorizeRedirectUrl,
    type ConnectedAccountProviderSlug,
    COOKIE_EXPIRATION_SECONDS,
    NormalizeConnectedAccountProvider,
    RedactSensitiveOAuthText,
    UserConnectedAccountOAuthService,
} from './UserConnectedAccountOAuthService.js';

/** Configuration options for {@link CreateUserConnectedAccountOAuthRouters}. */
export interface UserConnectedAccountOAuthRoutesOptions {
    Service?: UserConnectedAccountOAuthService;
    ResolveRedirectUri?: (slug: ConnectedAccountProviderSlug) => string;
    AllowedFrontendOrigins: readonly string[];
    PublicUrl?: string;
    RateLimits?: {
        Callback?: Partial<RouteRateLimitSettings>;
        Authenticated?: Partial<RouteRateLimitSettings>;
    };
}

/** Public (callback) and authenticated Express routers for per-user connected account OAuth. */
export interface UserConnectedAccountOAuthRouters {
    PublicRouter: Router;
    AuthenticatedRouter: Router;
    Service: UserConnectedAccountOAuthService;
}

const CALLBACK_BINDING_COOKIE_NAME = 'mj_oauth_cb';
/** 16 bytes (128 bits) of CSPRNG entropy per CSP Level 3 §8 nonce recommendation. */
const CSP_NONCE_BYTE_LENGTH = 16;
/** Standard OAuth 2.0 callback error codes safe to echo cleanly without attacker phishing text. */
const ALLOWED_OAUTH_CALLBACK_ERRORS = new Set<string>([
    'access_denied',
    'temporarily_unavailable',
    'server_error',
    'invalid_scope',
    'consent_required',
    'login_required',
    'interaction_required',
    'invalid_request',
    'unauthorized_client',
    'unsupported_response_type',
]);

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .replace(/\u2028/g, '&#x2028;')
        .replace(/\u2029/g, '&#x2029;');
}

function safeSerializeForScript(value: unknown): string {
    return JSON.stringify(value)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/\//g, '\\u002f')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

function readCookieValue(req: Request, cookieName: string): string | null {
    const raw = req.headers['cookie'];
    if (typeof raw !== 'string' || !raw.trim()) {
        return null;
    }
    for (const segment of raw.split(';')) {
        const eqIdx = segment.indexOf('=');
        if (eqIdx <= 0) {
            continue;
        }
        const name = segment.slice(0, eqIdx).trim();
        if (name !== cookieName) {
            continue;
        }
        const rawVal = segment.slice(eqIdx + 1).trim();
        try {
            return decodeURIComponent(rawVal);
        } catch (error) {
            LogError(
                `[UserConnectedAccountOAuth] Failed to decode cookie '${cookieName}': ${RedactSensitiveOAuthText(
                    error instanceof Error ? error.message : String(error)
                )}`
            );
            return rawVal;
        }
    }
    return null;
}

function shouldSetSecureCookie(req: Request, redirectUri?: string): boolean {
    if (req.secure || process.env['NODE_ENV'] === 'production') {
        return true;
    }
    const forwardedProto = req.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
    if (forwardedProto === 'https') {
        return true;
    }
    if (redirectUri) {
        try {
            if (new URL(redirectUri).protocol === 'https:') {
                return true;
            }
        } catch (error) {
            LogError(
                `[UserConnectedAccountOAuth] Could not parse redirect URI while determining cookie Secure attribute: ${RedactSensitiveOAuthText(
                    error instanceof Error ? error.message : String(error)
                )}`
            );
        }
    }
    return false;
}

function formatCallbackBindingCookie(params: {
    Value: string;
    Path: string;
    MaxAgeSeconds: number;
    Secure: boolean;
}): string {
    const safePath = (params.Path.replace(/[\r\n;\s]/g, '') || '/').startsWith('/')
        ? params.Path.replace(/[\r\n;\s]/g, '')
        : `/${params.Path.replace(/[\r\n;\s]/g, '')}`;
    const parts = [
        `${CALLBACK_BINDING_COOKIE_NAME}=${encodeURIComponent(params.Value)}`,
        `Path=${safePath}`,
        `Max-Age=${Math.max(0, Math.floor(params.MaxAgeSeconds))}`,
        'HttpOnly',
        'SameSite=Lax',
    ];
    if (params.Secure) {
        parts.push('Secure');
    }
    return parts.join('; ');
}

function setApiSecurityHeaders(res: Response): void {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
}

function setCallbackHtmlSecurityHeaders(res: Response, nonce: string): void {
    setApiSecurityHeaders(res);
    res.setHeader(
        'Content-Security-Policy',
        [
            "default-src 'none'",
            `script-src 'nonce-${nonce}'`,
            `style-src 'nonce-${nonce}'`,
            "frame-ancestors 'none'",
            "base-uri 'none'",
            "form-action 'none'",
        ].join('; ')
    );
}

function sendCallbackHtml(
    res: Response,
    statusCode: number,
    params: {
        Status: 'pending_completion' | 'error';
        Provider: string;
        Slug: string;
        Code?: string | null;
        State?: string | null;
        ErrorCode?: string;
        ErrorMessage?: string;
        TargetOrigin: string | null;
    }
): void {
    const nonce = crypto.randomBytes(CSP_NONCE_BYTE_LENGTH).toString('base64url');
    setCallbackHtmlSecurityHeaders(res, nonce);
    res.status(statusCode).type('html').send(renderPopupCompletionHtml(params, nonce));
}

function renderPopupCompletionHtml(
    params: {
        Status: 'pending_completion' | 'error';
        Provider: string;
        Slug: string;
        Code?: string | null;
        State?: string | null;
        ErrorCode?: string;
        ErrorMessage?: string;
        TargetOrigin: string | null;
    },
    nonce: string
): string {
    const isPendingCompletion = params.Status === 'pending_completion';
    const title = isPendingCompletion ? 'Completing Connection' : 'Connection Failed';
    const heading = isPendingCompletion
        ? `Finishing ${escapeHtml(params.Provider)} Connection`
        : `Unable to Connect ${escapeHtml(params.Provider)}`;
    const bodyText = isPendingCompletion
        ? 'Returning securely to MemberJunction to finish connecting your account. You can close this window if it does not close automatically.'
        : escapeHtml(params.ErrorMessage || 'Authorization could not be completed. Please close this window and try again.');

    const payloadJson = safeSerializeForScript({
        type: 'mj-connected-account-oauth-complete',
        provider: params.Provider,
        slug: params.Slug,
        status: params.Status,
        code: isPendingCompletion ? (params.Code ?? null) : null,
        state: isPendingCompletion ? (params.State ?? null) : null,
        externalEmail: null,
        errorCode: params.ErrorCode ?? null,
        error: params.ErrorMessage ?? null,
    });

    const targetOriginJson = params.TargetOrigin ? safeSerializeForScript(params.TargetOrigin) : 'null';

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <style nonce="${escapeHtml(nonce)}">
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
  <script nonce="${escapeHtml(nonce)}">
    (function () {
      var payload = ${payloadJson};
      var targetOrigin = ${targetOriginJson};
      try {
        if (typeof targetOrigin === 'string' && targetOrigin.length > 0 && targetOrigin !== '*' && window.opener && typeof window.opener.postMessage === 'function') {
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

function requireFullUserSession(req: Request, res: Response): UserInfo | null {
    const user = (req as Request & { mjUser?: UserInfo }).mjUser;
    if (!user || !user.ID?.trim()) {
        res.status(401).json({ success: false, errorCode: 'unauthorized', errorMessage: 'Authentication required.' });
        return null;
    }
    if (IsScopeLimitedPrincipal(user) || GetImpersonationSession(user) !== null) {
        res.status(403).json({
            success: false,
            errorCode: 'forbidden',
            errorMessage: 'Connected account OAuth operations are not permitted for scope-limited or impersonated sessions.',
        });
        return null;
    }
    return user;
}

function resolveStartFlowOrigin(
    req: Request,
    allowedOrigins: readonly string[]
): { Ok: boolean; Origin: string | null; ErrorMessage?: string } {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const bodyOriginFields = ['origin', 'returnOrigin', 'redirectOrigin'] as const;
    const suppliedBodyOrigins: string[] = [];

    for (const field of bodyOriginFields) {
        const raw = body[field];
        if (raw === undefined || raw === null || raw === '') {
            continue;
        }
        if (typeof raw !== 'string') {
            return { Ok: false, Origin: null, ErrorMessage: `OAuth '${field}' parameter must be a string.` };
        }
        const resolved = ResolveAllowedConnectedAccountOrigin(raw, allowedOrigins);
        if (!resolved) {
            return { Ok: false, Origin: null, ErrorMessage: `OAuth '${field}' is not in the allowed frontend origins list.` };
        }
        suppliedBodyOrigins.push(resolved);
    }

    const uniqueBodyOrigins = Array.from(new Set(suppliedBodyOrigins.map((o) => o.toLowerCase())));
    if (uniqueBodyOrigins.length > 1) {
        return { Ok: false, Origin: null, ErrorMessage: 'Conflicting OAuth origin parameters supplied.' };
    }

    const headerOriginRaw = req.get('origin');
    if (headerOriginRaw !== undefined && headerOriginRaw !== '') {
        const resolvedHeader = ResolveAllowedConnectedAccountOrigin(headerOriginRaw, allowedOrigins);
        if (!resolvedHeader) {
            return { Ok: false, Origin: null, ErrorMessage: 'Request Origin header is not in the allowed frontend origins list.' };
        }
        return { Ok: true, Origin: suppliedBodyOrigins[0] ?? resolvedHeader };
    }

    return { Ok: true, Origin: suppliedBodyOrigins[0] ?? null };
}

function readSingleQueryParam(
    req: Request,
    key: string
): { Ok: boolean; Value: string | null } {
    const raw = req.query[key];
    if (raw === undefined) {
        return { Ok: true, Value: null };
    }
    if (typeof raw !== 'string') {
        return { Ok: false, Value: null };
    }
    return { Ok: true, Value: raw };
}

/**
 * Creates the public callback router and authenticated management router for
 * `/oauth/connected-accounts/*` routes (mounted under `ApiRoute('/oauth')`).
 */
export function CreateUserConnectedAccountOAuthRouters(
    options: UserConnectedAccountOAuthRoutesOptions
): UserConnectedAccountOAuthRouters {
    // Security (SF5 / SF-4): Fail loudly at router mount/boot in production or non-localhost setups if MJ_OAUTH_STATE_HMAC_SECRET is unset or too short.
    if (!options.Service) {
        AssertOAuthStateSecretConfigured(options.PublicUrl);
    }
    const service =
        options.Service ??
        new UserConnectedAccountOAuthService({
            ResolveRedirectUri: options.ResolveRedirectUri,
        });
    if (!options.Service) {
        service.RegisterServerProviderRevoker();
    }
    const publicRouter = express.Router();
    const authenticatedRouter = express.Router();

    const callbackLimiter = CreateRouteRateLimiter('oauthCallback', options.RateLimits?.Callback);
    const authenticatedLimiter = CreateRouteRateLimiter('oauthAuthenticated', options.RateLimits?.Authenticated);

    // GET /oauth/connected-accounts/providers (authenticated)
    authenticatedRouter.get('/providers', ...authenticatedLimiter, async (req: Request, res: Response) => {
        setApiSecurityHeaders(res);
        const user = requireFullUserSession(req, res);
        if (!user) {
            return;
        }
        try {
            const availability = await service.ListProviderAvailability();
            res.status(200).json({
                providers: availability.map((item) => ({
                    provider: item.Provider,
                    slug: item.Slug,
                    enabledForOrg: item.EnabledForOrg,
                    configured: item.Configured,
                    available: item.Available,
                })),
            });
        } catch (error) {
            const msg = RedactSensitiveOAuthText(error instanceof Error ? error.message : String(error));
            LogError(`[UserConnectedAccountOAuth] Failed to list provider availability: ${msg}`);
            res.status(500).json({
                success: false,
                errorCode: 'server_error',
                errorMessage: 'Failed to check connected account provider availability.',
            });
        }
    });

    // POST /oauth/connected-accounts/:provider/start (authenticated)
    authenticatedRouter.post('/:provider/start', ...authenticatedLimiter, async (req: Request, res: Response) => {
        setApiSecurityHeaders(res);
        const user = requireFullUserSession(req, res);
        if (!user) {
            return;
        }
        const providerParam = String(req.params['provider'] ?? '');
        const descriptor = NormalizeConnectedAccountProvider(providerParam);
        if (!descriptor) {
            res.status(400).json({
                success: false,
                errorCode: 'unsupported_provider',
                errorMessage: 'Unsupported OAuth provider.',
            });
            return;
        }
        const originCheck = resolveStartFlowOrigin(req, options.AllowedFrontendOrigins);
        if (!originCheck.Ok) {
            res.status(400).json({
                success: false,
                errorCode: 'invalid_origin',
                errorMessage: originCheck.ErrorMessage ?? 'Invalid OAuth origin.',
            });
            return;
        }
        try {
            const started = await service.StartConnectFlow(descriptor.Slug, user, { Origin: originCheck.Origin });
            const callbackPath = service.GetCallbackPath(descriptor.Slug);
            const secureCookie = shouldSetSecureCookie(req, options.ResolveRedirectUri?.(descriptor.Slug));
            res.setHeader(
                'Set-Cookie',
                formatCallbackBindingCookie({
                    Value: started.BrowserBindingNonce,
                    Path: callbackPath,
                    MaxAgeSeconds: COOKIE_EXPIRATION_SECONDS,
                    Secure: secureCookie,
                })
            );
            res.status(200).json({
                authorizeUrl: started.AuthorizeUrl,
                launchUrl: started.LaunchUrl,
                provider: started.Provider,
                slug: started.Slug,
                expiresAt: started.ExpiresAt.toISOString(),
            });
        } catch (error) {
            const rawMsg = error instanceof Error ? error.message : String(error);
            const sanitizedMsg = RedactSensitiveOAuthText(rawMsg);
            const isUnavailable = rawMsg.includes('not enabled') || rawMsg.includes('missing OAuth client credentials');
            if (!isUnavailable) {
                LogError(`[UserConnectedAccountOAuth] Failed to start flow for ${descriptor.Provider}: ${sanitizedMsg}`);
            }
            res.status(isUnavailable ? 403 : 500).json({
                success: false,
                errorCode: isUnavailable ? 'provider_unavailable' : 'start_failed',
                errorMessage: isUnavailable
                    ? 'This OAuth provider is not enabled for your organization or is missing OAuth configuration.'
                    : 'Failed to start OAuth connection flow.',
            });
        }
    });

    // POST /oauth/connected-accounts/:provider/complete (authenticated session-bound code exchange)
    authenticatedRouter.post('/:provider/complete', ...authenticatedLimiter, async (req: Request, res: Response) => {
        setApiSecurityHeaders(res);
        const user = requireFullUserSession(req, res);
        if (!user) {
            return;
        }
        const headerOrigin = req.get('origin');
        if (headerOrigin && !ResolveAllowedConnectedAccountOrigin(headerOrigin, options.AllowedFrontendOrigins)) {
            res.status(403).json({
                success: false,
                errorCode: 'invalid_origin',
                errorMessage: 'Request Origin header is not in the allowed frontend origins list.',
            });
            return;
        }
        const providerParam = String(req.params['provider'] ?? '');
        const descriptor = NormalizeConnectedAccountProvider(providerParam);
        if (!descriptor) {
            res.status(400).json({
                success: false,
                errorCode: 'unsupported_provider',
                errorMessage: 'Unsupported OAuth provider.',
            });
            return;
        }
        const body = (req.body ?? {}) as Record<string, unknown>;
        const code = typeof body['code'] === 'string' ? body['code'].trim() : '';
        const state = typeof body['state'] === 'string' ? body['state'].trim() : '';
        if (!code || !state) {
            res.status(400).json({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'Missing required OAuth code or state parameter.',
            });
            return;
        }
        try {
            const result = await service.CompleteConnectFlow(descriptor.Slug, user, code, state);
            if (!result.Success) {
                res.status(result.StatusCode ?? 400).json({
                    success: false,
                    provider: result.Provider,
                    slug: result.Slug,
                    errorCode: result.ErrorCode ?? 'completion_failed',
                    errorMessage: result.ErrorMessage ?? 'Unable to complete OAuth connection.',
                });
                return;
            }
            res.status(200).json({
                success: true,
                provider: result.Provider,
                slug: result.Slug,
                connectedAccountId: result.ConnectedAccountId,
                externalEmail: result.ExternalEmail ?? null,
            });
        } catch (error) {
            LogError(
                `[UserConnectedAccountOAuth] Unexpected error completing flow for ${descriptor.Provider}: ${RedactSensitiveOAuthText(
                    error instanceof Error ? error.message : String(error)
                )}`
            );
            res.status(500).json({
                success: false,
                provider: descriptor.Provider,
                slug: descriptor.Slug,
                errorCode: 'completion_failed',
                errorMessage: 'Unable to complete OAuth connection.',
            });
        }
    });

    // POST /oauth/connected-accounts/:provider/disconnect (authenticated)
    authenticatedRouter.post('/:provider/disconnect', ...authenticatedLimiter, async (req: Request, res: Response) => {
        setApiSecurityHeaders(res);
        const user = requireFullUserSession(req, res);
        if (!user) {
            return;
        }
        const providerParam = String(req.params['provider'] ?? '');
        const descriptor = NormalizeConnectedAccountProvider(providerParam);
        if (!descriptor) {
            res.status(400).json({
                success: false,
                errorCode: 'unsupported_provider',
                errorMessage: 'Unsupported OAuth provider.',
            });
            return;
        }
        try {
            const disconnected = await service.DisconnectAccount(descriptor.Slug, user);
            res.status(200).json({
                success: disconnected.Success,
                provider: disconnected.Provider,
                disconnectedCount: disconnected.DisconnectedCount,
                purgedTokenCount: disconnected.PurgedTokenCount,
            });
        } catch (error) {
            const msg = RedactSensitiveOAuthText(error instanceof Error ? error.message : String(error));
            LogError(`[UserConnectedAccountOAuth] Disconnect failed for ${descriptor.Provider}: ${msg}`);
            res.status(500).json({
                success: false,
                errorCode: 'disconnect_failed',
                errorMessage: 'Failed to disconnect account.',
            });
        }
    });

    // GET /oauth/connected-accounts/:provider/start-redirect (first-party popup launch sets HttpOnly SameSite=Lax cookie + 302s, M-1)
    publicRouter.get('/:provider/start-redirect', ...callbackLimiter, async (req: Request, res: Response) => {
        setApiSecurityHeaders(res);
        const providerParam = String(req.params['provider'] ?? '');
        const descriptor = NormalizeConnectedAccountProvider(providerParam);
        if (!descriptor) {
            sendCallbackHtml(res, 400, {
                Status: 'error',
                Provider: 'OAuth',
                Slug: 'oauth',
                ErrorCode: 'unsupported_provider',
                ErrorMessage: 'Unsupported OAuth provider.',
                TargetOrigin: null,
            });
            return;
        }
        const ticketParam = readSingleQueryParam(req, 'ticket');
        if (!ticketParam.Ok || !ticketParam.Value?.trim()) {
            sendCallbackHtml(res, 400, {
                Status: 'error',
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                ErrorCode: 'invalid_request',
                ErrorMessage: 'Missing or malformed OAuth launch ticket.',
                TargetOrigin: null,
            });
            return;
        }
        const redeemed = await service.RedeemLaunchTicket(descriptor.Slug, ticketParam.Value.trim());
        if (!redeemed.Ok || !redeemed.AuthorizeUrl || !redeemed.BrowserBindingNonce || !redeemed.CallbackPath) {
            sendCallbackHtml(res, 400, {
                Status: 'error',
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                ErrorCode: redeemed.ErrorCode ?? 'invalid_ticket',
                ErrorMessage: redeemed.ErrorMessage ?? 'Unable to launch OAuth authorization session.',
                TargetOrigin: null,
            });
            return;
        }
        const safeAuthorizeRedirectUrl = BuildSanitizedProviderAuthorizeRedirectUrl(
            descriptor.Slug,
            redeemed.AuthorizeUrl
        );
        if (!safeAuthorizeRedirectUrl) {
            sendCallbackHtml(res, 400, {
                Status: 'error',
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                ErrorCode: 'invalid_ticket',
                ErrorMessage: 'Untrusted OAuth authorization launch target.',
                TargetOrigin: null,
            });
            return;
        }
        res.setHeader(
            'Set-Cookie',
            formatCallbackBindingCookie({
                Value: redeemed.BrowserBindingNonce,
                Path: redeemed.CallbackPath,
                MaxAgeSeconds: COOKIE_EXPIRATION_SECONDS,
                Secure: shouldSetSecureCookie(req, options.ResolveRedirectUri?.(descriptor.Slug)),
            })
        );
        res.redirect(302, safeAuthorizeRedirectUrl);
    });

    // GET /oauth/connected-accounts/:provider/callback (unauthenticated; authenticated via HMAC-signed state + HttpOnly browser-binding cookie)
    publicRouter.get('/:provider/callback', ...callbackLimiter, async (req: Request, res: Response) => {
        const providerParam = String(req.params['provider'] ?? '');
        const descriptor = NormalizeConnectedAccountProvider(providerParam);
        if (!descriptor) {
            sendCallbackHtml(res, 400, {
                Status: 'error',
                Provider: 'OAuth',
                Slug: 'oauth',
                ErrorCode: 'unsupported_provider',
                ErrorMessage: 'Unsupported OAuth provider.',
                TargetOrigin: null,
            });
            return;
        }

        // Always expire the single-use browser-binding cookie after reading it on callback.
        const cookieValue = readCookieValue(req, CALLBACK_BINDING_COOKIE_NAME);
        res.setHeader(
            'Set-Cookie',
            formatCallbackBindingCookie({
                Value: '',
                Path: service.GetCallbackPath(descriptor.Slug),
                MaxAgeSeconds: 0,
                Secure: shouldSetSecureCookie(req, options.ResolveRedirectUri?.(descriptor.Slug)),
            })
        );

        const errorParam = readSingleQueryParam(req, 'error');
        const errorDescParam = readSingleQueryParam(req, 'error_description');
        const codeParam = readSingleQueryParam(req, 'code');
        const stateParam = readSingleQueryParam(req, 'state');

        if (!errorParam.Ok || !errorDescParam.Ok || !codeParam.Ok || !stateParam.Ok) {
            sendCallbackHtml(res, 400, {
                Status: 'error',
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                ErrorCode: 'invalid_request',
                ErrorMessage: 'Malformed or duplicate OAuth callback query parameters.',
                TargetOrigin: null,
            });
            return;
        }

        if (errorParam.Value) {
            const rawError = errorParam.Value.trim().toLowerCase();
            const safeErrorCode = ALLOWED_OAUTH_CALLBACK_ERRORS.has(rawError) ? rawError : 'oauth_provider_error';
            const safeErrorMessage =
                safeErrorCode === 'access_denied'
                    ? 'Authorization was declined. Please close this window and try again.'
                    : 'Authorization with the provider could not be completed. Please close this window and try again.';
            sendCallbackHtml(res, 400, {
                Status: 'error',
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                ErrorCode: safeErrorCode,
                ErrorMessage: safeErrorMessage,
                TargetOrigin: null,
            });
            return;
        }

        const code = codeParam.Value ?? '';
        const state = stateParam.Value ?? '';
        if (!code || !state) {
            sendCallbackHtml(res, 400, {
                Status: 'error',
                Provider: descriptor.Provider,
                Slug: descriptor.Slug,
                ErrorCode: 'invalid_request',
                ErrorMessage: 'Missing required OAuth code or state parameter.',
                TargetOrigin: null,
            });
            return;
        }

        // Security (B1 + H-1): Callback validates HMAC state AND B1 browser cookie hash WITHOUT consuming nonce or exchanging tokens;
        // code + state are posted strictly to the verified Explorer opener origin for authenticated /complete.
        const verified = await service.VerifyCallbackState(descriptor.Slug, state, cookieValue);
        const safeOrigin = ResolveAllowedConnectedAccountOrigin(verified.Origin, options.AllowedFrontendOrigins);
        if (!verified.Ok || !safeOrigin) {
            sendCallbackHtml(res, 400, {
                Status: 'error',
                Provider: verified.Provider,
                Slug: verified.Slug,
                ErrorCode: verified.Ok ? 'missing_opener_origin' : (verified.ErrorCode ?? 'invalid_state'),
                ErrorMessage: verified.Ok
                    ? 'Cannot complete OAuth flow without a verified MemberJunction Explorer opener origin.'
                    : (verified.ErrorMessage ?? 'Invalid OAuth authorization state.'),
                TargetOrigin: safeOrigin,
            });
            return;
        }

        sendCallbackHtml(res, 200, {
            Status: 'pending_completion',
            Provider: verified.Provider,
            Slug: verified.Slug,
            Code: code,
            State: state,
            TargetOrigin: safeOrigin,
        });
    });

    return {
        PublicRouter: publicRouter,
        AuthenticatedRouter: authenticatedRouter,
        Service: service,
    };
}
