/**
 * @fileoverview OAuth Callback Handler for MCP OAuth flows
 *
 * Handles OAuth authorization callbacks from external authorization servers.
 * This endpoint is unauthenticated since it's called by the auth server after user consent.
 *
 * Endpoints:
 * - GET /api/v1/oauth/callback - Authorization callback
 * - GET /api/v1/oauth/status/:stateParameter - Poll for authorization status (authenticated)
 * - POST /api/v1/oauth/initiate - Initiate OAuth flow (authenticated)
 *
 * @module @memberjunction/server/rest/OAuthCallbackHandler
 */

import crypto from 'node:crypto';
import express from 'express';
import { LogError, LogStatus, RunView, UserInfo } from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { UserCache } from '@memberjunction/generic-database-provider';
import { OAuthManager, MCPClientManager, RedactOAuthUrlForLog } from '@memberjunction/ai-mcp-client';
import type { MCPServerOAuthConfig } from '@memberjunction/ai-mcp-client';
import { GetImpersonationSession } from '../auth/impersonationGuard.js';
import { IsScopeLimitedPrincipal } from '../auth/scopeLimitedPrincipal.js';
import { ResolveStateHmacSecret } from '../oauth/connectedAccountStateCrypto.js';
import { CreateRouteRateLimiter } from './routeRateLimit.js';
import type { RouteRateLimitSettings } from '../routeRateLimitConfigUnits.js';

/** Entity name for MCP Server Connections */
const ENTITY_MCP_SERVER_CONNECTIONS = 'MJ: MCP Server Connections';

/** Entity name for MCP Servers */
const ENTITY_MCP_SERVERS = 'MJ: MCP Servers';

/** Entity name for OAuth Authorization States */
const ENTITY_OAUTH_AUTHORIZATION_STATES = 'MJ: O Auth Authorization States';

/** Browser-binding cookie name for MCP OAuth flows (HttpOnly; SameSite=Lax; Secure on HTTPS). */
export const MCP_OAUTH_BINDING_COOKIE_NAME = 'mj_mcp_oauth_cb';

/** StateParameter prefix stamped by browser-bound `POST /oauth/initiate` flows. */
export const MCP_BROWSER_BOUND_STATE_PREFIX = 'cb1.';

/** Cookie TTL in seconds matching the 5-minute MCP OAuth authorization state window. */
const MCP_OAUTH_COOKIE_MAX_AGE_SECONDS = 5 * 60; // 300s matching DEFAULT_AUTH_TIMEOUT_MINUTES

/** 16-byte CSPRNG nonce length per CSP Level 3 §8 for callback HTML responses. */
const CSP_NONCE_BYTE_LENGTH = 16; // 128-bit CSP nonce entropy

/** 32-byte HKDF output length for HMAC-SHA256 browser-binding key derivation. */
const DERIVED_KEY_BYTE_LENGTH = 32; // 256-bit HMAC key length

/** Maximum accepted state parameter length before lookup. */
const MAX_STATE_PARAM_LENGTH = 256; // Bounded length guard matching nvarchar(128) + margin

/** Domain-separated HKDF info string for MCP OAuth browser-binding cookie tokens. */
const MCP_COOKIE_BINDING_HKDF_INFO = 'mj-mcp-oauth-browser-binding-v1';

const LOOPBACK_HOSTS = new Set<string>(['localhost', '127.0.0.1', '::1', '[::1]']);

function sqlUuid(value: string, argName: string): string {
    if (typeof value !== 'string' || !IsValidUUID(value)) {
        throw new Error(`${argName} must be a UUID`);
    }
    return EscapeSQLString(value);
}

/**
 * Configuration for OAuth callback handler
 */
export interface OAuthCallbackHandlerOptions {
    /** Base URL for this MJAPI instance (for redirects) */
    publicUrl: string;  // case-violation-ok-legacy-back-compat: renaming it broke a use the checker could not see from the declaration — the compile proved it
    /** URL to redirect to after successful authorization */
    successRedirectUrl?: string;  // case-violation-ok-legacy-back-compat: renaming it broke a use the checker could not see from the declaration — the compile proved it
    /** URL to redirect to after failed authorization */
    errorRedirectUrl?: string;  // case-violation-ok-legacy-back-compat: renaming it broke a use the checker could not see from the declaration — the compile proved it
    /**
     * Origins a caller-supplied `frontendReturnUrl` is allowed to point at, so the OAuth callback
     * cannot be turned into an open redirect from the trusted MJAPI origin. Normally wired to
     * `cors.allowedOrigins`. Pass `['*']` to allow any origin — MJ's backward-compatible default
     * CORS posture, and what a deployment that has not narrowed `cors.allowedOrigins` gets.
     *
     * REQUIRED on purpose. An optional field defaulting to allow-all is fail-open: a construction
     * site that forgets it loses the open-redirect protection silently, with nothing to notice.
     * Being required makes that a compile error instead. The handler is not exported from this
     * package's barrel and the package declares no subpath exports, so no consumer outside MJServer
     * can construct it — revisit this if it is ever added to the public API.
     *
     * Injected rather than read from `configInfo` directly so this module has no import-time
     * dependency on configuration loading — importing the config module validates the whole config
     * as a side effect, which makes this handler unimportable in any context without one.
     */
    allowedFrontendOrigins: string[];  // case-violation-ok-legacy-back-compat: renaming it broke a use the checker could not see from the declaration — the compile proved it

    /**
     * When `true` (local wildcard dev mode only), permits `http:` loopback origins
     * (`localhost`, `127.0.0.1`, `[::1]`) as `frontendReturnUrl` targets. Defaults to `false`.
     */
    AllowAnyLoopbackOrigin?: boolean;

    /**
     * Optional override for the HMAC secret used to bind the browser cookie to the OAuth state
     * (primarily for deterministic unit testing). Defaults to `MJ_OAUTH_STATE_HMAC_SECRET`.
     */
    StateHmacSecret?: string;

    /**
     * Per-route limiter settings for the unauthenticated callback routes and the authenticated
     * routes (normally `configInfo.rateLimiting.routes`). Omitted groups use
     * the defaults in `routeRateLimitConfigUnits.ts`, which are on.
     */
    RateLimits?: {
        Callback?: Partial<RouteRateLimitSettings>;
        Authenticated?: Partial<RouteRateLimitSettings>;
    };
}

