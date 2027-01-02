/**
 * Core HTTP routes MJServer mounts itself, every one under MJAPI's base path (`MJAPI_BASE_PATH`) via {@link ApiRoute}.
 *
 * Extracted from `serve()` so `__tests__/apiRootBoot.test.ts` can mount them on a bare Express app with
 * `MJAPI_BASE_PATH=/api` and check every registered path. `serve()` still decides the ORDER (relative
 * to compression, the auth middleware, server extensions and Apollo); these functions only mount.
 *
 * The public anonymous-visitor engagement beacon (`/engagement`) is mounted by
 * {@link MountEngagementBeaconPublicRoute}, gated by `engagementBeacon.enabled` (`MJ_ENGAGEMENT_BEACON_ENABLED`).
 *
 * ALL new custom routes, webhooks and integrations belong in Server Extensions
 * (guides/SERVER_EXTENSIONS_GUIDE.md), not here.
 */
import cors from 'cors';
import { default as BodyParser } from 'body-parser';
import express, { type Application, type RequestHandler, type Router } from 'express';
import { LogError, LogWarning, Metadata } from '@memberjunction/core';
import { REALTIME_SDP_EXCHANGE_PATH } from '@memberjunction/ai';
import type { ServerExtensionLoader } from '@memberjunction/server-extensions-core';
import { configInfo } from './config.js';
import { ApiRootPath, ApiRoute } from './apiRoot.js';
import { CreateOAuthCallbackHandler } from './rest/OAuthCallbackHandler.js';
import {
    CreateConnectedAccountCorsMiddleware,
    type ConnectedAccountOriginOptions,
} from './oauth/connectedAccountOrigins.js';
import { CreateUserConnectedAccountOAuthRouters } from './oauth/UserConnectedAccountOAuthRoutes.js';
import { IsNonLoopbackPublicUrl } from './oauth/connectedAccountStateCrypto.js';
import { CreateSignatureWebhookHandler } from './rest/SignatureWebhookHandler.js';
import { CreateCommsWebhookHandler } from './rest/CommsWebhookHandler.js';
import { CreateMediaStreamRouter } from './rest/MediaStreamHandler.js';
import { CreateRealtimeSdpBrokerRouter } from './rest/RealtimeSdpBrokerHandler.js';
import { CreateLiveKitWebhookRouter, LIVEKIT_WEBHOOK_ROUTE_PATH } from './rest/LiveKitWebhookHandler.js';
import { CreateMagicLinkHandler, CreateMagicLinkJwksRouter, MagicLinkService, RegisterMagicLinkAuthProvider, MAGIC_LINK_MOUNT_PATH } from './auth/magicLink/index.js';
import { CreateWidgetHandler, WIDGET_MOUNT_PATH } from './realtimeWidget/index.js';
import { CreateRealtimeVerifyRouter, REALTIME_VERIFY_MOUNT_PATH, RealtimeSessionVerificationService } from './realtimeSessions/index.js';
import { CreateAuthProviderCatalogRouter, AUTH_CATALOG_MOUNT_PATH } from './auth/AuthProviderCatalogRouter.js';
import {
    CreateClientVersionPolicyRouter,
    CLIENT_VERSION_POLICY_MOUNT_PATH,
} from './clientVersionPolicy/ClientVersionPolicyRouter.js';
import { MountEngagementBeaconRoute } from './visitors/MountEngagementBeaconRoute.js';
import type { EngagementBeaconRouterOptions } from './visitors/EngagementBeaconRouter.js';
import { CreateIsolatedProvider } from './isolatedProvider.js';
import { CreatePagesEdgeRouter, PAGES_BEACON_PATH, PAGES_MOUNT_PATH } from './pages/index.js';
import { PublicClientIdentityResolver, PublicEdgeGuard } from './publicEdge/index.js';
import { RegisterLiveSchedulingAdapters } from '@memberjunction/inbox-server';
import {
    CreateBookingApiRouter,
    CreateBookingPageRouter,
    BOOKING_API_MOUNT_PATH,
    BOOKING_PAGE_MOUNT_PATH,
} from './booking/index.js';
import { AssertLocalDevAuthAllowed, IsLocalDevAuthEnabled, RegisterLocalDevAuthProvider } from './auth/localDevAuth.js';
import { CreateExternalOpsAuthMiddleware } from './externalOps/ExternalOpsAuthMiddleware.js';
import { CreateExternalOpsRESTRouter } from './externalOps/ExternalOpsRESTRouter.js';
import { EXTERNAL_OPS_REST_MOUNT_PATH } from './externalOps/ExternalOpsConstants.js';
import type { DataSourceInfo } from './types.js';
import type { StartupLogger } from './logging/StartupLogger.js';
import { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import {
    EventLoopStallMonitor,
    BuildHealthcheckPayload,
    BuildHealthcheckRLSEnforcementStatus,
    GetRecordAccessGrantDriftState,
    type HealthcheckRLSEnforcementStatus,
} from './eventLoopStallMonitor.js';

type RouteLog = Pick<StartupLogger, 'LogIf'>;

/** Routers (and host services) the public mounts create for post-auth mounting and extension sharing. */
export interface CoreAuthenticatedRouters {
    OAuth?: Router;
    OAuthCors?: RequestHandler;
    OAuthAllowedOrigins?: string[];
    MagicLink?: Router;
    MagicLinkService?: MagicLinkService;
    Widget?: Router;
}

/**
 * `/healthcheck` (readiness) and `/healthcheck/live` (liveness) — mounted first so platform probes never
 * meet the auth middleware. These answer once the server is ready; before that the startup gate
 * (`startupGate.ts`) answers the same paths (503 with the phase, and 200 for liveness).
 */
function getHealthcheckRLSEnforcementStatus(): HealthcheckRLSEnforcementStatus | null {
    const provider = Metadata.Provider; // global-provider-ok: readiness probe reflects the installed server provider's RLS health
    if (!(provider instanceof GenericDatabaseProvider)) {
        return null;
    }
    const report = provider.LastRLSEnforcementHealthReport;
    return BuildHealthcheckRLSEnforcementStatus({
        ReportStatus: report?.Status ?? null,
        ReportMode: report?.Mode ?? null,
        RolloutMode: provider.RLSEnforcementRolloutConfig.Mode,
        RuntimeDriftCount: provider.GetRLSEntitiesNeedingReconciliation().length,
        GrantDriftState: GetRecordAccessGrantDriftState(),
    });
}

export function MountHealthcheckRoute(app: Application, eventLoopMonitor?: EventLoopStallMonitor | null): void {
    app.get(ApiRoute('/healthcheck'), cors<cors.CorsRequest>(), (_req, res) => {
        res.status(200).json(BuildHealthcheckPayload(eventLoopMonitor?.GetSnapshot() ?? null, getHealthcheckRLSEnforcementStatus()));
    });
    app.get(ApiRoute('/healthcheck/live'), cors<cors.CorsRequest>(), (_req, res) => {
        res.status(200).json({ status: 'alive' });
    });
}

/**
 * The unauthenticated core routes (OAuth callback, eSignature webhook, media streaming, realtime SDP
 * broker, magic-link, widget, realtime verify). Each verifies its own capability (signature, token,
 * ticket), so they mount BEFORE the auth middleware. Returns the routers that belong after it.
 */
export function MountPublicCoreRoutes(app: Application, publicUrl: string, log: RouteLog): CoreAuthenticatedRouters {
    const oAuthMount = mountOAuthCallback(app, publicUrl, log);
    const routers: CoreAuthenticatedRouters = {
        OAuth: oAuthMount?.AuthenticatedRouter,
        OAuthCors: oAuthMount?.CorsMiddleware,
        OAuthAllowedOrigins: oAuthMount?.AllowedOrigins,
    };

    app.use(ApiRoute('/esignature'), cors<cors.CorsRequest>(), CreateSignatureWebhookHandler());
    log.LogIf('verbose', `[eSignature] Webhook route registered at ${ApiRoute('/esignature')}/webhook/:driverKey`);

    app.use(ApiRoute('/comms'), cors<cors.CorsRequest>(), CreateCommsWebhookHandler({
        WebhookRateLimit: configInfo.rateLimiting?.routes?.commsWebhooks,
        TrackingRateLimit: configInfo.rateLimiting?.routes?.commsTracking,
        UnsubscribeRateLimit: configInfo.rateLimiting?.routes?.commsUnsubscribe,
        RateLimit: configInfo.rateLimiting?.routes?.comms,
    }));
    log.LogIf('verbose', `[Comms] Public webhook/tracking/unsubscribe routes registered at ${ApiRoute('/comms')}`);

    mountPagesPublic(app, log);
    mountBookingPublic(app, publicUrl, log);

    // The `?token=` query param is the capability; an <audio>/<video> element can't send Authorization headers.
    app.use(ApiRoute('/media'), cors<cors.CorsRequest>(), CreateMediaStreamRouter({
        RateLimits: {
            Upload: configInfo.rateLimiting?.routes?.mediaUpload,
            Read: configInfo.rateLimiting?.routes?.mediaRead,
        },
    }));
    log.LogIf('verbose', `[Media] Streaming route registered at ${ApiRoute('/media')}/:fileId`);

    if (configInfo.realtime?.enabled) {
        app.use(ApiRoute(REALTIME_SDP_EXCHANGE_PATH), cors<cors.CorsRequest>(), CreateRealtimeSdpBrokerRouter());
        log.LogIf('verbose', `[Realtime] WebRTC SDP broker registered at ${ApiRoute(REALTIME_SDP_EXCHANGE_PATH)}`);
    }

    app.use(ApiRoute(LIVEKIT_WEBHOOK_ROUTE_PATH), cors<cors.CorsRequest>(), CreateLiveKitWebhookRouter());
    log.LogIf('verbose', `[LiveKit] Public webhook route registered at ${ApiRoute(LIVEKIT_WEBHOOK_ROUTE_PATH)}`);

    const magicLink = mountMagicLinkPublic(app, publicUrl, log);
    routers.MagicLink = magicLink?.authenticatedRouter;
    routers.MagicLinkService = magicLink?.service;
    routers.Widget = mountWidgetPublic(app, publicUrl, log);
    mountLocalDevAuthPublic(app, publicUrl, log);
    mountRealtimeVerify(app, log);
    return routers;
}

/**
 * Public MJ Pages SSR edge. Only `Published` pages with a published version render; every request
 * runs `PublicEdgeGuard` (CORS, rate limit, frame-ancestors) and gets a fresh-nonce strict CSP. The
 * router brings its own CORS handling through the guard, so no blanket `cors()` is applied here.
 *
 * Behind a reverse proxy / CDN, configure `MJ_PAGES_TRUSTED_PROXY_CIDRS` (comma-separated CIDRs)
 * and/or `MJ_PAGES_TRUSTED_PROXY_COUNT` (non-negative hop count) so per-visitor rate limiting
 * (including password-gate brute-force throttling) keys off the real client IP rather than the
 * shared proxy IP.
 */
function mountPagesPublic(app: Application, log: RouteLog): void {
    const trustedProxyCidrs = (process.env['MJ_PAGES_TRUSTED_PROXY_CIDRS'] ?? '')
        .split(',')
        .map((c) => c.trim())
        .filter((c) => c.length > 0);
    const rawProxyCount = process.env['MJ_PAGES_TRUSTED_PROXY_COUNT']?.trim();
    const parsedProxyCount = rawProxyCount && /^\d+$/.test(rawProxyCount) ? Number.parseInt(rawProxyCount, 10) : 0;
    const identityResolver = new PublicClientIdentityResolver({
        TrustedProxyCIDRs: trustedProxyCidrs,
        TrustedProxyCount: parsedProxyCount,
    });
    const guard = new PublicEdgeGuard({ IdentityResolver: identityResolver });

    app.use(ApiRoute(PAGES_MOUNT_PATH), CreatePagesEdgeRouter({
        BeaconURL: ApiRoute(`${PAGES_MOUNT_PATH}${PAGES_BEACON_PATH}`, { absolute: true }),
        ApiBasePath: ApiRootPath(),
        PublicPagesBaseURL: ApiRoute(PAGES_MOUNT_PATH, { absolute: true }),
        ExplorerBaseUrl: configInfo.magicLink?.explorerUrl,
        TrustForwardedHost: process.env['MJ_PAGES_TRUST_FORWARDED_HOST']?.trim().toLowerCase() === 'true',
        ContextUserForLookup: process.env['MJ_PAGES_CONTEXT_USER'],
        Guard: guard,
    }));
    log.LogIf('verbose', `[Pages] Public page SSR routes registered at ${ApiRoute(PAGES_MOUNT_PATH)}/:slug and ${ApiRoute(PAGES_MOUNT_PATH)}/domain/:hostname`);
}

/**
 * Public & Team Booking Links (`/book/:profile/:event`) and public booking API (`/booking/v1/*`).
 * Strictly separated from `/meet/*` (guest meeting join routes). Anonymous slot reads query ONLY
 * the Stored Busy Projection (`MJ: Calendar Availability Projections`), never live Graph/Google APIs.
 */
function mountBookingPublic(app: Application, publicUrl: string, log: RouteLog): void {
    // Composition root (Opus 5.6 H10): register live CommunicationEngine-backed calendar & OTP/approval adapters at startup
    RegisterLiveSchedulingAdapters();
    const originPolicy = collectBookingOriginPolicy(publicUrl);
    if (originPolicy.AllowedOrigins.length === 0 && !originPolicy.AllowAnyLoopbackOrigin) {
        LogWarning(
            '[Booking] Cross-origin /booking/v1/* allowlist is empty. Set MJ_EXPLORER_URL, MJ_EXPLORER_PUBLIC_URL, ' +
                'MJ_BOOKING_ALLOWED_ORIGINS, or explicit cors.allowedOrigins if Explorer and MJAPI are served on different origins.',
        );
    }
    const bookingOpts = {
        ApiBaseUrl: ApiRoute(BOOKING_API_MOUNT_PATH),
        PublicBookingBaseUrl: ApiRoute(BOOKING_PAGE_MOUNT_PATH, { absolute: true }),
        TurnstileSiteKey: process.env['MJ_TURNSTILE_SITE_KEY']?.trim() || undefined,
        ContextUserForLookup: process.env['MJ_SCHEDULING_PUBLIC_USER'] ?? process.env['MJ_PAGES_CONTEXT_USER'],
        AllowedOrigins: originPolicy.AllowedOrigins,
        AllowAnyLoopbackOrigin: originPolicy.AllowAnyLoopbackOrigin,
    };
    app.use(ApiRoute(BOOKING_PAGE_MOUNT_PATH), CreateBookingPageRouter(bookingOpts));
    app.use(ApiRoute(BOOKING_API_MOUNT_PATH), CreateBookingApiRouter(bookingOpts));
    log.LogIf(
        'verbose',
        `[Booking] Public booking routes registered at ${ApiRoute(BOOKING_PAGE_MOUNT_PATH)}/:profile/:event and ${ApiRoute(BOOKING_API_MOUNT_PATH)}/v1/*`,
    );
}

/**
 * Collects explicit cross-origin frontend origins permitted to call `/booking/v1/*`
 * (Explorer frontend origins plus optional comma-separated `MJ_BOOKING_ALLOWED_ORIGINS`).
 * Never reflects `*` wildcards; enables loopback dev origins only in non-production wildcard dev mode
 * when no explicit booking/Explorer origin allowlist was supplied.
 */
function collectBookingOriginPolicy(publicUrl: string): ConnectedAccountOriginPolicy {
    const basePolicy = collectConnectedAccountOriginPolicy(publicUrl);
    const origins = new Set<string>(basePolicy.AllowedOrigins);
    const extraRaw = process.env['MJ_BOOKING_ALLOWED_ORIGINS'] ?? '';
    let hasExplicitBookingOrigin = false;
    for (const part of extraRaw.split(',')) {
        const trimmed = part.trim();
        if (!trimmed || trimmed === '*') {
            continue;
        }
        hasExplicitBookingOrigin = true;
        try {
            const parsed = new URL(trimmed);
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                origins.add(parsed.origin);
            }
        } catch (error) {
            LogError(
                `[Booking] Ignoring unparseable MJ_BOOKING_ALLOWED_ORIGINS entry: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            );
        }
    }
    return {
        AllowedOrigins: Array.from(origins),
        AllowAnyLoopbackOrigin: hasExplicitBookingOrigin ? false : basePolicy.AllowAnyLoopbackOrigin,
    };
}

function mountLocalDevAuthPublic(app: Application, publicUrl: string, log: RouteLog): void {
    AssertLocalDevAuthAllowed();
    if (!IsLocalDevAuthEnabled()) {
        return;
    }
    RegisterLocalDevAuthProvider(publicUrl);
    if (!configInfo.magicLink?.enabled && !configInfo.widget?.enabled) {
        log.LogIf('verbose', `[LocalDevAuth] Reusing shared RS256 JWKS endpoint at ${ApiRoute(MAGIC_LINK_MOUNT_PATH)}/jwks.json`);
    }
    log.LogIf('verbose', `[LocalDevAuth] Local dev auth routes enabled at ${ApiRoute(AUTH_CATALOG_MOUNT_PATH)}/dev-login (localhost only)`);
}

interface ConnectedAccountOriginPolicy {
    AllowedOrigins: string[];
    AllowAnyLoopbackOrigin: boolean;
}

function collectConnectedAccountOriginPolicy(publicUrl: string): ConnectedAccountOriginPolicy {
    const origins = new Set<string>();
    let hasExplicitOriginConfig = false;
    const addCandidate = (raw: string | undefined): void => {
        const trimmed = raw?.trim();
        if (!trimmed || trimmed === '*') {
            return;
        }
        hasExplicitOriginConfig = true;
        try {
            const parsed = new URL(trimmed);
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                origins.add(parsed.origin);
            }
        } catch (error) {
            LogError(
                `[UserConnectedAccountOAuth] Ignoring unparseable frontend origin entry: ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
        }
    };

    // SF-7: Strictly allowlist Explorer frontend origins (never API publicUrl or magic-link redirect targets).
    addCandidate(configInfo.magicLink?.explorerUrl);
    addCandidate(process.env['MJ_MAGIC_LINK_EXPLORER_URL']);
    addCandidate(process.env['MJ_EXPLORER_URL']);
    addCandidate(process.env['MJ_EXPLORER_PUBLIC_URL']);
    for (const candidate of configInfo.cors?.allowedOrigins ?? []) {
        addCandidate(candidate);
    }

    // Local single-instance dev convenience when cors.allowedOrigins defaults to ['*'] on localhost and
    // no explicit Explorer URL env/config was supplied (never runs in production, non-loopback, or when
    // any explicit origin setting was provided — even if malformed).
    const isWildcardDev =
        !hasExplicitOriginConfig &&
        origins.size === 0 &&
        process.env['NODE_ENV']?.trim().toLowerCase() !== 'production' &&
        !IsNonLoopbackPublicUrl(publicUrl) &&
        (configInfo.cors?.allowedOrigins ?? ['*']).includes('*');
    if (isWildcardDev) {
        addCandidate('http://localhost:4200');
        addCandidate('http://localhost:4201');
        addCandidate('http://127.0.0.1:4200');
        addCandidate('http://127.0.0.1:4201');
    }
    return {
        AllowedOrigins: Array.from(origins),
        AllowAnyLoopbackOrigin: isWildcardDev,
    };
}

function isCredentialedOAuthPath(rawPath: string): boolean {
    const normalizedPath = rawPath.toLowerCase().replace(/\/+$/, '');
    return (
        normalizedPath === '/connected-accounts' ||
        normalizedPath.startsWith('/connected-accounts/') ||
        normalizedPath === '/initiate' ||
        normalizedPath === '/exchange' ||
        normalizedPath === '/complete'
    );
}

/**
 * Selects strict allowlisted credentialed CORS for `/connected-accounts/*`, `/initiate`, `/exchange`,
 * and `/complete` requests (so browsers accept/send `HttpOnly` OAuth binding cookies cross-origin),
 * and preserves standard CORS behavior for remaining sibling `/oauth/*` endpoints under `ApiRoute('/oauth')`.
 */
export function CreateOAuthCorsMiddleware(
    allowedConnectedAccountOrigins: readonly string[],
    originOptions?: ConnectedAccountOriginOptions
): RequestHandler {
    const connectedAccountCors = CreateConnectedAccountCorsMiddleware(allowedConnectedAccountOrigins, originOptions);
    const standardCors = cors<cors.CorsRequest>() as RequestHandler;
    return (req, res, next) => {
        if (isCredentialedOAuthPath(req.path)) {
            return connectedAccountCors(req, res, next);
        }
        return standardCors(req, res, next);
    };
}

function mountOAuthCallback(
    app: Application,
    publicUrl: string,
    log: RouteLog
): { AuthenticatedRouter: Router; CorsMiddleware: RequestHandler; AllowedOrigins: string[] } | undefined {
    if (!publicUrl) {
        LogError(
            '[OAuth] Skipping OAuth callback & Connected Accounts route registration because MJAPI publicUrl is empty. Set MJAPI_PUBLIC_URL to enable Microsoft 365 / Google / Slack Connected Accounts.'
        );
        return undefined;
    }
    const originPolicy = collectConnectedAccountOriginPolicy(publicUrl);
    const originOptions: ConnectedAccountOriginOptions = {
        AllowAnyLoopbackOrigin: originPolicy.AllowAnyLoopbackOrigin,
    };
    const oAuthCors = CreateOAuthCorsMiddleware(originPolicy.AllowedOrigins, originOptions);
    const rateLimits = {
        Callback: configInfo.rateLimiting?.routes?.oauthCallback,
        Authenticated: configInfo.rateLimiting?.routes?.oauthAuthenticated,
    };
    const { callbackRouter, authenticatedRouter } = CreateOAuthCallbackHandler({
        publicUrl,
        successRedirectUrl: ApiRoute('/oauth/success', { absolute: true }),
        errorRedirectUrl: ApiRoute('/oauth/error', { absolute: true }),
        // Constrains where a caller-supplied frontendReturnUrl may point (open-redirect guard).
        // Uses the same hardened Explorer/CORS origin policy as Connected Accounts so local dev
        // (http://localhost:4201) and MJ_EXPLORER_URL work while arbitrary origins fail closed.
        allowedFrontendOrigins: originPolicy.AllowedOrigins,
        AllowAnyLoopbackOrigin: originPolicy.AllowAnyLoopbackOrigin,
        RateLimits: rateLimits,
    });
    const connectedAccounts = CreateUserConnectedAccountOAuthRouters({
        ResolveRedirectUri: (slug) => ApiRoute(`/oauth/connected-accounts/${slug}/callback`, { absolute: true }),
        AllowedFrontendOrigins: originPolicy.AllowedOrigins,
        AllowAnyLoopbackOrigin: originPolicy.AllowAnyLoopbackOrigin,
        PublicUrl: publicUrl,
        RateLimits: rateLimits,
    });

    const combinedPublicRouter = express.Router();
    combinedPublicRouter.use(callbackRouter);
    combinedPublicRouter.use('/connected-accounts', connectedAccounts.PublicRouter);

    const combinedAuthenticatedRouter = express.Router();
    combinedAuthenticatedRouter.use(authenticatedRouter);
    combinedAuthenticatedRouter.use('/connected-accounts', connectedAccounts.AuthenticatedRouter);

    // The callback is unauthenticated (called by the external auth server).
    // Uses strict allowlisted credentialed CORS for `/oauth/connected-accounts/*` routes.
    app.use(ApiRoute('/oauth'), oAuthCors, combinedPublicRouter);
    log.LogIf(
        'verbose',
        `[OAuth] Callback routes registered at ${ApiRoute('/oauth')}/callback and ${ApiRoute('/oauth/connected-accounts')}/:typeCode/callback`
    );
    return {
        AuthenticatedRouter: combinedAuthenticatedRouter,
        CorsMiddleware: oAuthCors,
        AllowedOrigins: originPolicy.AllowedOrigins,
    };
}

/** Public magic-link router (JWKS + redeem). The invite-creation router + service are returned for post-auth / extensions. */
function mountMagicLinkPublic(
    app: Application,
    publicUrl: string,
    log: RouteLog,
): { authenticatedRouter: Router | undefined; service: MagicLinkService } | undefined {
    const magicLinkEnabled = Boolean(configInfo.magicLink?.enabled);
    const guestShareEnabled = Boolean(configInfo.magicLink?.artifactGuestSharing?.enabled);

    if (magicLinkEnabled || guestShareEnabled) {
        const { publicRouter, authenticatedRouter, service } = CreateMagicLinkHandler(publicUrl, configInfo.magicLink);
        MagicLinkService.SetActiveInstance(service);
        RegisterMagicLinkAuthProvider(publicUrl, configInfo.magicLink);
        app.use(ApiRoute(MAGIC_LINK_MOUNT_PATH), cors<cors.CorsRequest>(), publicRouter);
        log.LogIf('verbose', `[MagicLink] Public routes registered at ${ApiRoute(MAGIC_LINK_MOUNT_PATH)}/redeem and ${ApiRoute(MAGIC_LINK_MOUNT_PATH)}/jwks.json`);
        return {
            authenticatedRouter: magicLinkEnabled ? authenticatedRouter : undefined,
            service,
        };
    }

    // Public web widget and local-dev auth share the /magic-link/jwks.json endpoint without
    // exposing /magic-link/redeem or registering invite-redemption auth when magicLink & guest sharing are off.
    if (configInfo.widget?.enabled || IsLocalDevAuthEnabled()) {
        app.use(ApiRoute(MAGIC_LINK_MOUNT_PATH), cors<cors.CorsRequest>(), CreateMagicLinkJwksRouter());
        log.LogIf('verbose', `[MagicLink] Shared JWKS-only route registered at ${ApiRoute(MAGIC_LINK_MOUNT_PATH)}/jwks.json`);
    }

    return undefined;
}

/**
 * Public widget guest-session mint. It reuses the magic-link RS256 key, so when magic-link itself is
 * disabled the JWKS is published here — otherwise every guest token fails validation and the widget 401s.
 */
function mountWidgetPublic(app: Application, publicUrl: string, log: RouteLog): Router | undefined {
    if (!configInfo.widget?.enabled) {
        return undefined;
    }
    const { publicRouter, authenticatedRouter } = CreateWidgetHandler(publicUrl, configInfo.widget);
    app.use(ApiRoute(WIDGET_MOUNT_PATH), cors<cors.CorsRequest>(), publicRouter);
    if (!configInfo.magicLink?.enabled) {
        log.LogIf('verbose', `[Widget] Reusing shared RS256 signing key at ${ApiRoute(MAGIC_LINK_MOUNT_PATH)}/jwks.json (magic-link flow disabled)`);
    }
    log.LogIf('verbose', `[Widget] Public routes registered at ${ApiRoute(WIDGET_MOUNT_PATH)}/session and ${ApiRoute(WIDGET_MOUNT_PATH)}/session/refresh`);
    return authenticatedRouter;
}

/**
 * Realtime identity-verification links. The emailed single-use token is the capability. Mounted only when
 * verification can send mail AND protect its codes (realtime.identityVerification config).
 */
function mountRealtimeVerify(app: Application, log: RouteLog): void {
    const verification = RealtimeSessionVerificationService.Instance;
    if (configInfo.realtime?.identityVerification?.enabled && !verification.IsEnabled) {
        console.warn('[RealtimeVerify] realtime.identityVerification.enabled is true but verification is unavailable: it needs a communicationProvider or smsCommunicationProvider and an hmacSecret of at least 16 characters.');
    }
    if (!verification.IsEnabled) {
        return;
    }
    app.use(ApiRoute(REALTIME_VERIFY_MOUNT_PATH), cors<cors.CorsRequest>(), CreateRealtimeVerifyRouter());
    log.LogIf('verbose', `[RealtimeVerify] Public routes registered at ${ApiRoute(REALTIME_VERIFY_MOUNT_PATH)}/:token (GET) and ${ApiRoute(REALTIME_VERIFY_MOUNT_PATH)} (POST)`);
}

/**
 * Public anonymous-visitor engagement beacon (`/engagement/events`, `/beacon`, `/consent`, `/forget`), mounted
 * pre-auth because PublicEdgeGuard verifies each request against an Active `MJ: Public Endpoints` row.
 * Skipped when `engagementBeacon.enabled` is false. Every request resolves exactly one fresh isolated provider
 * (`CreateIsolatedProvider`, flagged `ProviderAlreadyIsolated` so the router never clones it again), shared by the
 * endpoint lookup and the `/forget` / `/consent` transactions — never the shared global provider.
 * `options` supply host callbacks (notably `ResolveContextUser`) and may override any config-derived setting.
 * Returns the mount path, or `undefined` when disabled.
 */
export function MountEngagementBeaconPublicRoute(
    app: Application,
    log: RouteLog,
    options: EngagementBeaconRouterOptions = {},
): string | undefined {
    const beaconConfig = configInfo.engagementBeacon;
    if (beaconConfig?.enabled === false) {
        log.LogIf('verbose', '[Visitors] Public engagement beacon disabled (engagementBeacon.enabled = false)');
        return undefined;
    }
    const mountPath = MountEngagementBeaconRoute(app, {
        ResolveProvider: () => CreateIsolatedProvider(),
        ProviderAlreadyIsolated: true,
        RequireOptInWhenJurisdictionUnknown: beaconConfig?.requireOptInWhenJurisdictionUnknown ?? true,
        CookieSameSite: beaconConfig?.cookieSameSite ?? 'Lax',
        SecureCookies: beaconConfig?.secureCookies ?? true,
        CookieDomain: beaconConfig?.cookieDomain,
        ReturnVisitorKeyInResponse: beaconConfig?.returnVisitorKeyInResponse ?? false,
        TrustProxyHeaders: beaconConfig?.trustProxyHeaders ?? false,
        TrustCloudflareHeaders: beaconConfig?.trustCloudflareHeaders ?? false,
        PreflightAllowedOrigins: beaconConfig?.preflightAllowedOrigins,
        ...options,
    });
    log.LogIf('verbose', `[Visitors] Public engagement beacon registered at ${mountPath}/events and ${mountPath}/beacon`);
    return mountPath;
}

/** `/health/extensions` — always mounted; an empty array when no extensions loaded. */
export function MountExtensionHealthRoute(app: Application, loader: ServerExtensionLoader): void {
    app.get(ApiRoute('/health/extensions'), async (_req, res) => {
        const results = await loader.HealthCheckAll();
        const allHealthy = results.length === 0 || results.every((r) => r.Healthy);
        res.status(allHealthy ? 200 : 503).json({ extensions: results });
    });
}

/**
 * Public authentication-provider catalog. The browser needs it BEFORE it holds a token; it publishes only
 * the non-secret allow-list (AuthProviderEngine.GetPublicCatalog).
 */
export function MountAuthCatalogRoute(app: Application, log: RouteLog): void {
    app.use(ApiRoute(AUTH_CATALOG_MOUNT_PATH), cors<cors.CorsRequest>(), CreateAuthProviderCatalogRouter());
    log.LogIf('verbose', `[Auth] Public provider catalog and login screen registered at ${ApiRoute(AUTH_CATALOG_MOUNT_PATH)}/providers and ${ApiRoute(AUTH_CATALOG_MOUNT_PATH)}/login-screen`);
}

/**
 * Public client version policy (`GET /client-version-policy`). Mounted pre-auth via `ApiRoute()` so
 * mobile and desktop clients can evaluate `minSupportedVersion` / `forceUpdate` on boot.
 */
export function MountClientVersionPolicyRoute(app: Application, log: RouteLog): void {
    app.use(
        ApiRoute(CLIENT_VERSION_POLICY_MOUNT_PATH),
        cors<cors.CorsRequest>(),
        CreateClientVersionPolicyRouter({ Config: configInfo.clientVersionPolicy })
    );
    log.LogIf('verbose', `[ClientVersionPolicy] Public client version policy registered at ${ApiRoute(CLIENT_VERSION_POLICY_MOUNT_PATH)}`);
}

/** The routers {@link MountPublicCoreRoutes} returned, mounted AFTER the unified auth middleware. */
export function MountAuthenticatedCoreRoutes(app: Application, routers: CoreAuthenticatedRouters, log: RouteLog): void {
    if (routers.OAuth) {
        const oAuthCors = routers.OAuthCors ?? (cors<cors.CorsRequest>() as RequestHandler);
        app.use(ApiRoute('/oauth'), oAuthCors, BodyParser.json(), routers.OAuth);
        log.LogIf('verbose', `[OAuth] Authenticated routes registered at ${ApiRoute('/oauth')}/status, /initiate and /exchange`);
    }
    if (routers.MagicLink) {
        app.use(ApiRoute(MAGIC_LINK_MOUNT_PATH), cors<cors.CorsRequest>(), routers.MagicLink);
        log.LogIf('verbose', `[MagicLink] Authenticated route registered at ${ApiRoute(MAGIC_LINK_MOUNT_PATH)}/create`);
    }
    // A verified visitor (post magic-link upgrade) promotes their anonymous trail here.
    if (routers.Widget) {
        app.use(ApiRoute(WIDGET_MOUNT_PATH), cors<cors.CorsRequest>(), routers.Widget);
        log.LogIf('verbose', `[Widget] Authenticated route registered at ${ApiRoute(WIDGET_MOUNT_PATH)}/resolve-identity`);
    }
}

/**
 * Determines whether an Express `req.path` relative to the primary GraphQL mount (`graphqlRootPath`)
 * is an exact allowed GraphQL endpoint path (White Hat OPS-GQL-ISOLATION-01).
 *
 * Always admits the mount root (`''` or `'/'`). When `graphqlRootPath` does not already end with
 * `/graphql` (e.g., default `'/'` or `'/api'`), also admits the standard exact `'/graphql'` (and
 * `'/graphql/'`) alias used by HTTP GraphQL clients while strictly rejecting `/graphql/ops`,
 * `/graphql/ops/*`, `/graphql/<other>`, and every other subpath.
 */
export function IsAllowedPrimaryGraphQLSubpath(reqPath: string, graphqlRootPath: string): boolean {
    if (reqPath === '' || reqPath === '/') {
        return true;
    }
    const mountedAtGraphQL = /\/graphql\/?$/i.test(graphqlRootPath);
    if (!mountedAtGraphQL && (reqPath === '/graphql' || reqPath === '/graphql/')) {
        return true;
    }
    return false;
}

/**
 * Creates a fail-closed HTTP 404 handler for disabled external Remote Operations surfaces
 * (`/graphql/ops` and `/api/v1/ops`). Mounted before the primary GraphQL and generic REST
 * routers so requests never fall through into the internal Apollo schema or generic entity
 * CRUD router when `externalOpsSurface.enabled` is false (White Hat OPS-GQL-ISOLATION-01 / OPS-REST).
 */
export function CreateDisabledExternalOpsHandler(surface: 'REST' | 'GraphQL'): express.RequestHandler {
    return (_req: express.Request, res: express.Response): void => {
        res.setHeader('Cache-Control', 'no-store');
        res.status(404).json({
            error: 'Not Found',
            code: 'EXTERNAL_OPS_SURFACE_DISABLED',
            message: `External Remote Operations ${surface} surface is disabled.`,
        });
    };
}

/**
 * Mounts the hardened external Remote Operations REST surface (`ApiRoute(restPath)`, default
 * `/api/v1/ops`) when `externalOpsSurface.enabled` is true. When disabled, mounts a fail-closed
 * HTTP 404 handler on that path (preventing fallthrough to the generic `/api/v1/:entity/:id`
 * REST router) and returns `undefined`. Mounted PRE-AUTH with {@link CreateExternalOpsAuthMiddleware}
 * so both `PublicAnonymous` and authenticated external operations are served cleanly while invalid
 * credentials still fail closed with 401.
 */
export function MountExternalOpsRESTRoute(
    app: Application,
    dataSources: DataSourceInfo[],
    log: RouteLog,
): string | undefined {
    const extConfig = configInfo.externalOpsSurface;
    const restPath = extConfig?.restPath || EXTERNAL_OPS_REST_MOUNT_PATH;
    const mountPath = ApiRoute(restPath);
    if (!extConfig?.enabled) {
        app.use(mountPath, CreateDisabledExternalOpsHandler('REST'));
        return undefined;
    }
    const authMiddleware = CreateExternalOpsAuthMiddleware(dataSources);
    const restRouter = CreateExternalOpsRESTRouter({
        ResolveProvider: async () => CreateIsolatedProvider(),
        Config: {
            RestPath: restPath,
            DefaultMaxInputBytes: extConfig.defaultMaxInputBytes,
            AllowedOrigins: extConfig.allowedOrigins,
            EnforceOriginCheck: extConfig.enforceOriginCheck,
            PublicUrl: configInfo.publicUrl,
        },
    });
    app.use(mountPath, authMiddleware, restRouter);
    log.LogIf('verbose', `[ExternalOps] External REST operations surface registered at ${mountPath}/:opName`);
    return mountPath;
}
