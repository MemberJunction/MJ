import express, { type Request, type Response, type Router } from 'express';
import { LogError, type UserInfo } from '@memberjunction/core';
import { CreateRouteRateLimiter } from '../rest/routeRateLimit.js';
import type { RouteRateLimitSettings } from '../routeRateLimitConfigUnits.js';
import {
    type ConnectedAccountProviderSlug,
    NormalizeConnectedAccountProvider,
    UserConnectedAccountOAuthService,
} from './UserConnectedAccountOAuthService.js';

/** Configuration options for {@link CreateUserConnectedAccountOAuthRouters}. */
export interface UserConnectedAccountOAuthRoutesOptions {
    Service?: UserConnectedAccountOAuthService;
    ResolveRedirectUri?: (slug: ConnectedAccountProviderSlug) => string;
    AllowedFrontendOrigins: readonly string[];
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

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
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
    Provider: string;
    Slug: string;
    ExternalEmail?: string | null;
    ErrorCode?: string;
    ErrorMessage?: string;
    TargetOrigin: string | null;
}): string {
    const title = params.Status === 'connected' ? 'Account Connected' : 'Connection Failed';
    const heading =
        params.Status === 'connected'
            ? `${escapeHtml(params.Provider)} Connected`
            : `Unable to Connect ${escapeHtml(params.Provider)}`;
    const bodyText =
        params.Status === 'connected'
            ? `Your ${escapeHtml(params.Provider)} account${params.ExternalEmail ? ` (${escapeHtml(params.ExternalEmail)})` : ''} is connected. You can close this window.`
            : escapeHtml(params.ErrorMessage || 'Authorization could not be completed. Please close this window and try again.');

    const payloadJson = JSON.stringify({
        type: 'mj-connected-account-oauth-complete',
        provider: params.Provider,
        slug: params.Slug,
        status: params.Status,
        externalEmail: params.ExternalEmail ?? null,
        errorCode: params.ErrorCode ?? null,
        error: params.ErrorMessage ?? null,
    }).replace(/</g, '\\u003c');

    const targetOriginJson = JSON.stringify(params.TargetOrigin ?? '*').replace(/</g, '\\u003c');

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
        if (window.opener && typeof window.opener.postMessage === 'function') {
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

    // GET /oauth/connected-accounts/providers (authenticated)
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
                    provider: item.Provider,
                    slug: item.Slug,
                    enabledForOrg: item.EnabledForOrg,
                    configured: item.Configured,
                    available: item.Available,
                })),
            });
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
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
        const user = getAuthenticatedUser(req);
        if (!user) {
            res.status(401).json({ success: false, errorCode: 'unauthorized', errorMessage: 'Authentication required.' });
            return;
        }
        const providerParam = String(req.params['provider'] ?? '');
        const descriptor = NormalizeConnectedAccountProvider(providerParam);
        if (!descriptor) {
            res.status(400).json({
                success: false,
                errorCode: 'unsupported_provider',
                errorMessage: `Unsupported OAuth provider '${providerParam}'.`,
            });
            return;
        }
        try {
            const body = (req.body ?? {}) as { origin?: string };
            const requestedOrigin = body.origin || req.get('origin') || null;
            const validatedOrigin = resolveAllowedOrigin(requestedOrigin, options.AllowedFrontendOrigins);
            const started = await service.StartConnectFlow(descriptor.Slug, user, { Origin: validatedOrigin });
            res.status(200).json({
                authorizeUrl: started.AuthorizeUrl,
                provider: started.Provider,
                slug: started.Slug,
                expiresAt: started.ExpiresAt.toISOString(),
            });
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            const isUnavailable = msg.includes('not enabled') || msg.includes('missing OAuth client credentials');
            res.status(isUnavailable ? 403 : 500).json({
                success: false,
                errorCode: isUnavailable ? 'provider_unavailable' : 'start_failed',
                errorMessage: msg,
            });
        }
    });

    // POST /oauth/connected-accounts/:provider/disconnect (authenticated)
    authenticatedRouter.post('/:provider/disconnect', ...authenticatedLimiter, async (req: Request, res: Response) => {
        const user = getAuthenticatedUser(req);
        if (!user) {
            res.status(401).json({ success: false, errorCode: 'unauthorized', errorMessage: 'Authentication required.' });
            return;
        }
        const providerParam = String(req.params['provider'] ?? '');
        const descriptor = NormalizeConnectedAccountProvider(providerParam);
        if (!descriptor) {
            res.status(400).json({
                success: false,
                errorCode: 'unsupported_provider',
                errorMessage: `Unsupported OAuth provider '${providerParam}'.`,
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
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`[UserConnectedAccountOAuth] Disconnect failed for ${descriptor.Provider}: ${msg}`);
            res.status(500).json({
                success: false,
                errorCode: 'disconnect_failed',
                errorMessage: 'Failed to disconnect account.',
            });
        }
    });

    // GET /oauth/connected-accounts/:provider/callback (unauthenticated; authenticated via HMAC-signed single-use state)
    publicRouter.get('/:provider/callback', ...callbackLimiter, async (req: Request, res: Response) => {
        const providerParam = String(req.params['provider'] ?? '');
        const descriptor = NormalizeConnectedAccountProvider(providerParam);
        const providerLabel = descriptor?.Provider ?? providerParam;
        const providerSlug = descriptor?.Slug ?? providerParam;

        const queryError = typeof req.query['error'] === 'string' ? req.query['error'] : null;
        const queryErrorDesc =
            typeof req.query['error_description'] === 'string' ? req.query['error_description'] : null;
        if (queryError) {
            res.status(400)
                .type('html')
                .send(
                    renderPopupCompletionHtml({
                        Status: 'error',
                        Provider: providerLabel,
                        Slug: providerSlug,
                        ErrorCode: queryError,
                        ErrorMessage: queryErrorDesc || 'Authorization was declined by the user or provider.',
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
                        Provider: providerLabel,
                        Slug: providerSlug,
                        ErrorCode: 'invalid_request',
                        ErrorMessage: 'Missing required OAuth code or state parameter.',
                        TargetOrigin: null,
                    })
                );
            return;
        }

        const result = await service.HandleCallback(providerParam, code, state);
        const safeOrigin = resolveAllowedOrigin(result.TargetOrigin, options.AllowedFrontendOrigins);
        res.status(result.Success ? 200 : 400)
            .type('html')
            .send(
                renderPopupCompletionHtml({
                    Status: result.Success ? 'connected' : 'error',
                    Provider: result.Provider,
                    Slug: result.Slug,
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