/**
 * Handles OAuth callbacks and related endpoints for MCP server authentication.
 *
 * The callback endpoint is unauthenticated because it's called by external auth servers.
 * It uses the state parameter to look up the authorization context and validate the flow.
 *
 * NOTE: `allowedFrontendOrigins` is what prevents the callback becoming an open redirect, and is
 * required so it cannot be forgotten. Wire it to `configInfo.cors?.allowedOrigins`; `['*']` allows
 * any origin, matching MJ's default CORS posture.
 *
 * @example
 * ```typescript
 * const oauthHandler = new OAuthCallbackHandler({
 *     publicUrl: 'https://api.example.com',
 *     allowedFrontendOrigins: configInfo.cors?.allowedOrigins ?? ['*']
 * });
 *
 * // Mount unauthenticated callback route
 * app.use('/api/v1/oauth', oauthHandler.getCallbackRouter());
 *
 * // Mount authenticated routes
 * app.use('/api/v1/oauth', authMiddleware, oauthHandler.getAuthenticatedRouter());
 * ```
 */
export class OAuthCallbackHandler {
    private readonly options: OAuthCallbackHandlerOptions;
    private readonly oauthManager: OAuthManager;
    private readonly callbackRouter: express.Router;
    private readonly authenticatedRouter: express.Router;

    constructor(options: OAuthCallbackHandlerOptions) {
        this.options = {
            successRedirectUrl: `${options.publicUrl}/oauth/success`,
            errorRedirectUrl: `${options.publicUrl}/oauth/error`,
            ...options
        };
        this.oauthManager = new OAuthManager();
        this.callbackRouter = express.Router();
        this.authenticatedRouter = express.Router();
        this.setupRoutes();
    }

    /**
     * Sets up all routes for OAuth handling.
     */
    private setupRoutes(): void {
        // Per-IP limiters (on by default; see routeRateLimit.ts). One instance per router so the
        // unauthenticated callback pages and the authenticated API keep separate budgets.
        const callbackLimiter = CreateRouteRateLimiter('oauthCallback', this.options.RateLimits?.Callback);
        const authenticatedLimiter = CreateRouteRateLimiter('oauthAuthenticated', this.options.RateLimits?.Authenticated);

        // Unauthenticated callback route
        this.callbackRouter.get('/callback', ...callbackLimiter, this.handleCallback.bind(this));

        // Success and error pages (unauthenticated - user is redirected here after OAuth)
        this.callbackRouter.get('/success', ...callbackLimiter, this.handleSuccessPage.bind(this));
        this.callbackRouter.get('/error', ...callbackLimiter, this.handleErrorPage.bind(this));

        // Authenticated routes
        this.authenticatedRouter.get('/status/:stateParameter', ...authenticatedLimiter, this.getStatus.bind(this));
        this.authenticatedRouter.post('/initiate', ...authenticatedLimiter, this.initiateFlow.bind(this));
        this.authenticatedRouter.post('/exchange', ...authenticatedLimiter, this.handleExchange.bind(this));
        this.authenticatedRouter.post('/complete', ...authenticatedLimiter, this.handleExchange.bind(this));
    }

    /**
     * Renders a success page after OAuth authorization completes.
     */
    private handleSuccessPage(req: express.Request, res: express.Response): void {
        const nonce = crypto.randomBytes(CSP_NONCE_BYTE_LENGTH).toString('base64url');
        this.setHtmlSecurityHeaders(res, nonce);
        const { connectionId } = req.query;
        const safeConnectionId = connectionId ? this.escapeHtml(String(connectionId)) : '';
        res.status(200).send(`
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Authorization Successful</title>
    <style nonce="${nonce}">
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); }
        .container { background: white; padding: 3rem; border-radius: 1rem; box-shadow: 0 20px 60px rgba(0,0,0,0.3); text-align: center; max-width: 400px; }
        .icon { font-size: 4rem; margin-bottom: 1rem; }
        h1 { color: #22c55e; margin: 0 0 1rem; }
        p { color: #64748b; margin: 0 0 1.5rem; line-height: 1.6; }
        .details { background: #f1f5f9; padding: 1rem; border-radius: 0.5rem; font-size: 0.875rem; color: #475569; word-break: break-all; }
    </style>
</head>
<body>
    <div class="container">
        <div class="icon">✅</div>
        <h1>Authorization Successful</h1>
        <p>Your MCP server connection has been authorized. You can close this window and return to MemberJunction.</p>
        ${safeConnectionId ? `<div class="details">Connection ID: ${safeConnectionId}</div>` : ''}
    </div>
</body>
</html>
        `);
    }

    /**
     * Renders an error page when OAuth authorization fails.
     */
    private handleErrorPage(req: express.Request, res: express.Response): void {
        const nonce = crypto.randomBytes(CSP_NONCE_BYTE_LENGTH).toString('base64url');
        this.setHtmlSecurityHeaders(res, nonce);
        const { error, error_description } = req.query;
        const errorCode = this.escapeHtml(error ? String(error) : 'unknown_error');
        const errorMessage = this.escapeHtml(error_description ? String(error_description) : 'An error occurred during authorization.');

        res.status(200).send(`
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Authorization Failed</title>
    <style nonce="${nonce}">
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); }
        .container { background: white; padding: 3rem; border-radius: 1rem; box-shadow: 0 20px 60px rgba(0,0,0,0.3); text-align: center; max-width: 400px; }
        .icon { font-size: 4rem; margin-bottom: 1rem; }
        h1 { color: #ef4444; margin: 0 0 1rem; }
        p { color: #64748b; margin: 0 0 1.5rem; line-height: 1.6; }
        .error-code { background: #fef2f2; color: #991b1b; padding: 0.5rem 1rem; border-radius: 0.5rem; font-family: monospace; display: inline-block; margin-bottom: 1rem; }
        .error-message { background: #f1f5f9; padding: 1rem; border-radius: 0.5rem; font-size: 0.875rem; color: #475569; }
    </style>
</head>
<body>
    <div class="container">
        <div class="icon">❌</div>
        <h1>Authorization Failed</h1>
        <div class="error-code">${errorCode}</div>
        <div class="error-message">${errorMessage}</div>
        <p style="margin-top: 1.5rem;">Please close this window and try again.</p>
    </div>
</body>
</html>
        `);
    }

