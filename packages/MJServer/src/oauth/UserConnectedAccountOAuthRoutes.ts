import crypto from 'node:crypto';
import express, { type Request, type Response, type Router } from 'express';
import { LogError, type UserInfo } from '@memberjunction/core';
import { FORBIDDEN_PROTOTYPE_KEYS } from '@memberjunction/core-entities';
import { IsValidUUID } from '@memberjunction/global';
import { GetImpersonationSession } from '../auth/impersonationGuard.js';
import { IsScopeLimitedPrincipal } from '../auth/scopeLimitedPrincipal.js';
import { CreateRouteRateLimiter } from '../rest/routeRateLimit.js';
import type { RouteRateLimitSettings } from '../routeRateLimitConfigUnits.js';
import {
    ResolveAllowedConnectedAccountOrigin,
    type ConnectedAccountOriginOptions,
} from './connectedAccountOrigins.js';
import { ConnectedAccountOAuthError } from './UserConnectedAccountOAuthHelpers.js';
import {
    AssertOAuthStateSecretConfigured,
    BuildSanitizedProviderAuthorizeRedirectUrl,
    COOKIE_EXPIRATION_SECONDS,
    RedactSensitiveOAuthText,
    UserConnectedAccountOAuthService,
} from './UserConnectedAccountOAuthService.js';

/** Configuration options for {@link CreateUserConnectedAccountOAuthRouters}. */
export interface UserConnectedAccountOAuthRoutesOptions {
    Service?: UserConnectedAccountOAuthService;
    ResolveRedirectUri?: (typeCode: string) => string;
    AllowedFrontendOrigins: readonly string[];
    /**
     * When `true` (local wildcard dev mode only), allows any valid `http:` loopback origin
     * (`localhost`, `127.0.0.1`, `[::1]`, any port) in `/start`, `/complete`, and `/callback`
     * `postMessage` `TargetOrigin` validation. Defaults to `false`.
     */
    AllowAnyLoopbackOrigin?: boolean;
    PublicUrl?: string;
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

const CALLBACK_BINDING_COOKIE_NAME = 'mj_oauth_cb';
/** 16 bytes (128 bits) of CSPRNG entropy per CSP Level 3 §8 nonce recommendation. */
const CSP_NONCE_BYTE_LENGTH = 16;
/** Maximum character length permitted for bounded optional account labels (`nvarchar(100)`). */
const MAX_LABEL_LENGTH = 100;
/** Maximum character length permitted for bounded optional OAuth scope strings. */
const MAX_SCOPES_PARAM_LENGTH = 2000;
/** Maximum number of incremental scopes accepted in a `requestedScopes` array payload. */
const MAX_REQUESTED_SCOPES_COUNT = 50;
/** Maximum character length permitted for a single OAuth scope token (e.g. Google full-URI scopes). */
const MAX_SINGLE_SCOPE_LENGTH = 200;
/** Maximum character length permitted for client frontend origin parameters (RFC-safe URL origin cap). */
const MAX_ORIGIN_LENGTH = 512;
/** Maximum character length matching `UserConnectedAccount.ID` (`uniqueidentifier` / key buffer). */
const MAX_ACCOUNT_ID_LENGTH = 100;
/** Maximum number of keys permitted in a `connect-secret` fields payload to prevent DoS. */
const MAX_SECRET_FIELDS_PER_REQUEST = 50;
const VALID_TYPE_CODE_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,49}$/;
const VALID_ACCOUNT_ID_REGEX = /^[a-zA-Z0-9_-]{1,100}$/;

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

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function validateRouteTypeCode(rawParam: unknown): string | null {
    const code = String(rawParam ?? '').trim();
    if (!code || !VALID_TYPE_CODE_REGEX.test(code)) {
        return null;
    }
    return code;
}

function readOptionalBoundedString(obj: Record<string, unknown>, key: string, maxLength: number): string | null {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) {
        return null;
    }
    const raw = obj[key];
    if (raw === null || raw === undefined) {
        return null;
    }
    if (typeof raw !== 'string') {
        throw new ConnectedAccountOAuthError(400, 'invalid_request', `Field '${key}' must be a string.`);
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return null;
    }
    if (trimmed.length > maxLength) {
        throw new ConnectedAccountOAuthError(400, 'invalid_request', `Field '${key}' exceeds maximum allowed length.`);
    }
    return trimmed;
}