    /**
     * Handles the OAuth authorization callback.
     *
     * Verifies the `HttpOnly; SameSite=Lax` browser-binding cookie in constant time against
     * `(state, userId, connectionId)` before exchanging the authorization code, preventing
     * Login CSRF and cross-user account mix-up attacks (F-11). Never logs raw `code` or `state`.
     *
     * @param req - Express request
     * @param res - Express response
     */
    private async handleCallback(req: express.Request, res: express.Response): Promise<void> {
        this.setApiSecurityHeaders(res);
        const { code, state, error, error_description } = req.query;
        // SECURITY: never log req.originalUrl or raw code/state parameters — redact query string.
        const safePath = RedactOAuthUrlForLog(req.originalUrl ?? req.path ?? '/oauth/callback');
        LogStatus(
            `[OAuth Callback] Received callback on ${safePath} ` +
            `(hasState=${Boolean(state)}, hasCode=${Boolean(code)}, hasError=${Boolean(error)})`
        );

        // Always clear the single-use browser-binding cookie once the callback hits.
        this.clearBrowserBindingCookie(req, res);

        // Validate state parameter is present and bounded
        if (!state || typeof state !== 'string' || state.length > MAX_STATE_PARAM_LENGTH) {
            this.redirectToError(res, 'invalid_request', 'Missing or invalid state parameter');
            return;
        }

        try {
            // Get system user for initial state lookup
            const systemUser = this.getSystemUser();
            if (!systemUser) {
                LogError('[OAuth Callback] System user not available');
                this.redirectToError(res, 'server_error', 'System configuration error');
                return;
            }

            // Look up the authorization state to get the user context
            const authState = await this.loadAuthorizationState(state, systemUser);
            if (!authState) {
                this.redirectToError(res, 'invalid_state', 'Authorization state not found or expired');
                return;
            }

            // Reject non-Pending or expired states before touching upstream token endpoints
            if (authState.status !== 'Pending' || new Date() >= authState.expiresAt) {
                this.redirectToError(
                    res,
                    'invalid_state',
                    'Authorization state has already been used or expired',
                    authState.frontendReturnUrl
                );
                return;
            }

            // SECURITY (F-11 / P1-5 / P1-9): Distinguish cookie-bound flows (started via POST /oauth/initiate,
            // stamped with `cb1.` prefix and `mj_mcp_oauth_cb` cookie) from server-initiated flows
            // (MCPResolver.InitiateMCPOAuth / OAuthManager.GetAccessToken) where external IdP redirects
            // hit the pre-auth callbackRouter without an Authorization header or browser-binding cookie.
            const isCookieBoundFlow = state.startsWith(MCP_BROWSER_BOUND_STATE_PREFIX);
            const cookieValue = this.readCookieValue(req, MCP_OAUTH_BINDING_COOKIE_NAME);
            const attachedUser = this.resolveAttachedRequestUser(req);

            if (isCookieBoundFlow) {
                // Cookie-bound flow (`cb1.`): ALWAYS require exact constant-time matching cookie (fail closed if missing/mismatched).
                if (!this.verifyBrowserBindingToken(cookieValue, state, authState.userId, authState.connectionId)) {
                    LogError(`[OAuth Callback] Browser-binding cookie verification failed for connection ${authState.connectionId}`);
                    this.redirectToError(
                        res,
                        'invalid_state',
                        'Authorization browser session verification failed. Please retry from MemberJunction.',
                        authState.frontendReturnUrl
                    );
                    return;
                }
            } else if (cookieValue !== null) {
                // Non-prefixed server-initiated flow that nevertheless presented a browser-binding cookie: require exact match.
                if (!this.verifyBrowserBindingToken(cookieValue, state, authState.userId, authState.connectionId)) {
                    LogError(`[OAuth Callback] Browser-binding cookie verification failed for connection ${authState.connectionId}`);
                    this.redirectToError(
                        res,
                        'invalid_state',
                        'Authorization browser session verification failed. Please retry from MemberJunction.',
                        authState.frontendReturnUrl
                    );
                    return;
                }
            }
            // Note: For non-`cb1.` server-initiated flows without a cookie or Authorization header,
            // we proceed using the cryptographically random single-use `Pending` state + PKCE
            // `code_verifier` + non-expired TTL + allowlisted redirect validation. Whenever an
            // authenticated user IS attached, principal parity and session restrictions are enforced below.

            // Whenever an authenticated user is attached on the request, enforce principal parity and
            // reject scope-limited or impersonated sessions.
            if (attachedUser) {
                if (
                    !UUIDsEqual(attachedUser.ID, authState.userId) ||
                    IsScopeLimitedPrincipal(attachedUser) ||
                    GetImpersonationSession(attachedUser) !== null ||
                    GetImpersonationSession(req.userPayload) !== null
                ) {
                    LogError(`[OAuth Callback] Authenticated principal mismatch or restricted session on callback for connection ${authState.connectionId}`);
                    this.redirectToError(
                        res,
                        'forbidden',
                        'Authorization principal verification failed',
                        authState.frontendReturnUrl
                    );
                    return;
                }
            }

            // Get the actual user from cache
            const contextUser = UserCache.Users.find(u => UUIDsEqual(u.ID, authState.userId));
            if (!contextUser || IsScopeLimitedPrincipal(contextUser) || GetImpersonationSession(contextUser) !== null) {
                LogError(`[OAuth Callback] Eligible user context not found for connection ${authState.connectionId}`);
                this.redirectToError(res, 'server_error', 'User context not found', authState.frontendReturnUrl);
                return;
            }

            // Handle error from authorization server
            if (error) {
                const errorMessage = error_description ? String(error_description) : 'Authorization denied';
                await this.oauthManager.handleAuthorizationError(
                    state,
                    String(error),
                    errorMessage,
                    contextUser
                );
                this.redirectToError(res, String(error), errorMessage, authState.frontendReturnUrl);
                return;
            }

            // Validate authorization code is present
            if (!code || typeof code !== 'string') {
                this.redirectToError(res, 'invalid_request', 'Missing authorization code', authState.frontendReturnUrl);
                return;
            }

            // Exchange code for tokens (atomically consumes Pending state inside OAuthManager)
            const result = await this.oauthManager.completeAuthorizationFlow(state, code, contextUser);

            if (result.success) {
                LogStatus(`[OAuth Callback] Authorization completed for connection ${authState.connectionId}`);
                // Notify MCPClientManager that authorization has completed
                MCPClientManager.Instance.notifyOAuthAuthorizationCompleted(authState.connectionId, {
                    stateParameter: state,
                    completedAt: new Date().toISOString()
                });
                this.redirectToSuccess(res, state, authState.connectionId, authState.frontendReturnUrl);
            } else {
                LogError(`[OAuth Callback] Authorization failed for connection ${authState.connectionId}: ${result.errorCode ?? 'authorization_failed'}`);
                this.redirectToError(
                    res,
                    result.errorCode ?? 'authorization_failed',
                    result.errorMessage ?? 'Authorization failed',
                    authState.frontendReturnUrl
                );
            }

        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            LogError(`[OAuth Callback] Unexpected error: ${errorMessage}`);
            this.redirectToError(res, 'server_error', 'An unexpected error occurred');
        }
    }

    /**
     * Gets the status of an OAuth authorization flow.
     *
     * Authenticated endpoint for polling authorization status.
     *
     * @param req - Express request
     * @param res - Express response
     */
    private async getStatus(req: express.Request, res: express.Response): Promise<void> {
        this.setApiSecurityHeaders(res);
        const stateParam = req.params.stateParameter;
        const stateParameter = Array.isArray(stateParam) ? stateParam[0] : stateParam || '';
        const contextUser = this.requireFullUserSession(req, res);
        if (!contextUser) {
            return;
        }

        if (!stateParameter || stateParameter.length > MAX_STATE_PARAM_LENGTH) {
            res.status(400).json({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'Invalid state parameter'
            });
            return;
        }

        try {
            // Load with systemUser when available so System-only MJOAuthAuthorizationState still works,
            // then strictly enforce ownership against contextUser.ID below.
            const lookupUser = this.getSystemUser() ?? contextUser;
            const authState = await this.loadAuthorizationState(stateParameter, lookupUser);

            if (!authState) {
                res.status(404).json({
                    success: false,
                    errorCode: 'not_found',
                    errorMessage: 'Authorization state not found'
                });
                return;
            }

            // Verify user owns this state
            if (!UUIDsEqual(authState.userId, contextUser.ID)) {
                res.status(403).json({
                    success: false,
                    errorCode: 'forbidden',
                    errorMessage: 'Access denied'
                });
                return;
            }

            // Map status
            let status: 'pending' | 'completed' | 'failed' | 'expired';
            switch (authState.status) {
                case 'Pending':
                    status = new Date() >= authState.expiresAt ? 'expired' : 'pending';
                    break;
                case 'Completed':
                    status = 'completed';
                    break;
                case 'Failed':
                    status = 'failed';
                    break;
                case 'Expired':
                    status = 'expired';
                    break;
                default:
                    status = 'pending';
            }

            res.json({
                status,
                connectionId: authState.connectionId,
                completedAt: authState.completedAt?.toISOString(),
                errorCode: authState.errorCode,
                errorMessage: authState.errorDescription,
                isRetryable: status === 'failed' || status === 'expired'
            });

        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            LogError(`[OAuth Status] Error: ${errorMessage}`);
            res.status(500).json({
                success: false,
                errorCode: 'server_error',
                errorMessage: 'Failed to get authorization status'
            });
        }
    }

    /**
     * Initiates a new OAuth authorization flow.
     *
     * Authenticated endpoint for starting OAuth authorization. Stamps an `HttpOnly; SameSite=Lax`
     * browser-binding cookie bound to `(stateParameter, userId, connectionId)` so the callback
     * cannot be replayed into another user's browser session (F-11).
     *
     * @param req - Express request
     * @param res - Express response
     */
    private async initiateFlow(req: express.Request, res: express.Response): Promise<void> {
        this.setApiSecurityHeaders(res);
        // Coerce request-body values to strings up front. A JSON body can carry arrays/objects, and
        // passing those downstream unvalidated turns a bad request into a confusing internal failure.
        const connectionId: string = typeof req.body?.connectionId === 'string' ? req.body.connectionId : '';
        const { additionalScopes, frontendReturnUrl } = req.body ?? {};
        const contextUser = this.requireFullUserSession(req, res);
        if (!contextUser) {
            return;
        }

        if (!connectionId) {
            res.status(400).json({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'connectionId is required'
            });
            return;
        }

        // connectionId is a record ID (UUID). Reject anything else at the boundary so it can never
        // reach a SQL filter or downstream consumer as injectable input.
        if (!IsValidUUID(connectionId)) {
            res.status(400).json({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'connectionId must be a valid record identifier'
            });
            return;
        }

        // Reject a disallowed return URL here rather than at the callback. Otherwise the caller only
        // finds out after the whole OAuth round trip, by being silently sent to the default page.
        // An absent value is acceptable — see isFrontendReturnUrlAcceptable.
        if (!this.isFrontendReturnUrlAcceptable(frontendReturnUrl)) {
            res.status(400).json({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'frontendReturnUrl is not an allowed redirect target'
            });
            return;
        }

        try {
            // Load connection and server config
            const config = await this.loadConnectionConfig(connectionId, contextUser);
            if (!config) {
                res.status(404).json({
                    success: false,
                    errorCode: 'not_found',
                    errorMessage: 'Connection not found'
                });
                return;
            }

            // Build OAuth config
            const oauthConfig: MCPServerOAuthConfig = {
                OAuthIssuerURL: config.OAuthIssuerURL,
                OAuthScopes: additionalScopes
                    ? `${config.OAuthScopes ?? ''} ${additionalScopes}`.trim()
                    : config.OAuthScopes,
                OAuthMetadataCacheTTLMinutes: config.OAuthMetadataCacheTTLMinutes,
                OAuthClientID: config.OAuthClientID,
                OAuthClientSecretEncrypted: config.OAuthClientSecretEncrypted,
                OAuthRequirePKCE: config.OAuthRequirePKCE
            };

            if (!oauthConfig.OAuthIssuerURL) {
                res.status(400).json({
                    success: false,
                    errorCode: 'invalid_configuration',
                    errorMessage: 'OAuth is not configured for this server'
                });
                return;
            }

            // Initiate the flow (stamped cookieBound: true so callback enforces exact browser-binding cookie)
            const allowedOrigins = this.collectEffectiveAllowedOrigins();
            const result = await this.oauthManager.initiateAuthorizationFlow(
                connectionId,
                config.serverId,
                oauthConfig,
                this.options.publicUrl,
                contextUser,
                {
                    cookieBound: true,
                    ...(frontendReturnUrl
                        ? {
                            frontendReturnUrl: String(frontendReturnUrl),
                            allowedOrigins,
                            allowAnyLoopbackOrigin: this.options.AllowAnyLoopbackOrigin === true,
                        }
                        : {}),
                }
            );

            if (result.success && result.stateParameter) {
                // Bind this browser session to the newly minted OAuth state via HttpOnly; SameSite=Lax cookie
                this.setBrowserBindingCookie(req, res, result.stateParameter, contextUser.ID, connectionId);

                res.json({
                    success: true,
                    authorizationUrl: result.authorizationUrl,
                    stateParameter: result.stateParameter,
                    expiresAt: result.expiresAt?.toISOString(),
                    message: 'Please redirect the user to the authorization URL'
                });
            } else {
                res.status(400).json({
                    success: false,
                    errorCode: 'initiation_failed',
                    errorMessage: result.errorMessage
                });
            }

        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            LogError(`[OAuth Initiate] Error: ${errorMessage}`);
            res.status(500).json({
                success: false,
                errorCode: 'server_error',
                errorMessage: 'Failed to initiate OAuth flow'
            });
        }
    }