function readOptionalRequestedScopesArray(obj: Record<string, unknown>): string[] | null {
    if (!Object.prototype.hasOwnProperty.call(obj, 'requestedScopes')) {
        return null;
    }
    const raw = obj['requestedScopes'];
    if (raw === null || raw === undefined) {
        return null;
    }
    if (!Array.isArray(raw)) {
        throw new ConnectedAccountOAuthError(
            400,
            'invalid_scopes',
            "Field 'requestedScopes' must be an array of OAuth scope strings."
        );
    }
    if (raw.length === 0) {
        throw new ConnectedAccountOAuthError(
            400,
            'invalid_scopes',
            "Field 'requestedScopes' must contain at least one OAuth scope."
        );
    }
    if (raw.length > MAX_REQUESTED_SCOPES_COUNT) {
        throw new ConnectedAccountOAuthError(
            400,
            'invalid_scopes',
            `Field 'requestedScopes' exceeds maximum of ${MAX_REQUESTED_SCOPES_COUNT} scopes.`
        );
    }
    const scopes: string[] = [];
    for (const item of raw) {
        if (typeof item !== 'string') {
            throw new ConnectedAccountOAuthError(
                400,
                'invalid_scopes',
                "Every entry in 'requestedScopes' must be a non-empty string."
            );
        }
        const trimmed = item.trim();
        if (!trimmed || trimmed.length > MAX_SINGLE_SCOPE_LENGTH || /\s/.test(trimmed)) {
            throw new ConnectedAccountOAuthError(
                400,
                'invalid_scopes',
                `Invalid OAuth scope token in 'requestedScopes'.`
            );
        }
        scopes.push(trimmed);
    }
    return scopes.length > 0 ? scopes : null;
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
    const cleanedPath = params.Path.replace(/[\r\n;\s]/g, '') || '/';
    const safePath = cleanedPath.startsWith('/') ? cleanedPath : `/${cleanedPath}`;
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

function renderPopupCompletionHtml(
    params: {
        Status: 'pending_completion' | 'error';
        TypeId?: string;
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
        typeId: params.TypeId ?? null,
        provider: params.Provider,
        slug: params.Slug,
        typeCode: params.Slug,
        connectedAccountId: null,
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

function sendCallbackHtml(
    res: Response,
    statusCode: number,
    params: {
        Status: 'pending_completion' | 'error';
        TypeId?: string;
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
    allowedOrigins: readonly string[],
    originOptions?: ConnectedAccountOriginOptions
): { Ok: boolean; Origin: string | null; ErrorMessage?: string } {
    if (req.body !== undefined && !isPlainObject(req.body)) {
        return { Ok: false, Origin: null, ErrorMessage: 'Request body must be a JSON object.' };
    }
    const body = isPlainObject(req.body) ? req.body : {};
    const bodyOriginFields = ['origin', 'returnOrigin', 'redirectOrigin'] as const;
    const suppliedBodyOrigins: string[] = [];

    for (const field of bodyOriginFields) {
        const raw = body[field];
        if (raw === undefined || raw === null || raw === '') {
            continue;
        }
        if (typeof raw !== 'string' || raw.length > MAX_ORIGIN_LENGTH) {
            return { Ok: false, Origin: null, ErrorMessage: `OAuth '${field}' parameter must be a bounded string.` };
        }
        const resolved = ResolveAllowedConnectedAccountOrigin(raw, allowedOrigins, originOptions);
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
        const resolvedHeader = ResolveAllowedConnectedAccountOrigin(headerOriginRaw, allowedOrigins, originOptions);
        if (!resolvedHeader) {
            return { Ok: false, Origin: null, ErrorMessage: 'Request Origin header is not in the allowed frontend origins list.' };
        }
        if (suppliedBodyOrigins[0] && suppliedBodyOrigins[0].toLowerCase() !== resolvedHeader.toLowerCase()) {
            return { Ok: false, Origin: null, ErrorMessage: 'Request Origin header conflicts with origin parameter.' };
        }
        return { Ok: true, Origin: suppliedBodyOrigins[0] ?? resolvedHeader };
    }

    return { Ok: true, Origin: suppliedBodyOrigins[0] ?? null };
}

function readSingleQueryParam(req: Request, key: string): { Ok: boolean; Value: string | null } {
    const raw = req.query[key];
    if (raw === undefined) {
        return { Ok: true, Value: null };
    }
    if (typeof raw !== 'string') {
        return { Ok: false, Value: null };
    }
    return { Ok: true, Value: raw };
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
    const msg = RedactSensitiveOAuthText(error instanceof Error ? error.message : String(error));
    LogError(`[UserConnectedAccountOAuth] ${logPrefix}: ${msg}`);
    res.status(500).json({
        success: false,
        errorCode: fallbackCode,
        errorMessage: fallbackMessage,
    });
}

/**
 * Creates the public callback/launch routers and authenticated management routers for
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
    const originOptions: ConnectedAccountOriginOptions = {
        AllowAnyLoopbackOrigin: options.AllowAnyLoopbackOrigin === true,
    };

    const callbackLimiter = CreateRouteRateLimiter('oauthCallback', options.RateLimits?.Callback);
    const authenticatedLimiter = CreateRouteRateLimiter('oauthAuthenticated', options.RateLimits?.Authenticated);

    // GET /oauth/connected-accounts/providers (authenticated; metadata-driven catalog + readiness)
    authenticatedRouter.get('/providers', ...authenticatedLimiter, async (req: Request, res: Response) => {
        setApiSecurityHeaders(res);
        const user = requireFullUserSession(req, res);
        if (!user) {
            return;
        }
        try {
            const [availability, inboxChannelOrgEnabled] = await Promise.all([
                service.ListProviderAvailability(),
                service.GetOptInInboxChannelOrgSettings(),
            ]);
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
                    policyAllowed: item.PolicyAllowed,
                    policyBlockedReason: item.PolicyBlockedReason,
                    configured: item.Configured,
                    available: item.Available,
                    fieldSchema: item.FieldSchema,
                    defaultScopes: item.DefaultScopes ?? null,
                    availableScopes: item.AvailableScopes,
                })),
                inboxChannelOrgEnabled,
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

    // POST /oauth/connected-accounts/:typeCode/org-enabled (Owner or "Connected Accounts: Manage Organization Connectors" auth)
    authenticatedRouter.post('/:typeCode/org-enabled', ...authenticatedLimiter, async (req: Request, res: Response) => {
        setApiSecurityHeaders(res);
        const user = requireFullUserSession(req, res);
        if (!user) {
            return;
        }
        const typeCode = validateRouteTypeCode(req.params['typeCode']);
        if (!typeCode) {
            res.status(400).json({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'A valid connected account type code is required.',
            });
            return;
        }
        try {
            if (!isPlainObject(req.body) || typeof req.body['enabled'] !== 'boolean') {
                res.status(400).json({
                    success: false,
                    errorCode: 'invalid_request',
                    errorMessage: 'A boolean enabled flag is required.',
                });
                return;
            }
            const result = await service.SetTypeEnabledForOrg(typeCode, user, req.body['enabled']);
            res.status(200).json({
                success: true,
                typeId: result.TypeId,
                name: result.Name,
                code: result.Code,
                enabledForOrg: result.IsEnabledForOrg,
            });
        } catch (error) {
            handleRouteError(
                res,
                error,
                'org_toggle_failed',
                'Failed to update organization enablement for connected account type.',
                `Org enable toggle failed for ${typeCode}`
            );
        }
    });

    // POST /oauth/connected-accounts/:typeCode/inbox-channels/:channelTypeId/org-enabled
    authenticatedRouter.post(
        '/:typeCode/inbox-channels/:channelTypeId/org-enabled',
        ...authenticatedLimiter,
        async (req: Request, res: Response) => {
            setApiSecurityHeaders(res);
            const user = requireFullUserSession(req, res);
            if (!user) {
                return;
            }
            const typeCode = validateRouteTypeCode(req.params['typeCode']);
            const channelTypeId = typeof req.params['channelTypeId'] === 'string' ? req.params['channelTypeId'].trim() : '';
            if (!typeCode || !IsValidUUID(channelTypeId)) {
                res.status(400).json({
                    success: false,
                    errorCode: 'invalid_request',
                    errorMessage: 'A valid connected account type code and Inbox channel type ID are required.',
                });
                return;
            }
            try {
                if (!isPlainObject(req.body) || typeof req.body['enabled'] !== 'boolean') {
                    res.status(400).json({
                        success: false,
                        errorCode: 'invalid_request',
                        errorMessage: 'A boolean enabled flag is required.',
                    });
                    return;
                }
                const result = await service.SetInboxChannelTypeEnabledForOrg(
                    typeCode,
                    channelTypeId,
                    user,
                    req.body['enabled']
                );
                res.status(200).json({
                    success: true,
                    typeId: result.TypeId,
                    typeCode: result.TypeCode,
                    channelTypeId: result.ChannelTypeId,
                    name: result.Name,
                    displayName: result.DisplayName,
                    driverClass: result.DriverClass,
                    isActive: result.IsActive,
                });
            } catch (error) {
                handleRouteError(
                    res,
                    error,
                    'inbox_channel_org_toggle_failed',
                    'Failed to update organization enablement for Inbox channel type.',
                    `Org Inbox channel toggle failed for ${typeCode}/${channelTypeId}`
                );
            }
        }
    );

    // POST /oauth/connected-accounts/:typeCode/start (authenticated; OAuth2 / OAuth2 PKCE)
    authenticatedRouter.post('/:typeCode/start', ...authenticatedLimiter, async (req: Request, res: Response) => {
        setApiSecurityHeaders(res);
        const user = requireFullUserSession(req, res);
        if (!user) {
            return;
        }
        const typeCode = validateRouteTypeCode(req.params['typeCode']);
        if (!typeCode) {
            res.status(400).json({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'A valid connected account type code is required.',
            });
            return;
        }
        const originCheck = resolveStartFlowOrigin(req, options.AllowedFrontendOrigins, originOptions);
        if (!originCheck.Ok) {
            res.status(400).json({
                success: false,
                errorCode: 'invalid_origin',
                errorMessage: originCheck.ErrorMessage ?? 'Invalid OAuth origin.',
            });
            return;
        }
        try {
            const rawBody = isPlainObject(req.body) ? req.body : {};
            const accountId = readOptionalBoundedString(rawBody, 'accountId', MAX_ACCOUNT_ID_LENGTH);
            if (accountId && !VALID_ACCOUNT_ID_REGEX.test(accountId)) {
                throw new ConnectedAccountOAuthError(400, 'invalid_request', 'Invalid accountId format.');
            }
            const label = readOptionalBoundedString(rawBody, 'label', MAX_LABEL_LENGTH);
            const scopes = readOptionalBoundedString(rawBody, 'scopes', MAX_SCOPES_PARAM_LENGTH);
            const requestedScopes = readOptionalRequestedScopesArray(rawBody);
            const started = await service.StartConnectFlow(typeCode, user, {
                Origin: originCheck.Origin,
                Label: label,
                AccountId: accountId,
                Scopes: scopes,
                RequestedScopes: requestedScopes,
            });
            const callbackPath = service.GetCallbackPath(started.TypeCode);
            const secureCookie = shouldSetSecureCookie(req, options.ResolveRedirectUri?.(started.TypeCode));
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

    // POST /oauth/connected-accounts/:typeCode/complete (authenticated session-bound code exchange, H-1)
    authenticatedRouter.post('/:typeCode/complete', ...authenticatedLimiter, async (req: Request, res: Response) => {
        setApiSecurityHeaders(res);
        const user = requireFullUserSession(req, res);
        if (!user) {
            return;
        }
        const headerOrigin = req.get('origin');
        if (headerOrigin && !ResolveAllowedConnectedAccountOrigin(headerOrigin, options.AllowedFrontendOrigins, originOptions)) {
            res.status(403).json({
                success: false,
                errorCode: 'invalid_origin',
                errorMessage: 'Request Origin header is not in the allowed frontend origins list.',
            });
            return;
        }
        const typeCode = validateRouteTypeCode(req.params['typeCode']);
        if (!typeCode) {
            res.status(400).json({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'A valid connected account type code is required.',
            });
            return;
        }
        const body = isPlainObject(req.body) ? req.body : {};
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
            const result = await service.CompleteConnectFlow(typeCode, user, code, state);
            if (!result.Success) {
                res.status(result.StatusCode ?? 400).json({
                    success: false,
                    typeId: result.TypeId ?? null,
                    provider: result.Provider,
                    slug: result.Slug,
                    typeCode: result.TypeCode,
                    errorCode: result.ErrorCode ?? 'completion_failed',
                    errorMessage: result.ErrorMessage ?? 'Unable to complete OAuth connection.',
                });
                return;
            }
            res.status(200).json({
                success: true,
                typeId: result.TypeId ?? null,
                provider: result.Provider,
                slug: result.Slug,
                typeCode: result.TypeCode,
                connectedAccountId: result.ConnectedAccountId,
                externalEmail: result.ExternalEmail ?? null,
                grantedScopes: result.GrantedScopes ?? null,
            });
        } catch (error) {
            handleRouteError(
                res,
                error,
                'completion_failed',
                'Unable to complete OAuth connection.',
                `Unexpected error completing flow for ${typeCode}`
            );
        }
    });

    // POST /oauth/connected-accounts/:typeCode/connect-secret (authenticated; API Key / Personal Access Token)
    authenticatedRouter.post(
        '/:typeCode/connect-secret',
        ...authenticatedLimiter,
        async (req: Request, res: Response) => {
            setApiSecurityHeaders(res);
            const user = requireFullUserSession(req, res);
            if (!user) {
                return;
            }
            const typeCode = validateRouteTypeCode(req.params['typeCode']);
            if (!typeCode) {
                res.status(400).json({
                    success: false,
                    errorCode: 'invalid_request',
                    errorMessage: 'A valid connected account type code is required.',
                });
                return;
            }
            try {
                if (!isPlainObject(req.body)) {
                    res.status(400).json({
                        success: false,
                        errorCode: 'invalid_request',
                        errorMessage: 'Request body must be a JSON object.',
                    });
                    return;
                }
                const rawFields = req.body['fields'];
                if (!isPlainObject(rawFields)) {
                    res.status(400).json({
                        success: false,
                        errorCode: 'invalid_request',
                        errorMessage: 'A fields object is required.',
                    });
                    return;
                }
                const fieldKeys = Object.getOwnPropertyNames(rawFields);
                if (fieldKeys.length > MAX_SECRET_FIELDS_PER_REQUEST) {
                    throw new ConnectedAccountOAuthError(
                        400,
                        'invalid_request',
                        'Too many fields submitted in credential payload.'
                    );
                }
                const safeFieldMap = new Map<string, string>();
                for (const key of fieldKeys) {
                    if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
                        throw new ConnectedAccountOAuthError(400, 'invalid_request', `Forbidden field key '${key}'.`);
                    }
                    const value = rawFields[key];
                    if (typeof value !== 'string') {
                        throw new ConnectedAccountOAuthError(400, 'invalid_request', `Field '${key}' must be a string.`);
                    }
                    safeFieldMap.set(key, value);
                }
                const safeFields = Object.fromEntries(safeFieldMap);
                const accountId = readOptionalBoundedString(req.body, 'accountId', MAX_ACCOUNT_ID_LENGTH);
                if (accountId && !VALID_ACCOUNT_ID_REGEX.test(accountId)) {
                    throw new ConnectedAccountOAuthError(400, 'invalid_request', 'Invalid accountId format.');
                }
                const label = readOptionalBoundedString(req.body, 'label', MAX_LABEL_LENGTH);
                const grantedScopes = readOptionalBoundedString(req.body, 'grantedScopes', MAX_SCOPES_PARAM_LENGTH);

                const connected = await service.ConnectSecretAccount(typeCode, user, {
                    Fields: safeFields,
                    Label: label,
                    AccountId: accountId,
                    GrantedScopes: grantedScopes,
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
        setApiSecurityHeaders(res);
        const user = requireFullUserSession(req, res);
        if (!user) {
            return;
        }
        const typeCode = validateRouteTypeCode(req.params['typeCode']);
        if (!typeCode) {
            res.status(400).json({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'A valid connected account type code is required.',
            });
            return;
        }
        try {
            if (req.body !== undefined && !isPlainObject(req.body)) {
                throw new ConnectedAccountOAuthError(400, 'invalid_request', 'Request body must be a JSON object.');
            }
            const rawBody = isPlainObject(req.body) ? req.body : {};
            const accountId = readOptionalBoundedString(rawBody, 'accountId', MAX_ACCOUNT_ID_LENGTH);
            if (accountId && !VALID_ACCOUNT_ID_REGEX.test(accountId)) {
                throw new ConnectedAccountOAuthError(400, 'invalid_request', 'Invalid accountId format.');
            }
            const disconnected = await service.DisconnectAccount(typeCode, user, { AccountId: accountId });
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

    // GET /oauth/connected-accounts/:typeCode/start-redirect (first-party popup launch sets HttpOnly SameSite=Lax cookie + 302s, M-1)
    publicRouter.get('/:typeCode/start-redirect', ...callbackLimiter, async (req: Request, res: Response) => {
        setApiSecurityHeaders(res);
        const typeCode = validateRouteTypeCode(req.params['typeCode']);
        if (!typeCode) {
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
                Provider: typeCode,
                Slug: typeCode,
                ErrorCode: 'invalid_request',
                ErrorMessage: 'Missing or malformed OAuth launch ticket.',
                TargetOrigin: null,
            });
            return;
        }
        const redeemed = await service.RedeemLaunchTicket(typeCode, ticketParam.Value.trim());
        if (!redeemed.Ok || !redeemed.AuthorizeUrl || !redeemed.BrowserBindingNonce || !redeemed.CallbackPath) {
            sendCallbackHtml(res, 400, {
                Status: 'error',
                TypeId: redeemed.TypeId,
                Provider: redeemed.Provider,
                Slug: redeemed.Slug,
                ErrorCode: redeemed.ErrorCode ?? 'invalid_ticket',
                ErrorMessage: redeemed.ErrorMessage ?? 'Unable to launch OAuth authorization session.',
                TargetOrigin: null,
            });
            return;
        }
        const safeAuthorizeRedirectUrl = BuildSanitizedProviderAuthorizeRedirectUrl(
            redeemed.Slug,
            redeemed.AuthorizeUrl,
            redeemed.ExpectedAuthorizeTemplate
        );
        if (!safeAuthorizeRedirectUrl) {
            sendCallbackHtml(res, 400, {
                Status: 'error',
                TypeId: redeemed.TypeId,
                Provider: redeemed.Provider,
                Slug: redeemed.Slug,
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
                Secure: shouldSetSecureCookie(req, options.ResolveRedirectUri?.(redeemed.Slug)),
            })
        );
        res.redirect(302, safeAuthorizeRedirectUrl);
    });

    // GET /oauth/connected-accounts/:typeCode/callback (unauthenticated; verified via HMAC-signed state + HttpOnly browser-binding cookie)
    publicRouter.get('/:typeCode/callback', ...callbackLimiter, async (req: Request, res: Response) => {
        const typeCode = validateRouteTypeCode(req.params['typeCode']);
        if (!typeCode) {
            sendCallbackHtml(res, 400, {
                Status: 'error',
                Provider: 'OAuth',
                Slug: 'oauth',
                ErrorCode: 'unsupported_provider',
                ErrorMessage: 'Unsupported connected account type.',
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
                Path: service.GetCallbackPath(typeCode),
                MaxAgeSeconds: 0,
                Secure: shouldSetSecureCookie(req, options.ResolveRedirectUri?.(typeCode)),
            })
        );

        const errorParam = readSingleQueryParam(req, 'error');
        const errorDescParam = readSingleQueryParam(req, 'error_description');
        const codeParam = readSingleQueryParam(req, 'code');
        const stateParam = readSingleQueryParam(req, 'state');

        if (!errorParam.Ok || !errorDescParam.Ok || !codeParam.Ok || !stateParam.Ok) {
            sendCallbackHtml(res, 400, {
                Status: 'error',
                Provider: typeCode,
                Slug: typeCode,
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
                Provider: typeCode,
                Slug: typeCode,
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
                Provider: typeCode,
                Slug: typeCode,
                ErrorCode: 'invalid_request',
                ErrorMessage: 'Missing required OAuth code or state parameter.',
                TargetOrigin: null,
            });
            return;
        }

        // Security (B1 + H-1): Callback validates HMAC state AND B1 browser cookie WITHOUT consuming nonce or exchanging tokens;
        // code + state are posted strictly to the verified Explorer opener origin for authenticated POST /complete.
        const verified = await service.VerifyCallbackState(typeCode, state, cookieValue);
        const safeOrigin = ResolveAllowedConnectedAccountOrigin(verified.Origin, options.AllowedFrontendOrigins, originOptions);
        if (!verified.Ok || !safeOrigin) {
            sendCallbackHtml(res, 400, {
                Status: 'error',
                TypeId: verified.TypeId,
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
            TypeId: verified.TypeId,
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