    /**
     * Exchanges an authorization code for tokens (two-step authenticated completion endpoint).
     *
     * Exposed at both `POST /oauth/complete` and `POST /oauth/exchange`. Verifies the
     * authenticated principal matches `authState.userId`, refuses scope-limited and impersonation
     * sessions, and verifies the browser-binding cookie in constant time when present.
     *
     * @param req - Express request with { code, state } in body
     * @param res - Express response
     */
    private async handleExchange(req: express.Request, res: express.Response): Promise<void> {
        this.setApiSecurityHeaders(res);
        const { code, state } = req.body ?? {};
        const contextUser = this.requireFullUserSession(req, res);
        if (!contextUser) {
            return;
        }

        if (!code || typeof code !== 'string') {
            res.status(400).json({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'Missing or invalid code parameter'
            });
            return;
        }

        if (!state || typeof state !== 'string' || state.length > MAX_STATE_PARAM_LENGTH) {
            res.status(400).json({
                success: false,
                errorCode: 'invalid_request',
                errorMessage: 'Missing or invalid state parameter'
            });
            return;
        }

        try {
            // Load the authorization state to verify user ownership (supports System-only state entity)
            const lookupUser = this.getSystemUser() ?? contextUser;
            const authState = await this.loadAuthorizationState(state, lookupUser);

            if (!authState) {
                res.status(404).json({
                    success: false,
                    errorCode: 'state_not_found',
                    errorMessage: 'Authorization state not found or expired'
                });
                return;
            }

            // Verify the authenticated user owns this authorization state
            if (!UUIDsEqual(authState.userId, contextUser.ID)) {
                LogError(`[OAuth Exchange] Principal mismatch on state completion for connection ${authState.connectionId}`);
                res.status(403).json({
                    success: false,
                    errorCode: 'forbidden',
                    errorMessage: 'You are not authorized to complete this authorization flow'
                });
                return;
            }

            // Cookie-bound flows (`cb1.`) MUST always present an exact matching browser-binding cookie
            // (fail closed if missing or mismatched); non-`cb1.` flows verify the cookie whenever present (P1-9).
            const isCookieBoundFlow = state.startsWith(MCP_BROWSER_BOUND_STATE_PREFIX);
            const cookieValue = this.readCookieValue(req, MCP_OAUTH_BINDING_COOKIE_NAME);
            if (isCookieBoundFlow || cookieValue !== null) {
                this.clearBrowserBindingCookie(req, res);
                if (!this.verifyBrowserBindingToken(cookieValue, state, contextUser.ID, authState.connectionId)) {
                    LogError(`[OAuth Exchange] Browser-binding cookie verification failed for connection ${authState.connectionId}`);
                    res.status(403).json({
                        success: false,
                        errorCode: 'browser_binding_mismatch',
                        errorMessage: 'OAuth browser session verification failed'
                    });
                    return;
                }
            }

            // Exchange code for tokens using OAuthManager (atomically consumes Pending state)
            const result = await this.oauthManager.completeAuthorizationFlow(state, code, contextUser);

            if (result.success) {
                LogStatus(`[OAuth Exchange] Successfully exchanged code for connection ${authState.connectionId}`);

                // Notify MCPClientManager that authorization has completed
                MCPClientManager.Instance.notifyOAuthAuthorizationCompleted(authState.connectionId, {
                    stateParameter: state,
                    completedAt: new Date().toISOString()
                });

                res.json({
                    success: true,
                    connectionId: authState.connectionId
                });
            } else {
                LogError(`[OAuth Exchange] Token exchange failed for connection ${authState.connectionId}: ${result.errorCode ?? 'exchange_failed'}`);
                res.status(400).json({
                    success: false,
                    errorCode: result.errorCode ?? 'exchange_failed',
                    errorMessage: result.errorMessage ?? 'Failed to exchange authorization code for tokens',
                    isRetryable: result.isRetryable ?? false
                });
            }
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            LogError(`[OAuth Exchange] Unexpected error: ${errorMessage}`);
            res.status(500).json({
                success: false,
                errorCode: 'server_error',
                errorMessage: 'An unexpected error occurred during token exchange'
            });
        }
    }

    // ========================================
    // Security & Cookie Binding Helpers
    // ========================================

    /**
     * Resolves an authenticated user attached to the request (`req.mjUser` or `req.userPayload`).
     */
    private resolveAttachedRequestUser(req: express.Request): UserInfo | undefined {
        const direct = (req['mjUser'] ?? req.userPayload?.userRecord) as UserInfo | undefined;
        if (direct) {
            return direct;
        }
        const email = req.userPayload?.email?.trim().toLowerCase();
        if (email) {
            return UserCache.Users.find((u) => u.Email?.trim().toLowerCase() === email);
        }
        return undefined;
    }

    /**
     * Requires an authenticated, non-scope-limited, non-impersonated user session.
     * Mirrors `requireFullUserSession` in Connected Accounts OAuth routes.
     */
    private requireFullUserSession(req: express.Request, res: express.Response): UserInfo | null {
        const contextUser = req['mjUser'] as UserInfo | undefined;
        if (!contextUser || !contextUser.ID?.trim()) {
            res.status(401).json({
                success: false,
                errorCode: 'unauthorized',
                errorMessage: 'Authentication required'
            });
            return null;
        }
        if (
            IsScopeLimitedPrincipal(contextUser) ||
            GetImpersonationSession(contextUser) !== null ||
            GetImpersonationSession(req.userPayload) !== null
        ) {
            res.status(403).json({
                success: false,
                errorCode: 'forbidden',
                errorMessage: 'MCP OAuth operations are not permitted for scope-limited or impersonated sessions'
            });
            return null;
        }
        return contextUser;
    }

    /**
     * Computes the HKDF/HMAC-SHA256 browser-binding MAC for a specific high-entropy CSPRNG state
     * correlation nonce (256-bit random CSRF nonce, never a user password).
     */
    private computeBrowserBindingToken(correlationNonce: string, userId: string, connectionId: string): string {
        const masterKey = ResolveStateHmacSecret(this.options.StateHmacSecret, this.options.publicUrl);
        const derivedMacKey = Buffer.from(
            crypto.hkdfSync('sha256', masterKey, Buffer.alloc(0), MCP_COOKIE_BINDING_HKDF_INFO, DERIVED_KEY_BYTE_LENGTH)
        );
        const bindingPayload = Buffer.from(
            `${correlationNonce}|${userId.trim().toLowerCase()}|${connectionId.trim().toLowerCase()}`,
            'utf8'
        );
        return crypto.createHmac('sha256', derivedMacKey).update(bindingPayload).digest('base64url');
    }

    /** Constant-time verification of the browser-binding cookie value against the expected HMAC token. */
    private verifyBrowserBindingToken(
        cookieValue: string | null | undefined,
        stateParameter: string,
        userId: string,
        connectionId: string
    ): boolean {
        const trimmed = cookieValue?.trim() ?? '';
        if (!trimmed) {
            return false;
        }
        const expected = this.computeBrowserBindingToken(stateParameter, userId, connectionId);
        const actualBuf = Buffer.from(trimmed, 'utf8');
        const expectedBuf = Buffer.from(expected, 'utf8');
        return actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf);
    }

    /** Reads a single cookie value from the HTTP Cookie header without external middleware. */
    private readCookieValue(req: express.Request, cookieName: string): string | null {
        const raw = req.headers?.['cookie'];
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
            } catch {
                return rawVal;
            }
        }
        return null;
    }

    private shouldSetSecureCookie(req: express.Request): boolean {
        if (req.secure || process.env['NODE_ENV'] === 'production') {
            return true;
        }
        const forwardedProto = typeof req.get === 'function'
            ? req.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
            : undefined;
        if (forwardedProto === 'https') {
            return true;
        }
        if (this.options.publicUrl) {
            try {
                if (new URL(this.options.publicUrl).protocol === 'https:') {
                    return true;
                }
            } catch {
                // Ignore unparseable publicUrl
            }
        }
        return false;
    }

    private formatBindingCookie(value: string, maxAgeSeconds: number, secure: boolean): string {
        const parts = [
            `${MCP_OAUTH_BINDING_COOKIE_NAME}=${encodeURIComponent(value)}`,
            'Path=/',
            `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
            'HttpOnly',
            'SameSite=Lax',
        ];
        if (secure) {
            parts.push('Secure');
        }
        return parts.join('; ');
    }

    private appendSetCookieHeader(res: express.Response, cookieValue: string): void {
        if (typeof res.append === 'function') {
            res.append('Set-Cookie', cookieValue);
        } else if (typeof res.setHeader === 'function') {
            res.setHeader('Set-Cookie', cookieValue);
        }
    }

    private setBrowserBindingCookie(
        req: express.Request,
        res: express.Response,
        stateParameter: string,
        userId: string,
        connectionId: string
    ): void {
        const token = this.computeBrowserBindingToken(stateParameter, userId, connectionId);
        const cookie = this.formatBindingCookie(token, MCP_OAUTH_COOKIE_MAX_AGE_SECONDS, this.shouldSetSecureCookie(req));
        this.appendSetCookieHeader(res, cookie);
    }

    private clearBrowserBindingCookie(req: express.Request, res: express.Response): void {
        const cookie = this.formatBindingCookie('', 0, this.shouldSetSecureCookie(req));
        this.appendSetCookieHeader(res, cookie);
    }

    private setApiSecurityHeaders(res: express.Response): void {
        if (typeof res.setHeader !== 'function') {
            return;
        }
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'DENY');
    }

    private setHtmlSecurityHeaders(res: express.Response, nonce: string): void {
        if (typeof res.setHeader !== 'function') {
            return;
        }
        this.setApiSecurityHeaders(res);
        res.setHeader(
            'Content-Security-Policy',
            [
                "default-src 'none'",
                `style-src 'nonce-${nonce}'`,
                "frame-ancestors 'none'",
                "base-uri 'none'",
                "form-action 'none'",
            ].join('; ')
        );
    }

    // ========================================
    // Helper Methods
    // ========================================

    /**
     * Escapes HTML-special characters in a string so untrusted (e.g. query-string-derived)
     * values can be safely interpolated into an HTML response without introducing
     * reflected-XSS. Escapes `&`, `<`, `>`, `"`, and `'`.
     *
     * @param value - The raw string to escape
     * @returns The HTML-escaped string
     */
    private escapeHtml(value: string): string {
        return value
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /**
     * Gets the system user from cache.
     */
    private getSystemUser(): UserInfo | null {
        try {
            return UserCache.Instance.GetSystemUser();
        } catch {
            return null;
        }
    }

    /**
     * Loads authorization state from database.
     */
    private async loadAuthorizationState(
        stateParameter: string,
        contextUser: UserInfo
    ): Promise<{
        connectionId: string;
        userId: string;
        status: string;
        errorCode?: string;
        errorDescription?: string;
        expiresAt: Date;
        completedAt?: Date;
        frontendReturnUrl?: string;
    } | null> {
        try {
            const rv = new RunView();
            const result = await rv.RunView<{
                MCPServerConnectionID: string;
                UserID: string;
                Status: string;
                ErrorCode: string | null;
                ErrorDescription: string | null;
                ExpiresAt: Date;
                CompletedAt: Date | null;
                FrontendReturnURL: string | null;
            }>({
                EntityName: ENTITY_OAUTH_AUTHORIZATION_STATES,
                ExtraFilter: `StateParameter='${EscapeSQLString(stateParameter)}'`,
                Fields: ['MCPServerConnectionID', 'UserID', 'Status', 'ErrorCode', 'ErrorDescription', 'ExpiresAt', 'CompletedAt', 'FrontendReturnURL'],
                ResultType: 'simple'
            }, contextUser);

            if (!result.Success || !result.Results || result.Results.length === 0) {
                return null;
            }

            const record = result.Results[0];
            return {
                connectionId: record.MCPServerConnectionID,
                userId: record.UserID,
                status: record.Status,
                errorCode: record.ErrorCode ?? undefined,
                errorDescription: record.ErrorDescription ?? undefined,
                expiresAt: new Date(record.ExpiresAt),
                completedAt: record.CompletedAt ? new Date(record.CompletedAt) : undefined,
                frontendReturnUrl: record.FrontendReturnURL ?? undefined
            };
        } catch (error) {
            LogError(`[OAuth Callback] Failed to load authorization state: ${error}`);
            return null;
        }
    }

    /**
     * Loads connection and server OAuth configuration.
     */
    private async loadConnectionConfig(
        connectionId: string,
        contextUser: UserInfo
    ): Promise<{
        serverId: string;
        OAuthIssuerURL?: string;
        OAuthScopes?: string;
        OAuthMetadataCacheTTLMinutes?: number;
        OAuthClientID?: string;
        OAuthClientSecretEncrypted?: string;
        OAuthRequirePKCE?: boolean;
    } | null> {
        try {
            const rv = new RunView();

            // Get connection to get server ID.
            // connectionId is caller-supplied (POST /oauth/initiate body); enforce strict UUID shape
            // (matching MCPResolver.getServerOAuthConfig) before interpolating into ExtraFilter.
            const connResult = await rv.RunView<{ MCPServerID: string }>({
                EntityName: ENTITY_MCP_SERVER_CONNECTIONS,
                ExtraFilter: `ID='${sqlUuid(connectionId, 'connectionId')}'`,
                Fields: ['MCPServerID'],
                ResultType: 'simple'
            }, contextUser);

            if (!connResult.Success || !connResult.Results || connResult.Results.length === 0) {
                return null;
            }

            const serverId = connResult.Results[0].MCPServerID;

            // Get server OAuth config
            const serverResult = await rv.RunView<{
                OAuthIssuerURL: string | null;
                OAuthScopes: string | null;
                OAuthMetadataCacheTTLMinutes: number | null;
                OAuthClientID: string | null;
                OAuthClientSecretEncrypted: string | null;
                OAuthRequirePKCE: boolean | null;
            }>({
                EntityName: ENTITY_MCP_SERVERS,
                ExtraFilter: `ID='${sqlUuid(serverId, 'serverId')}'`,
                Fields: [
                    'OAuthIssuerURL', 'OAuthScopes', 'OAuthMetadataCacheTTLMinutes',
                    'OAuthClientID', 'OAuthClientSecretEncrypted', 'OAuthRequirePKCE'
                ],
                ResultType: 'simple'
            }, contextUser);

            if (!serverResult.Success || !serverResult.Results || serverResult.Results.length === 0) {
                return null;
            }

            const server = serverResult.Results[0];
            return {
                serverId,
                OAuthIssuerURL: server.OAuthIssuerURL ?? undefined,
                OAuthScopes: server.OAuthScopes ?? undefined,
                OAuthMetadataCacheTTLMinutes: server.OAuthMetadataCacheTTLMinutes ?? undefined,
                OAuthClientID: server.OAuthClientID ?? undefined,
                OAuthClientSecretEncrypted: server.OAuthClientSecretEncrypted ?? undefined,
                OAuthRequirePKCE: server.OAuthRequirePKCE ?? undefined
            };
        } catch (error) {
            LogError(`[OAuth Callback] Failed to load connection config: ${error}`);
            return null;
        }
    }

    /**
     * Collects non-wildcard explicit origins (configured `allowedFrontendOrigins` plus built-in redirect origins).
     */
    private collectEffectiveAllowedOrigins(): string[] {
        const origins: string[] = [];
        const configured = Array.isArray(this.options.allowedFrontendOrigins)
            ? this.options.allowedFrontendOrigins
            : [];
        for (const entry of configured) {
            const cleaned = typeof entry === 'string' ? entry.trim() : '';
            if (cleaned && cleaned !== '*') {
                origins.push(cleaned);
            }
        }
        for (const builtIn of [this.options.successRedirectUrl, this.options.errorRedirectUrl, this.options.publicUrl]) {
            if (!builtIn) continue;
            try {
                origins.push(new URL(builtIn).origin);
            } catch {
                // Ignore unparseable built-in URL
            }
        }
        return origins;
    }

    /**
     * Strictly validates that a caller-supplied frontend return URL uses `http:` or `https:` with no
     * embedded credentials and matches an explicit allowlisted origin or built-in MJAPI redirect origin.
     * NEVER treats `'*'` as permitting arbitrary origins and NEVER allows `javascript:` or other non-HTTP(S) schemes.
     */
    private isFrontendReturnUrlAllowed(url: URL): boolean {
        if (
            (url.protocol !== 'http:' && url.protocol !== 'https:') ||
            url.username !== '' ||
            url.password !== ''
        ) {
            return false;
        }
        const normalizedOrigin = url.origin.toLowerCase();
        if (
            this.options.AllowAnyLoopbackOrigin === true &&
            url.protocol === 'http:' &&
            LOOPBACK_HOSTS.has(url.hostname.toLowerCase())
        ) {
            return true;
        }
        const allowed = Array.isArray(this.options.allowedFrontendOrigins)
            ? this.options.allowedFrontendOrigins
            : [];
        for (const entry of allowed) {
            const cleaned = typeof entry === 'string' ? entry.trim() : '';
            if (!cleaned || cleaned === '*') {
                continue;
            }
            try {
                const parsedAllowed = new URL(cleaned);
                if (
                    (parsedAllowed.protocol === 'http:' || parsedAllowed.protocol === 'https:') &&
                    parsedAllowed.origin.toLowerCase() === normalizedOrigin
                ) {
                    return true;
                }
            } catch {
                // Ignore unparseable allowlist entry
            }
        }
        for (const builtIn of [this.options.successRedirectUrl, this.options.errorRedirectUrl]) {
            try {
                if (builtIn && new URL(builtIn).origin.toLowerCase() === normalizedOrigin) {
                    return true;
                }
            } catch {
                // Ignore an unparseable built-in URL and keep checking.
            }
        }
        return false;
    }

    /**
     * Parses a caller-supplied return URL and applies {@link isFrontendReturnUrlAllowed}.
     *
     * @returns the parsed URL when it is well-formed AND points at an allowed origin, otherwise null.
     */
    private parseAllowedFrontendReturnUrl(frontendReturnUrl: string): URL | null {
        let url: URL;
        try {
            url = new URL(frontendReturnUrl);
        } catch {
            LogError(`[OAuth Callback] Invalid frontend return URL, falling back to default`);
            return null;
        }
        if (!this.isFrontendReturnUrlAllowed(url)) {
            LogError(`[OAuth Callback] frontend return URL origin '${url.origin}' not allowed, falling back to default`);
            return null;
        }
        return url;
    }

    /**
     * Boundary check for `/oauth/initiate` — validates the return URL before it is persisted onto
     * the authorization state, so a caller gets a 400 instead of a silent fallback later.
     *
     * An ABSENT value (undefined / null / empty string) is acceptable: it means "no return URL", and
     * every downstream consumer treats it that way via a truthiness check. Only a value the caller
     * actually supplied is validated — otherwise omitting the field, or sending an empty one, would
     * newly fail a request that has always worked.
     */
    private isFrontendReturnUrlAcceptable(frontendReturnUrl: unknown): boolean {
        if (!frontendReturnUrl) {
            return true;
        }
        return typeof frontendReturnUrl === 'string' && this.parseAllowedFrontendReturnUrl(frontendReturnUrl) !== null;
    }

    /**
     * Redirects to success page with state info.
     * If a frontend return URL is provided, redirects there instead of the default success page.
     */
    private redirectToSuccess(res: express.Response, state: string, connectionId: string, frontendReturnUrl?: string): void {
        // If frontend return URL is provided and points at an allowed origin, redirect there with
        // success parameters. Anything else falls through to the built-in page.
        const url = frontendReturnUrl ? this.parseAllowedFrontendReturnUrl(frontendReturnUrl) : null;
        if (url) {
            url.searchParams.set('oauth', 'success');
            url.searchParams.set('state', state);
            url.searchParams.set('connectionId', connectionId);
            // SECURITY: log only redacted origin+pathname, never the query string carrying state.
            LogStatus(`[OAuth Callback] Redirecting to frontend URL: ${RedactOAuthUrlForLog(url.toString())}`);
            res.redirect(302, url.toString());
            return;
        }

        // Default: redirect to built-in success page
        const defaultUrl = new URL(this.options.successRedirectUrl!);
        defaultUrl.searchParams.set('state', state);
        defaultUrl.searchParams.set('connectionId', connectionId);
        res.redirect(302, defaultUrl.toString());
    }

    /**
     * Redirects to error page with error info.
     * If a frontend return URL is provided, redirects there instead of the default error page.
     */
    private redirectToError(res: express.Response, errorCode: string, errorMessage: string, frontendReturnUrl?: string): void {
        // If frontend return URL is provided and points at an allowed origin, redirect there with
        // error parameters. Anything else falls through to the built-in page.
        const url = frontendReturnUrl ? this.parseAllowedFrontendReturnUrl(frontendReturnUrl) : null;
        if (url) {
            url.searchParams.set('oauth', 'error');
            url.searchParams.set('error', errorCode);
            url.searchParams.set('error_description', errorMessage);
            LogStatus(`[OAuth Callback] Redirecting to frontend URL with error: ${RedactOAuthUrlForLog(url.toString())}`);
            res.redirect(302, url.toString());
            return;
        }

        // Default: redirect to built-in error page
        const defaultUrl = new URL(this.options.errorRedirectUrl!);
        defaultUrl.searchParams.set('error', errorCode);
        defaultUrl.searchParams.set('error_description', errorMessage);
        res.redirect(302, defaultUrl.toString());
    }

    /**
     * Gets the router for unauthenticated callback endpoint.
     */
    public GetCallbackRouter(): express.Router {
        return this.callbackRouter;
    }

    /** @deprecated Use {@link GetCallbackRouter}. */
    public getCallbackRouter(): express.Router {
        return this.GetCallbackRouter();
    }

    /**
     * Gets the router for authenticated OAuth endpoints.
     */
    public GetAuthenticatedRouter(): express.Router {
        return this.authenticatedRouter;
    }

    /** @deprecated Use {@link GetAuthenticatedRouter}. */
    public getAuthenticatedRouter(): express.Router {
        return this.GetAuthenticatedRouter();
    }
}

/**
 * Creates and configures the OAuth callback handler.
 *
 * @param options - Handler configuration
 * @returns Object with callback and authenticated routers
 */
export function CreateOAuthCallbackHandler(options: OAuthCallbackHandlerOptions): {
    callbackRouter: express.Router;
    authenticatedRouter: express.Router;
} {
    const handler = new OAuthCallbackHandler(options);
    return {
        callbackRouter: handler.getCallbackRouter(),
        authenticatedRouter: handler.getAuthenticatedRouter()
    };
}

/** @deprecated Use {@link CreateOAuthCallbackHandler}. */
export function createOAuthCallbackHandler(options: OAuthCallbackHandlerOptions): {
    callbackRouter: express.Router;
    authenticatedRouter: express.Router;
} {
    return CreateOAuthCallbackHandler(options);
}
