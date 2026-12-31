/**
 * @fileoverview `PagesEdgeRouter` — server-side rendering of published MJ Pages on MJAPI.
 *
 * Mounted pre-auth by `MountPublicCoreRoutes` at `ApiRoute(PAGES_MOUNT_PATH)`. Per request it:
 * 1. creates an isolated provider + configured public principal (never the global provider);
 * 2. resolves the host (`Host`, or `X-Forwarded-Host` when trusted) or an explicit `/domain/:hostname`;
 * 3. loads the serving `MJ: Page Domains` row, applies safe redirects, headers, and favicon;
 * 4. loads the `Published` page and its pinned published `MJ: Page Versions` row;
 * 5. validates and sanitizes `SpecJSON`;
 * 6. runs `PublicEdgeGuard` (the page's `MJ: Public Endpoints` policy, or a default page policy);
 * 7. assigns the split-test variant BEFORE any HTML exists (no flash of original content);
 * 8. resolves the pinned BrandKit version and compiles `--mj-page-*` tokens;
 * 9. renders with a hash CSP for static artifacts or a fresh nonce for dynamic content;
 * 10. records a consent-aware `Page View` engagement event after the response is sent.
 *
 * `HEAD` requests are strictly read-only: no visitor creation, no split-test assignment or
 * exposure, no session minting, no `Set-Cookie`, and no engagement event.
 * @module @memberjunction/server/pages
 */
import { SnapshotDigest } from '../artifactHosting/ArtifactSnapshotSigner.js';
import { ServeBoundMedia } from '../rest/BoundMediaStream.js';
import { CompiledPageCache, IsPublishedPair, MatchesPageETag, StaticPageCacheControl, VerifiedPageModels, type RenderedPage } from './pageArtifactDelivery.js';
import { randomBytes } from 'node:crypto';
import express, { type Request, type Response, type Router } from 'express';
import { LogError, type UserInfo } from '@memberjunction/core';
import type { MJPageDomainEntity, MJPageEntity, MJPageVersionEntity } from '@memberjunction/core-entities';
import { IsValidUUID, TrimTrailingSlashes, UUIDsEqual } from '@memberjunction/global';
import {
    BlockRegistry,
    BuildPageCspHeader,
    EscapeHtml,
    IsValidPageSlug,
    IsValidVariantKey,
    NormalizePageHostname,
    NormalizeCspOrigin,
    ParseAndSanitizePageSpec,
    RenderPageDocument,
    RenderPagePasswordGateDocument,
    type ArtifactRenderModel,
    type IPageConfiguration,
    type IPageSpec,
} from '@memberjunction/public-pages-core';
import { VerifyPassword } from '@memberjunction/encryption';
import {
    CreatePageUnlockCsrfToken,
    DEFAULT_PAGE_UNLOCK_COOKIE_TTL_SECONDS,
    PagePasswordRateLimiter,
    PageUnlockCookieName,
    SignPageUnlockCookie,
    VerifyPageUnlockCookie,
    VerifyPageUnlockCsrfToken,
    type PagePasswordRateLimitConfig,
} from './pagePasswordCrypto.js';
import { SplitTestEngine } from '@memberjunction/split-tests';
import { ResolveConfiguredPrincipal } from '../auth/principals.js';
import { CreateIsolatedProvider } from '../isolatedProvider.js';
import { LooksLikeBot } from '../realtimeWidget/widgetCore.js';
import { PublicEdgeGuard, type PublicEdgeGuardResult } from '../publicEdge/PublicEdgeGuard.js';
import { ParsePublicEndpointRecord, type ResolvedPublicEndpoint } from '../publicEdge/PublicEndpointResolver.js';
import { ReadRequestHeader } from '../publicEdge/PublicClientIdentityResolver.js';
import { EvaluatePageConsent, PAGES_CONSENT_COOKIE, type PageConsentDecision } from './pagesConsent.js';
import { PagesDataAccess, type PageEngagementEventInput, type PagesDataProvider } from './pagesData.js';
import {
    BuildPageCookie,
    BuildPageURL,
    ExtractPageAttribution,
    HasAttributionParams,
    HasPrivacySignal,
    MatchDomainRedirect,
    ReadQueryString,
    ReadRequestCookies,
    ResolveRequestHostname,
    SanitizeDomainResponseHeaders,
    SplitPageSegments,
} from './pagesRequest.js';
import {
    DefaultPagesBrandResolver,
    type IPagesBrandResolver,
    type IPagesSplitTestAssigner,
    type IPageViewEnricher,
    type PageBrandResolution,
} from './pagesSeams.js';
import { DEFAULT_VISITOR_COOKIE_MAX_AGE_SECONDS } from '../visitors/CoreVisitorService.js';
import { DefaultPagesVisitorResolver, PAGES_VISITOR_COOKIE, type IPagesVisitorResolver } from './pagesVisitor.js';

export { DEFAULT_VISITOR_COOKIE_MAX_AGE_SECONDS };

/** Mount path (relative to MJAPI's base path) for public MJ Pages. */
export const PAGES_MOUNT_PATH = '/pages';
/** Beacon sub-path (underscore prefix can never collide with a page slug). */
export const PAGES_BEACON_PATH = '/_beacon';
/** Unlock POST sub-path segment (underscore prefix can never collide with a page slug). */
export const PAGES_UNLOCK_SEGMENT = '_unlock';
/** Max unlock POST body size. */
const UNLOCK_BODY_LIMIT = '4kb'; // ResourceGuard: unlock POST contains only passcode + CSRF token
/** Strict cache-control header for all password-protected responses (locked and unlocked). */
const PASSWORD_PROTECTED_CACHE_CONTROL = 'private, no-store, no-cache, must-revalidate';
/** Strict robots header for all password-protected responses (locked and unlocked). */
const PASSWORD_PROTECTED_ROBOTS_HEADER = 'noindex, nofollow';
/** Session cookie (analytics consent only). */
export const PAGES_SESSION_COOKIE = 'mj_ps';
/** Split-test assignment cookie (`<SplitTestID>:<VariantKey>`, functional). */
export const PAGES_ASSIGNMENT_COOKIE = 'mj_stv';
/** Split-test assignment cookie lifetime. */
export const DEFAULT_ASSIGNMENT_COOKIE_MAX_AGE_SECONDS = 7_776_000; // 90 days: covers the longest typical split-test run
/** Max beacon payload accepted. */
const BEACON_BODY_LIMIT = '8kb'; // ResourceGuard: a beacon is a few hundred bytes of JSON
/** Bytes of entropy in a per-request CSP nonce. */
/**
 * Page re-reads allowed when the published pointer moves between the page read and the version
 * read (a concurrent publish). One publish moves the pointer once; two re-reads also cover
 * back-to-back publishes while bounding the work an unpublished page can cost a request.
 */
const PUBLISHED_POINTER_REREAD_LIMIT = 2; // see rationale above: one pointer move per publish, plus one back-to-back publish

const NONCE_BYTES = 16; // CSP3 §7.1: at least 128 bits of nonce entropy
/** Bytes of entropy in a session ID. */
const SESSION_ID_BYTES = 16; // 128-bit opaque session identifier
/** Default per-client budget for page HTML when no `MJ: Public Endpoints` policy exists. */
export const DEFAULT_PAGE_RATE_LIMIT = Object.freeze({ WindowMs: 60_000, MaxRequests: 120 }); // 2 req/s sustained per client: far above human browsing, throttles scrapers
/**
 * Beacon event types a browser may report (including hydrated form submissions, checkout starts,
 * checkout completions from embedded checkout islands, and custom widget events). `Page View` and
 * `Split Test Goal` remain server-recorded only, never accepted from an unauthenticated beacon.
 */
export const BEACON_EVENT_TYPES: readonly PageEngagementEventInput['EventType'][] = ['Page CTA', 'Form Start', 'Form View', 'Form Submit', 'Checkout Start', 'Checkout Complete', 'Widget Open', 'Video Play', 'Custom'];

/** Per-request isolated data context. */
export interface PagesRequestContext {
    Provider: PagesDataProvider;
    ContextUser: UserInfo;
}

/** Options for {@link CreatePagesEdgeRouter}. Every dependency is injectable for testing. */
export interface PagesEdgeRouterOptions {
    /** Builds the per-request provider + principal (default: `CreateIsolatedProvider` + `ResolveConfiguredPrincipal`). */
    CreateRequestContext?: () => Promise<PagesRequestContext | null>;
    /** `User.Name`/`User.Email` of the read principal (default env `MJ_PAGES_CONTEXT_USER`, else the server principal ladder). */
    ContextUserForLookup?: string;
    Guard?: PublicEdgeGuard;
    SplitTestAssigner?: IPagesSplitTestAssigner;
    BrandResolver?: IPagesBrandResolver;
    VisitorResolver?: IPagesVisitorResolver;
    PageViewEnrichers?: readonly IPageViewEnricher[];
    Registry?: BlockRegistry;
    /** TTL in ms for caching the DB-hydrated `MJ: Page Widget Types` registry on this router (0 disables caching). */
    WidgetTypesCacheTtlMs?: number;
    /** Honor `X-Forwarded-Host` (only behind a proxy that overwrites it). Default false. */
    TrustForwardedHost?: boolean;
    /** Absolute or site-relative beacon URL (default `/pages/_beacon`). */
    BeaconURL?: string;
    /** MJAPI base path prefix without trailing slash (e.g. `''` or `'/api'`). Injected from `ApiRootPath()` at mount time. */
    ApiBasePath?: string;
    /** Absolute public URL of the mounted `/pages` root (injected from `ApiRoute(PAGES_MOUNT_PATH, { absolute: true })`). */
    PublicPagesBaseURL?: string;
    /** Trusted MJ Explorer base URL used for Authenticated/Both `Open in MemberJunction` links. */
    ExplorerBaseUrl?: string;
    /** Island module origins allowed for every page (merged with each version's `AllowedIslandOrigins`). */
    AllowedIslandOrigins?: readonly string[];
    /** Nonce generator (default `crypto.randomBytes(16).toString('base64')`). */
    GenerateNonce?: () => string;
    /** Clock override for tests. */
    Now?: () => Date;
    /** HMAC secret for signing HttpOnly page unlock cookies and CSRF tokens (falls back to env/ephemeral key). */
    PasswordCookieSecret?: string | null;
    /** Lifetime of the signed unlock cookie in seconds (default 24 hours). */
    PasswordCookieTtlSeconds?: number;
    /** Per-IP + per-page brute-force rate limit for `POST <pagePath>/_unlock` (default 10 attempts / 15 min). */
    PasswordRateLimit?: Partial<PagePasswordRateLimitConfig>;
    /** Injectable brute-force rate limiter instance for tests. */
    PasswordRateLimiter?: PagePasswordRateLimiter;
}

/** A route target extracted from the URL. */
interface PageRouteTarget {
    ExplicitHost: string | null;
    Segments: string[];
}

/** Published page and version pair before spec parsing (safe for password-gate checks). */
interface PublishedPagePair {
    Domain: MJPageDomainEntity | null;
    Page: MJPageEntity;
    Version: MJPageVersionEntity;
}

/** Everything resolved before rendering. */
interface ResolvedPage extends PublishedPagePair {
    Spec: IPageSpec;
}

/** Split-test outcome used for rendering and logging. */
interface PageVariantAssignment {
    SplitTestID: string;
    VariantKey: string | null;
    VariantID: string | null;
}

class PageHttpError extends Error {
    constructor(public readonly StatusCode: number, message: string) {
        super(message);
    }
}

/** Server-side renderer for published MJ Pages. */
export class PagesEdgeRouter {
    private readonly compiled = new CompiledPageCache();
    private readonly guard: PublicEdgeGuard;
    private readonly assigner: IPagesSplitTestAssigner;
    private readonly brandResolver: IPagesBrandResolver;
    private readonly visitorResolver: IPagesVisitorResolver;
    private readonly enrichers: readonly IPageViewEnricher[];
    private readonly registry: BlockRegistry;
    private readonly widgetTypesCacheTtlMs: number;
    private readonly apiBasePath: string;
    private readonly publicPagesBaseURL: string | null;
    private readonly explorerBaseUrl: string | undefined;
    private readonly beaconURL: string;
    private readonly passwordCookieSecret: string | null | undefined;
    private readonly passwordCookieTtlSeconds: number;
    private readonly passwordRateLimiter: PagePasswordRateLimiter;
    private readonly pendingWrites = new Set<Promise<void>>();

    constructor(private readonly options: PagesEdgeRouterOptions = {}) {
        this.guard = options.Guard ?? new PublicEdgeGuard();
        this.assigner = options.SplitTestAssigner ?? SplitTestEngine.Instance;
        this.brandResolver = options.BrandResolver ?? new DefaultPagesBrandResolver();
        this.visitorResolver = options.VisitorResolver ?? new DefaultPagesVisitorResolver();
        this.enrichers = options.PageViewEnrichers ?? [];
        this.registry = options.Registry ?? BlockRegistry.Default;
        this.widgetTypesCacheTtlMs = options.WidgetTypesCacheTtlMs ?? PagesDataAccess.DEFAULT_WIDGET_TYPES_CACHE_TTL_MS;
        this.apiBasePath = TrimTrailingSlashes((options.ApiBasePath ?? process.env['MJAPI_BASE_PATH'] ?? '').trim());
        const envPublic = process.env['MJAPI_PUBLIC_URL']?.trim();
        this.publicPagesBaseURL = options.PublicPagesBaseURL
            ? TrimTrailingSlashes(options.PublicPagesBaseURL.trim())
            : envPublic
                ? `${TrimTrailingSlashes(envPublic)}${PAGES_MOUNT_PATH}`
                : null;
        this.explorerBaseUrl = options.ExplorerBaseUrl ?? process.env['MJ_MAGIC_LINK_EXPLORER_URL']?.trim();
        this.beaconURL = options.BeaconURL ?? `${this.apiBasePath}${PAGES_MOUNT_PATH}${PAGES_BEACON_PATH}`;
        this.passwordCookieSecret = options.PasswordCookieSecret;
        const envTtl = Number(process.env['MJ_PAGES_PASSWORD_COOKIE_TTL_SECONDS']);
        this.passwordCookieTtlSeconds =
            options.PasswordCookieTtlSeconds ??
            (Number.isFinite(envTtl) && envTtl > 0 ? Math.floor(envTtl) : DEFAULT_PAGE_UNLOCK_COOKIE_TTL_SECONDS);
        this.passwordRateLimiter = options.PasswordRateLimiter ?? new PagePasswordRateLimiter(options.PasswordRateLimit);
    }

    /** Express router: beacon, unlock endpoints, explicit-domain routes, verified-domain root, and slug paths. */
    public CreateRouter(): Router {
        const router = express.Router();
        const unlockParsers = [
            express.urlencoded({ extended: false, limit: UNLOCK_BODY_LIMIT }),
            express.json({ limit: UNLOCK_BODY_LIMIT }),
        ];
        router.get('/_media/:pageVersionID/:blockID', (req, res) => this.HandleMedia(req, res));
        router.post(PAGES_BEACON_PATH, express.text({ type: ['text/plain', 'application/json'], limit: BEACON_BODY_LIMIT }), (req, res) => this.track(this.HandleBeacon(req, res)));
        router.post(`/domain/:hostname/${PAGES_UNLOCK_SEGMENT}`, ...unlockParsers, (req, res) =>
            this.HandleUnlock(req, res, { ExplicitHost: readHostParam(req), Segments: [] }),
        );
        router.post('/domain/:hostname/*path', ...unlockParsers, (req, res) =>
            this.handleWildcardPost(req, res, readHostParam(req), readWildcard(req)),
        );
        router.post(`/${PAGES_UNLOCK_SEGMENT}`, ...unlockParsers, (req, res) =>
            this.HandleUnlock(req, res, { ExplicitHost: null, Segments: [] }),
        );
        router.post('/*path', ...unlockParsers, (req, res) =>
            this.handleWildcardPost(req, res, null, readWildcard(req)),
        );
        router.get('/domain/:hostname', (req, res) => this.HandlePage(req, res, { ExplicitHost: readHostParam(req), Segments: [] }));
        router.get('/domain/:hostname/*path', (req, res) => this.HandlePage(req, res, { ExplicitHost: readHostParam(req), Segments: readWildcard(req) }));
        router.get('/', (req, res) => this.HandlePage(req, res, { ExplicitHost: null, Segments: [] }));
        router.get('/*path', (req, res) => this.HandlePage(req, res, { ExplicitHost: null, Segments: readWildcard(req) }));
        return router;
    }

    private handleWildcardPost(req: Request, res: Response, explicitHost: string | null, segments: string[]): void {
        if (segments.length === 0 || segments[segments.length - 1] !== PAGES_UNLOCK_SEGMENT) {
            this.sendError(res, new PageHttpError(404, 'Page not found.'));
            return;
        }
        void this.HandleUnlock(req, res, { ExplicitHost: explicitHost, Segments: segments.slice(0, -1) });
    }

    /** Invalidates the cached `MJ: Page Widget Types` block registry on this router and data layer. */
    public InvalidateWidgetTypesCache(): void {
        PagesDataAccess.InvalidateWidgetTypesCache();
    }

    /** Resolves when every queued engagement write has settled (tests, graceful shutdown). */
    public async WhenIdle(): Promise<void> {
        while (this.pendingWrites.size > 0) {
            await Promise.allSettled(Array.from(this.pendingWrites));
        }
    }

    /** Renders one page request. Never throws; always answers. */
    public async HandlePage(req: Request, res: Response, target: PageRouteTarget): Promise<void> {
        try {
            const context = await this.createRequestContext();
            if (!context) {
                throw new PageHttpError(503, 'Pages are temporarily unavailable.');
            }
            await this.renderPage(req, res, target, context);
        } catch (error) {
            this.sendError(res, error);
        }
    }

    public async HandleMedia(req: Request, res: Response): Promise<void> {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        try {
            const { pageVersionID, blockID } = req.params;
            const occurrence = req.query.asset ?? 'root';
            if (typeof pageVersionID !== 'string' || !IsValidUUID(pageVersionID) || typeof blockID !== 'string' ||
                typeof occurrence !== 'string' || !/^(?:root|asset-\d+)$/.test(occurrence)) throw new Error('Invalid media request.');
            const context = await this.createRequestContext();
            if (!context) throw new Error('Missing context.');
            const data = new PagesDataAccess(context.Provider, context.ContextUser);
            const version = await data.LoadVersion(pageVersionID);
            const page = version && await data.LoadPage(version.PageID);
            if (!version || !page || !IsPublishedPair(page, version)) throw new Error('Unavailable.');
            if (page.IsPasswordProtected) {
                const pwdState = await data.LoadPagePasswordState(page.ID);
                const cookies = ReadRequestCookies(req);
                const unlocked = Boolean(
                    pwdState?.PasswordHash &&
                        pwdState.PasswordUpdatedAt &&
                        VerifyPageUnlockCookie({
                            Token: cookies[PageUnlockCookieName(page.ID)],
                            ExpectedPageID: page.ID,
                            ExpectedPasswordUpdatedAt: pwdState.PasswordUpdatedAt,
                            Now: this.now(),
                            Secret: this.passwordCookieSecret,
                        }),
                );
                if (!unlocked) throw new Error('Unavailable.');
            }
            const endpointRow = await data.FindPublicEndpoint(page.ID, page.PageDomainID);
            const endpoint = endpointRow ? ParsePublicEndpointRecord(endpointRow) : BuildDefaultPageEndpoint(page);
            const guard = await this.guard.EvaluateRequest(req, { Endpoint: endpoint, SkipWriteBotChecks: true, AllowedMethods: ['GET', 'HEAD'], Provider: context.Provider });
            if (!guard.Allowed || guard.PreflightHandled) { this.sendGuardDecision(res, guard); return; }
            for (const [key, value] of Object.entries(guard.Headers)) res.setHeader(key, value);
            res.setHeader('Cache-Control', 'no-store');
            const registry = await this.resolveRegistry(data);
            const read = async (current: MJPageVersionEntity, owner: MJPageEntity) => {
                if (!IsPublishedPair(owner, current) || !UUIDsEqual(current.ID, pageVersionID)) return undefined;
                const resolved = this.toResolvedPage(null, owner, current, registry);
                return (await VerifiedPageModels(data, resolved, this.now())).Evidence.get(blockID);
            };
            const payload = await read(version, page);
            if (!payload || payload.Approval.Audience === 'Authenticated') throw new Error('Unavailable.');
            if (Object.hasOwn(payload.SvgAssets, occurrence)) {
                const svg = payload.SvgAssets[occurrence];
                res.setHeader('Content-Type', 'image/svg+xml');
                res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
                // fls-guard: only the signed isolated static SVG for this occurrence
                res.status(200).end(req.method === 'HEAD' ? undefined : svg);
                return;
            }
            const asset = payload.Media.find(item => item.OccurrenceKey === occurrence);
            if (!asset) throw new Error('Unavailable.');
            await ServeBoundMedia(req, res, context.Provider, asset, async () => {
                const [current, owner] = await Promise.all([data.LoadVersion(pageVersionID), data.LoadPage(page.ID)]);
                const fresh = current && owner && await read(current, owner);
                return !!fresh && fresh.Media.some(item => item.OccurrenceKey === occurrence && SnapshotDigest(item) === SnapshotDigest(asset));
            });
        } catch {
            if (res.headersSent) res.destroy();
            else res.status(404).end();
        }
    }

    private async renderPage(req: Request, res: Response, target: PageRouteTarget, context: PagesRequestContext): Promise<void> {
        const data = new PagesDataAccess(context.Provider, context.ContextUser);
        const hostname = target.ExplicitHost ?? ResolveRequestHostname(req, this.options.TrustForwardedHost === true);
        const domain = await this.resolveDomain(data, hostname, target.ExplicitHost !== null);
        if (domain && this.applyDomainRedirect(res, domain, target.Segments)) {
            return;
        }
        const pair = await this.resolvePublishedPagePair(data, domain, target.Segments);
        const endpoint = await this.resolveEndpoint(data, pair);
        const guard = await this.guard.EvaluateRequest(req, { Endpoint: endpoint, SkipWriteBotChecks: true, AllowedMethods: ['GET', 'HEAD'], Provider: context.Provider });
        if (!guard.Allowed || guard.PreflightHandled) {
            this.sendGuardDecision(res, guard);
            return;
        }
        let passwordProtected = false;
        if (pair.Page.IsPasswordProtected) {
            passwordProtected = true;
            const pwdState = await data.LoadPagePasswordState(pair.Page.ID);
            const cookies = ReadRequestCookies(req);
            const unlocked = Boolean(
                pwdState?.IsPasswordProtected &&
                    pwdState.PasswordHash &&
                    pwdState.PasswordUpdatedAt &&
                    VerifyPageUnlockCookie({
                        Token: cookies[PageUnlockCookieName(pair.Page.ID)],
                        ExpectedPageID: pair.Page.ID,
                        ExpectedPasswordUpdatedAt: pwdState.PasswordUpdatedAt,
                        Now: this.now(),
                        Secret: this.passwordCookieSecret,
                    }),
            );
            if (!unlocked) {
                await this.sendPasswordGate(req, res, {
                    Context: context,
                    Pair: pair,
                    Endpoint: endpoint,
                    Guard: guard,
                    Target: target,
                    PasswordHint: pwdState?.PasswordHint ?? null,
                    ErrorMessage: null,
                    StatusCode: 200,
                    IsUnlockPost: false,
                });
                return;
            }
        }
        const registry = await this.resolveRegistry(data);
        const resolved = this.toResolvedPage(pair.Domain, pair.Page, pair.Version, registry);
        await this.renderAllowed(req, res, {
            Data: data,
            Context: context,
            Resolved: resolved,
            Endpoint: endpoint,
            Guard: guard,
            Hostname: hostname,
            Registry: registry,
            Path: target.Segments.join('/'),
            PasswordProtected: passwordProtected,
        });
    }

    /** Handles `POST <pagePath>/_unlock`: CSRF check, brute-force rate limit, scrypt verification, and signed HttpOnly cookie issuance. */
    public async HandleUnlock(req: Request, res: Response, target: PageRouteTarget): Promise<void> {
        try {
            const context = await this.createRequestContext();
            if (!context) {
                throw new PageHttpError(503, 'Pages are temporarily unavailable.');
            }
            const data = new PagesDataAccess(context.Provider, context.ContextUser);
            const hostname = target.ExplicitHost ?? ResolveRequestHostname(req, this.options.TrustForwardedHost === true);
            const domain = await this.resolveDomain(data, hostname, target.ExplicitHost !== null);
            const pair = await this.resolvePublishedPagePair(data, domain, target.Segments);
            const endpoint = await this.resolveEndpoint(data, pair);
            // Browsers send an Origin header on same-origin HTML form POSTs; permit same-host Origin
            // through PublicEdgeGuard (which defaults AllowAnyOrigin=false) while keeping our strict
            // CSRF + Origin/Host validation below.
            const rawOrigin = ReadRequestHeader(req, 'origin');
            const expectedHost = this.readRequestHostHeader(req);
            const sameHostOrigin = Boolean(rawOrigin && expectedHost && matchesRequestHost(rawOrigin, expectedHost));
            const guard = await this.guard.EvaluateRequest(req, {
                Endpoint: endpoint,
                SkipWriteBotChecks: true,
                AllowedMethods: ['POST'],
                Provider: context.Provider,
                AllowSameOrigin: sameHostOrigin,
                ServerOrigin: sameHostOrigin && rawOrigin ? rawOrigin : undefined,
            });
            if (!guard.Allowed || guard.PreflightHandled) {
                this.sendGuardDecision(res, guard);
                return;
            }
            const redirectTarget = this.buildRelativeUnlockRedirect(target);
            const pwdState = await data.LoadPagePasswordState(pair.Page.ID);
            if (!pair.Page.IsPasswordProtected || !pwdState?.IsPasswordProtected) {
                this.writePasswordProtectionHeaders(res);
                res.redirect(303, redirectTarget);
                return;
            }
            if (!this.validateUnlockCsrf(req, pair.Page.ID)) {
                await this.sendPasswordGate(req, res, {
                    Context: context,
                    Pair: pair,
                    Endpoint: endpoint,
                    Guard: guard,
                    Target: target,
                    PasswordHint: pwdState.PasswordHint,
                    ErrorMessage: 'Your unlock session expired. Please submit the passcode again.',
                    StatusCode: 403,
                    IsUnlockPost: true,
                });
                return;
            }
            const clientIP = guard.ClientIdentity?.ClientIp ?? req.ip ?? '0.0.0.0';
            const now = this.now();
            // Atomically consume one rate-limit slot BEFORE async scrypt verification so parallel
            // bursts cannot bypass the per-window cap; valid unlocks refund only this single slot.
            const rateCheck = this.passwordRateLimiter.TryConsume(clientIP, pair.Page.ID, now.getTime());
            if (!rateCheck.Allowed) {
                res.setHeader('Retry-After', String(rateCheck.RetryAfterSeconds));
                await this.sendPasswordGate(req, res, {
                    Context: context,
                    Pair: pair,
                    Endpoint: endpoint,
                    Guard: guard,
                    Target: target,
                    PasswordHint: pwdState.PasswordHint,
                    ErrorMessage: 'Too many failed attempts. Please try again later.',
                    StatusCode: 429,
                    IsUnlockPost: true,
                });
                return;
            }
            const candidate = readUnlockBodyField(req.body, 'passcode');
            const valid = Boolean(
                candidate &&
                    pwdState.PasswordHash &&
                    pwdState.PasswordUpdatedAt &&
                    (await VerifyPassword(candidate, pwdState.PasswordHash)),
            );
            if (!valid) {
                if (rateCheck.Remaining === 0 && rateCheck.RetryAfterSeconds > 0) {
                    res.setHeader('Retry-After', String(rateCheck.RetryAfterSeconds));
                }
                await this.sendPasswordGate(req, res, {
                    Context: context,
                    Pair: pair,
                    Endpoint: endpoint,
                    Guard: guard,
                    Target: target,
                    PasswordHint: pwdState.PasswordHint,
                    ErrorMessage: 'Invalid passcode. Please try again.',
                    StatusCode: 401,
                    IsUnlockPost: true,
                });
                return;
            }
            this.passwordRateLimiter.Refund(clientIP, pair.Page.ID, now.getTime());
            const signedCookie = SignPageUnlockCookie({
                PageID: pair.Page.ID,
                PasswordUpdatedAt: pwdState.PasswordUpdatedAt!,
                TtlSeconds: this.passwordCookieTtlSeconds,
                Now: now,
                Secret: this.passwordCookieSecret,
            });
            const secureReq = isSecureRequest(req);
            const allowCrossSiteFrameCookie = secureReq && endpoint.AllowedFrameDomains.length > 0;
            const cookieHeader = BuildPageCookie(PageUnlockCookieName(pair.Page.ID), signedCookie, {
                Secure: secureReq,
                MaxAgeSeconds: this.passwordCookieTtlSeconds,
                // Path=/ ensures the page-unique cookie (mj_page_unlock_<12hex>) also reaches
                // /pages/_media/* and custom-domain reverse-proxied paths.
                Path: '/',
                SameSite: allowCrossSiteFrameCookie ? 'None' : 'Lax',
                Partitioned: allowCrossSiteFrameCookie,
            });
            for (const [name, value] of Object.entries(guard.Headers)) {
                res.setHeader(name, value);
            }
            this.writePasswordProtectionHeaders(res);
            res.setHeader('Set-Cookie', cookieHeader);
            res.redirect(303, redirectTarget);
            this.track(this.recordPageUnlocked(req, data, pair, guard, hostname));
        } catch (error) {
            this.sendError(res, error);
        }
    }

    private async sendPasswordGate(req: Request, res: Response, input: PasswordGateRenderInput): Promise<void> {
        const brand = await this.resolveBrand(input.Context, input.Pair);
        const csrfToken = CreatePageUnlockCsrfToken({
            PageID: input.Pair.Page.ID,
            Now: this.now(),
            Secret: this.passwordCookieSecret,
        });
        const gate = RenderPagePasswordGateDocument({
            Title: input.Pair.Page.Name,
            ActionUrl: this.buildRelativeUnlockActionPath(req, input.Target, input.IsUnlockPost),
            CsrfToken: csrfToken,
            Brand: { Style: brand?.Style ?? null, WebTokens: brand?.WebTokens ?? null },
            BrandName: brand?.BrandName ?? null,
            FaviconUrl: input.Pair.Domain?.ConfigurationObject?.FaviconURL ?? null,
            PasswordHint: input.PasswordHint,
            ErrorMessage: input.ErrorMessage,
            Nonce: this.options.GenerateNonce?.(),
            FrameAncestors: input.Endpoint.AllowedFrameDomains,
            PageID: input.Pair.Page.ID,
        });
        for (const [name, value] of Object.entries(input.Guard.Headers)) {
            res.setHeader(name, value);
        }
        res.setHeader('Content-Security-Policy', gate.ContentSecurityPolicy);
        if (/frame-ancestors 'none'/.test(gate.ContentSecurityPolicy)) {
            res.setHeader('X-Frame-Options', 'DENY');
        } else {
            res.removeHeader('X-Frame-Options');
        }
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
        this.writePasswordProtectionHeaders(res);
        // fls-guard: password gate HTML contains only non-secret title, hint, and BrandKit CSS tokens
        res.status(input.StatusCode).type('html').end(req.method === 'HEAD' ? undefined : gate.Html);
    }

    private writePasswordProtectionHeaders(res: Response): void {
        res.setHeader('Cache-Control', PASSWORD_PROTECTED_CACHE_CONTROL);
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Vary', 'Cookie');
        res.setHeader('X-Robots-Tag', PASSWORD_PROTECTED_ROBOTS_HEADER);
    }

    private validateUnlockCsrf(req: Request, pageID: string): boolean {
        const fetchSite = ReadRequestHeader(req, 'sec-fetch-site')?.toLowerCase();
        if (fetchSite === 'cross-site') {
            return false;
        }
        const expectedHost = this.readRequestHostHeader(req);
        const origin = ReadRequestHeader(req, 'origin');
        if (origin) {
            if (!expectedHost || !matchesRequestHost(origin, expectedHost)) {
                return false;
            }
        } else {
            const referer = ReadRequestHeader(req, 'referer');
            if (referer && (!expectedHost || !matchesRequestHost(referer, expectedHost))) {
                return false;
            }
        }
        const csrfToken = readUnlockBodyField(req.body, '_csrf');
        return VerifyPageUnlockCsrfToken({
            Token: csrfToken,
            ExpectedPageID: pageID,
            Now: this.now(),
            Secret: this.passwordCookieSecret,
        });
    }

    private readRequestHostHeader(req: Request): string | null {
        const raw =
            (this.options.TrustForwardedHost === true ? ReadRequestHeader(req, 'x-forwarded-host') : undefined) ??
            ReadRequestHeader(req, 'host') ??
            req.hostname;
        const trimmed = raw?.trim().toLowerCase() ?? '';
        return trimmed.length > 0 ? trimmed : null;
    }

    /**
     * Builds a relative form action URL so unlock POSTs work identically whether MJAPI is accessed
     * directly (`/pages/<slug>`) or behind a custom-domain reverse proxy rewriting `/*` → `/pages/*`.
     */
    private buildRelativeUnlockActionPath(req: Request, target: PageRouteTarget, isUnlockPost: boolean): string {
        if (isUnlockPost) {
            return `./${PAGES_UNLOCK_SEGMENT}`;
        }
        const rawUrlPath = (req.originalUrl ?? req.url ?? req.path ?? '').split('?')[0];
        if (rawUrlPath.endsWith('/')) {
            return `./${PAGES_UNLOCK_SEGMENT}`;
        }
        if (target.Segments.length > 0) {
            const lastSegment = encodeURIComponent(target.Segments[target.Segments.length - 1]);
            return `./${lastSegment}/${PAGES_UNLOCK_SEGMENT}`;
        }
        if (target.ExplicitHost !== null) {
            return `./${encodeURIComponent(target.ExplicitHost)}/${PAGES_UNLOCK_SEGMENT}`;
        }
        const trailing = rawUrlPath.split('/').filter((s) => s.length > 0).pop();
        return trailing ? `./${encodeURIComponent(trailing)}/${PAGES_UNLOCK_SEGMENT}` : `./${PAGES_UNLOCK_SEGMENT}`;
    }

    /**
     * Builds a relative `303 See Other` redirect target from `<pagePath>/_unlock` back to `<pagePath>`
     * so custom-domain reverse proxies never receive an internal `/pages/` prefix in `Location`.
     */
    private buildRelativeUnlockRedirect(target: PageRouteTarget): string {
        if (target.Segments.length > 0) {
            const lastSegment = encodeURIComponent(target.Segments[target.Segments.length - 1]);
            return `../${lastSegment}`;
        }
        return './';
    }

    private async recordPageUnlocked(
        req: Request,
        data: PagesDataAccess,
        pair: PublishedPagePair,
        guard: PublicEdgeGuardResult,
        hostname: string | null,
    ): Promise<void> {
        const cookies = ReadRequestCookies(req);
        const consent = EvaluatePageConsent({
            Configuration: ToPageConfiguration(pair.Page.ConfigurationObject),
            Cookies: cookies,
            PrivacySignal: HasPrivacySignal(req),
            CountryCode: guard.ClientIdentity?.CountryCode ?? null,
        });
        if (!consent.AnalyticsAllowed || LooksLikeBot(ReadRequestHeader(req, 'user-agent'))) {
            return;
        }
        await data.SaveEngagementEvent({
            ...emptyAttribution(),
            EventType: 'Custom',
            Channel: 'Web',
            VisitorID: null,
            SourceEntityID: data.EntityID('MJ: Pages'),
            SourceRecordID: pair.Page.ID,
            SplitTestID: pair.Page.SplitTestID,
            SplitTestVariantID: null,
            PageURL: BuildPageURL(req.protocol, hostname, `${this.apiBasePath}${PAGES_MOUNT_PATH}/${encodeURIComponent(pair.Page.Slug)}`),
            SessionID: cookies[PAGES_SESSION_COOKIE] ?? null,
            IsMachineEvent: false,
            Properties: serializeEventProperties({ Action: 'page_unlocked', Host: hostname }),
            OccurredAt: this.now(),
        });
    }

    private async renderAllowed(req: Request, res: Response, state: RenderState): Promise<void> {
        const { Resolved: resolved } = state;
        const cookies = ReadRequestCookies(req);
        const consent = EvaluatePageConsent({
            Configuration: ToPageConfiguration(resolved.Page.ConfigurationObject),
            Cookies: cookies,
            PrivacySignal: HasPrivacySignal(req),
            CountryCode: state.Guard.ClientIdentity?.CountryCode ?? null,
        });
        const isMachine = LooksLikeBot(ReadRequestHeader(req, 'user-agent'));
        const mutates = req.method === 'GET';
        const setCookies: string[] = [];
        const visitorID = mutates ? await this.resolveVisitor(req, state.Context, resolved, consent, isMachine, cookies, setCookies) : null;
        const assigned = await this.assignVariant(req, state.Context, state.Data, resolved.Page, { VisitorID: visitorID, IsMachine: isMachine, Mutates: mutates }, consent, cookies, setCookies);
        const assignment = await this.resolveAssignedVariantID(state.Data, assigned);
        const sessionID = mutates ? this.resolveSession(req, consent, isMachine, cookies, setCookies) : null;
        const [brand, delivery] = await Promise.all([
            this.resolveBrand(state.Context, resolved), VerifiedPageModels(state.Data, resolved, this.now())
        ]);
        const personalized =
            state.PasswordProtected ||
            IsPersonalizedPageResponse({
                Page: resolved.Page,
                Cookies: cookies,
                SetCookies: setCookies,
                SessionID: sessionID,
                VisitorID: visitorID,
                HasAttribution: HasAttributionParams(ExtractPageAttribution(req)),
            });
        const staticCandidate = !state.PasswordProtected && delivery.HasEmbeds && delivery.Complete && !personalized &&
            resolved.Page.ConfigurationObject?.EnableBeacon !== true && !ReadRequestHeader(req, 'authorization');
        const inputs: RenderInputs = { Consent: consent, IsMachine: isMachine, Assignment: assignment, SessionID: sessionID, Brand: brand,
            ArtifactModels: delivery.Models, Static: staticCandidate };
        const render = () => this.renderDocument(state, inputs);
        const canonical = this.canonicalURL(state);
        const html = staticCandidate ? this.compiled.Render(resolved.Version.ID + ':' + (assignment?.VariantKey ?? ''), {
            Spec: resolved.Spec, Models: delivery.Models, Canonical: canonical, Brand: brand, Frames: state.Endpoint.AllowedFrameDomains,
            Title: resolved.Version.Title ?? resolved.Page.Name, Description: resolved.Version.MetaDescription, Robots: resolved.Page.RobotsPolicy,
            Icon: resolved.Domain?.ConfigurationObject?.FaviconURL, Origins: resolved.Version.ConfigurationObject?.AllowedIslandOrigins,
            Explorer: this.explorerBaseUrl, BasePath: this.apiBasePath
        }, this.now().getTime(), render) : render();
        this.writeResponseHeaders(res, state, html.Csp, personalized, setCookies);
        if (state.PasswordProtected) {
            res.setHeader('Cache-Control', PASSWORD_PROTECTED_CACHE_CONTROL);
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Vary', 'Cookie, Origin');
            res.setHeader('X-Robots-Tag', PASSWORD_PROTECTED_ROBOTS_HEADER);
        }
        if (delivery.HasEmbeds) {
            res.setHeader(
                'Cache-Control',
                state.PasswordProtected
                    ? PASSWORD_PROTECTED_CACHE_CONTROL
                    : html.ETag
                        ? StaticPageCacheControl(resolved.Version.ConfigurationObject?.CacheTTLSeconds)
                        : 'private, no-store',
            );
            res.setHeader('Vary', html.ETag ? 'Authorization, Cookie, Origin, Accept-Encoding' : 'Authorization, Cookie, Origin');
            if (html.ETag && !state.PasswordProtected) {
                res.setHeader('ETag', html.ETag);
                if (MatchesPageETag(req.headers['if-none-match'], html.ETag)) { res.status(304).end(); return; }
            }
            // Avoid Express generating its own validator or overriding the authorization decision.
            res.status(200).type('html');
            res.setHeader('Content-Length', String(Buffer.byteLength(html.Html)));
            // fls-guard: sanitized page HTML contains only verified public projection DTOs
            res.end(req.method === 'HEAD' ? undefined : html.Html);
        } else {
            // fls-guard: public page content sanitized by RenderPageDocument
            res.status(200).type('html').send(html.Html);
        }
        if (mutates) {
            this.track(this.recordPageView(req, state, { Consent: consent, IsMachine: isMachine, Assignment: assignment, SessionID: sessionID, VisitorID: visitorID }));
        }
    }

    /**
     * Fills in the `MJ: Split Test Variants` ID for an assignment that only carries a key (sticky
     * cookie fallback), so `Page View` and beacon events attribute every arm — control included.
     */
    private async resolveAssignedVariantID(data: PagesDataAccess, assignment: PageVariantAssignment | null): Promise<PageVariantAssignment | null> {
        if (!assignment || assignment.VariantID || !assignment.VariantKey) {
            return assignment;
        }
        try {
            return { ...assignment, VariantID: await data.FindVariantID(assignment.SplitTestID, assignment.VariantKey) };
        } catch (error) {
            LogError(`[Pages] Variant lookup failed for split test ${assignment.SplitTestID}: ${error instanceof Error ? error.message : String(error)}`);
            return assignment;
        }
    }

    private async createRequestContext(): Promise<PagesRequestContext | null> {
        if (this.options.CreateRequestContext) {
            return this.options.CreateRequestContext();
        }
        const contextUser = ResolveConfiguredPrincipal(this.options.ContextUserForLookup ?? process.env['MJ_PAGES_CONTEXT_USER'], 'Pages');
        if (!contextUser) {
            return null;
        }
        return { Provider: await CreateIsolatedProvider(), ContextUser: contextUser };
    }

    private async resolveDomain(data: PagesDataAccess, hostname: string | null, explicit: boolean): Promise<MJPageDomainEntity | null> {
        const domain = hostname ? await data.FindServingDomain(hostname) : null;
        if (!domain && explicit) {
            throw new PageHttpError(404, 'Page not found.');
        }
        return domain;
    }

    private applyDomainRedirect(res: Response, domain: MJPageDomainEntity, segments: string[]): boolean {
        const redirect = MatchDomainRedirect(domain.ConfigurationObject?.Redirects, `/${segments.join('/')}`);
        if (!redirect) {
            return false;
        }
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', redirect.StatusCode === 301 ? 'public, max-age=3600' : 'no-store');
        res.redirect(redirect.StatusCode, redirect.Location);
        return true;
    }

    /** Resolves the page (domain default page for `/`, nested microsite slugs otherwise) and its published version. */
    private async resolveRegistry(data: PagesDataAccess): Promise<BlockRegistry> {
        return data.BuildHydratedBlockRegistry(this.registry, {
            CacheTtlMs: this.widgetTypesCacheTtlMs,
            Now: this.now(),
            IncludeDeprecated: true,
        });
    }

    private async resolvePublishedPagePair(data: PagesDataAccess, domain: MJPageDomainEntity | null, segments: string[]): Promise<PublishedPagePair> {
        let page = segments.length === 0 ? await this.resolveRootPage(data, domain) : await this.resolveSlugPath(data, domain, segments);
        for (let rereads = 0; ; rereads++) {
            if (!page || page.Status !== 'Published' || !page.CurrentPublishedVersionID) {
                throw new PageHttpError(404, 'Page not found.');
            }
            const version = await data.LoadVersion(page.CurrentPublishedVersionID);
            if (version && IsPublishedPair(page, version)) {
                return { Domain: domain, Page: page, Version: version };
            }
            // The page and its version are separate reads: a publish that commits between them
            // supersedes the version we were pointed at. Re-read the page and follow its new pointer.
            const reloaded = rereads < PUBLISHED_POINTER_REREAD_LIMIT ? await data.LoadPage(page.ID) : null;
            if (!reloaded || !IsSamePageRoute(page, reloaded) || UUIDsEqual(reloaded.CurrentPublishedVersionID, page.CurrentPublishedVersionID)) {
                throw new PageHttpError(404, 'Page not found.');
            }
            page = reloaded;
        }
    }

    private toResolvedPage(domain: MJPageDomainEntity | null, page: MJPageEntity, version: MJPageVersionEntity, registry: BlockRegistry): ResolvedPage {
        const parsed = ParseAndSanitizePageSpec(version.SpecJSON, { Registry: registry });
        if (!parsed.Spec) {
            LogError(`[Pages] Published version ${version.ID} has an unusable SpecJSON: ${parsed.Validation.Errors.map((e) => e.Code).join(', ')}`);
            throw new PageHttpError(500, 'This page is temporarily unavailable.');
        }
        return { Domain: domain, Page: page, Version: version, Spec: parsed.Spec };
    }

    private async resolveRootPage(data: PagesDataAccess, domain: MJPageDomainEntity | null): Promise<MJPageEntity | null> {
        return domain?.DefaultPageID ? data.LoadPage(domain.DefaultPageID) : null;
    }

    private async resolveSlugPath(data: PagesDataAccess, domain: MJPageDomainEntity | null, segments: string[]): Promise<MJPageEntity | null> {
        if (!segments.every((segment) => IsValidPageSlug(segment))) {
            return null;
        }
        let current = await data.FindPageBySlug(segments[0], domain?.ID ?? null);
        for (const segment of segments.slice(1)) {
            if (!current) {
                return null;
            }
            const child = await data.FindPageBySlug(segment, domain?.ID ?? null);
            current = child && UUIDsEqual(child.ParentPageID, current.ID) ? child : null;
        }
        return current;
    }

    private async resolveEndpoint(data: PagesDataAccess, resolved: PublishedPagePair): Promise<ResolvedPublicEndpoint> {
        const row = await data.FindPublicEndpoint(resolved.Page.ID, resolved.Domain?.ID ?? null);
        return row ? ParsePublicEndpointRecord(row) : BuildDefaultPageEndpoint(resolved.Page);
    }

    private async resolveVisitor(
        req: Request,
        context: PagesRequestContext,
        resolved: ResolvedPage,
        consent: PageConsentDecision,
        isMachine: boolean,
        cookies: Record<string, string>,
        setCookies: string[],
    ): Promise<string | null> {
        const needed = !isMachine && (resolved.Page.SplitTestID !== null || consent.AnalyticsAllowed);
        if (!needed) {
            return null;
        }
        const resolution = await this.visitorResolver.ResolveVisitor({
            Provider: context.Provider,
            ContextUser: context.ContextUser,
            ExistingVisitorKey: cookies[PAGES_VISITOR_COOKIE] ?? null,
            MayMintKey: consent.FunctionalCookiesAllowed,
            AnalyticsAllowed: consent.AnalyticsAllowed,
        });
        if (resolution.VisitorKeyToSet) {
            setCookies.push(BuildPageCookie(PAGES_VISITOR_COOKIE, resolution.VisitorKeyToSet, { Secure: req.secure, MaxAgeSeconds: DEFAULT_VISITOR_COOKIE_MAX_AGE_SECONDS }));
        }
        return resolution.VisitorID;
    }

    /**
     * Assigns the split-test variant before rendering. Bots always see control and are never
     * assigned (no exposure pollution). `HEAD` requests never assign or record exposure (they reuse
     * a previously issued assignment cookie, else control). When the engine fails, a previously
     * issued assignment cookie keeps the visitor on their arm; otherwise control is served.
     */
    private async assignVariant(
        req: Request,
        context: PagesRequestContext,
        data: PagesDataAccess,
        page: MJPageEntity,
        subject: { VisitorID: string | null; IsMachine: boolean; Mutates: boolean },
        consent: PageConsentDecision,
        cookies: Record<string, string>,
        setCookies: string[],
    ): Promise<PageVariantAssignment | null> {
        if (!page.SplitTestID) {
            return null;
        }
        const control: PageVariantAssignment = { SplitTestID: page.SplitTestID, VariantKey: null, VariantID: null };
        if (subject.IsMachine) {
            return control;
        }
        const fromCookie = readAssignmentCookie(cookies[PAGES_ASSIGNMENT_COOKIE], page.SplitTestID);
        const visitorID = subject.VisitorID;
        if (!visitorID || !subject.Mutates) {
            return fromCookie ?? control;
        }
        try {
            const now = this.now();
            const execOptions = { ContextUser: context.ContextUser, Provider: context.Provider, Now: now };
            const result = await this.assigner.Assign(
                {
                    SplitTestID: page.SplitTestID,
                    Subject: { SubjectKind: 'Visitor', VisitorID: visitorID },
                    CarryoverToken: ReadQueryString(req.query, 'mj_stg'),
                    RecordExposureImmediately: false,
                    ExposureChannel: 'Web',
                    IsMachineEvent: false,
                },
                execOptions,
            );
            if (subject.Mutates && result.AssignmentID && result.SplitTestStatus === 'Running' && !result.IsHoldout) {
                // Increment assignment exposure without calling BaseEntity.Save() on MJ: Engagement Events (AllowCreateAPI=false),
                // then persist the validated Split Test Expose event ONLY when exposure actually recorded.
                let exposureRecorded = true;
                if (typeof this.assigner.RecordExposure === 'function') {
                    try {
                        const exposure = await this.assigner.RecordExposure(
                            { AssignmentID: result.AssignmentID, Channel: 'Web', IsMachineEvent: false, EmitEngagementEvent: false },
                            execOptions,
                        );
                        exposureRecorded = exposure.Recorded === true;
                    } catch (expError) {
                        exposureRecorded = false;
                        LogError(`[Pages] Split test exposure update failed for page ${page.ID}: ${expError instanceof Error ? expError.message : String(expError)}`);
                    }
                }
                if (exposureRecorded) {
                    await data.SaveEngagementEvent({
                        EventType: 'Split Test Expose',
                        Channel: 'Web',
                        VisitorID: consent.AnalyticsAllowed ? visitorID : null,
                        SourceEntityID: data.EntityID('MJ: Pages'),
                        SourceRecordID: page.ID,
                        SplitTestID: page.SplitTestID,
                        SplitTestVariantID: result.VariantID,
                        CampaignCode: null,
                        UTMSource: null,
                        UTMMedium: null,
                        UTMCampaign: null,
                        UTMTerm: null,
                        UTMContent: null,
                        ClickID: null,
                        ReferrerHost: null,
                        PageURL: null,
                        SessionID: null,
                        IsMachineEvent: false,
                        Properties: null,
                        OccurredAt: now,
                    });
                }
            }
            if (consent.FunctionalCookiesAllowed) {
                setCookies.push(BuildPageCookie(PAGES_ASSIGNMENT_COOKIE, `${page.SplitTestID}:${result.VariantKey}`, { Secure: req.secure, MaxAgeSeconds: DEFAULT_ASSIGNMENT_COOKIE_MAX_AGE_SECONDS }));
            }
            return { SplitTestID: page.SplitTestID, VariantKey: result.VariantKey, VariantID: result.VariantID };
        } catch (error) {
            LogError(`[Pages] Split test assignment failed for page ${page.ID}: ${error instanceof Error ? error.message : String(error)}`);
            return fromCookie ?? control;
        }
    }

    private resolveSession(req: Request, consent: PageConsentDecision, isMachine: boolean, cookies: Record<string, string>, setCookies: string[]): string | null {
        if (!consent.AnalyticsAllowed || isMachine) {
            return null;
        }
        const existing = cookies[PAGES_SESSION_COOKIE];
        if (existing && /^[A-Za-z0-9_-]{16,64}$/.test(existing)) {
            return existing;
        }
        const sessionID = randomBytes(SESSION_ID_BYTES).toString('base64url');
        setCookies.push(BuildPageCookie(PAGES_SESSION_COOKIE, sessionID, { Secure: req.secure }));
        return sessionID;
    }

    private async resolveBrand(context: PagesRequestContext, resolved: PublishedPagePair): Promise<PageBrandResolution | null> {
        try {
            return await this.brandResolver.Resolve({ Page: resolved.Page, Version: resolved.Version, Provider: context.Provider, ContextUser: context.ContextUser });
        } catch (error) {
            LogError(`[Pages] BrandKit resolution failed for page ${resolved.Page.ID}: ${error instanceof Error ? error.message : String(error)}`);
            return null;
        }
    }

    private canonicalURL(state: RenderState): string {
        const { Page, Domain } = state.Resolved;
        const configured = Page.ConfigurationObject?.CanonicalURL?.trim();
        if (configured) return configured;
        if (Domain) return 'https://' + Domain.Hostname + '/' + state.Path;
        if (this.publicPagesBaseURL) return this.publicPagesBaseURL + '/' + state.Path;
        return this.apiBasePath + PAGES_MOUNT_PATH + '/' + state.Path;
    }

    private renderDocument(state: RenderState, render: RenderInputs): RenderedPage {
        const { Page: page, Version: version, Domain: domain, Spec: spec } = state.Resolved;
        const islandOrigins = [...(this.options.AllowedIslandOrigins ?? []), ...(version.ConfigurationObject?.AllowedIslandOrigins ?? [])];
        const pageURL = this.canonicalURL(state);
        const doc = RenderPageDocument({
            Spec: spec,
            Title: version.Title ?? page.Name,
            MetaDescription: version.MetaDescription,
            VariantKey: render.Assignment?.VariantKey ?? null,
            Nonce: render.Static ? undefined : this.options.GenerateNonce?.() ?? randomBytes(NONCE_BYTES).toString('base64'),
            CspMode: render.Static ? 'hash' : 'nonce',
            ArtifactModels: render.ArtifactModels,
            ExplorerBaseUrl: this.explorerBaseUrl,
            Brand: { Style: render.Brand?.Style ?? null, WebTokens: render.Brand?.WebTokens ?? null },
            Seo: {
                CanonicalURL: pageURL,
                RobotsPolicy: state.PasswordProtected ? 'Noindex, Nofollow' : page.RobotsPolicy,
                FaviconURL: domain?.ConfigurationObject?.FaviconURL ?? null,
            },
            Beacon: {
                Enabled: page.ConfigurationObject?.EnableBeacon === true,
                Consented: render.Consent.AnalyticsAllowed && !render.IsMachine,
                Endpoint: this.beaconURL,
                PageID: page.ID,
                SessionID: render.SessionID,
                VariantID: render.Assignment?.VariantID ?? null,
                SplitTestID: render.Assignment?.SplitTestID ?? null,
            },
            AllowedIslandOrigins: islandOrigins,
            FrameAncestors: state.Endpoint.AllowedFrameDomains,
            Registry: state.Registry,
            PageID: page.ID,
        });
        const base = this.apiBasePath;
        const html = base && doc.HasMediaArtifactEmbeds ? doc.Html.replaceAll('src="' + PAGES_MOUNT_PATH + '/_media/',
            () => 'src="' + base + PAGES_MOUNT_PATH + '/_media/') : doc.Html;
        // The same document can be compressed differently in transit.
        if (doc.CspMode === 'hash') return { Html: html, Csp: doc.ContentSecurityPolicy, ETag: 'W/"mjpage-' + SnapshotDigest(html) + '"' };
        const beaconOrigin = NormalizeCspOrigin(this.beaconURL);
        const csp = BuildPageCspHeader({
            Nonce: doc.Nonce,
            FrameAncestors: state.Endpoint.AllowedFrameDomains,
            AllowedIslandOrigins: islandOrigins,
            ConnectOrigins: beaconOrigin ? [beaconOrigin] : [],
            AllowSameOriginFrames: doc.Islands.length > 0,
            AllowMediaSelf: doc.HasMediaArtifactEmbeds,
            AllowInlineStyleAttr: doc.HasSlideArtifactEmbeds,
        });
        return { Html: html, Csp: csp };
    }

    private writeResponseHeaders(res: Response, state: RenderState, csp: string, personalized: boolean, setCookies: string[]): void {
        for (const [name, value] of Object.entries(SanitizeDomainResponseHeaders(state.Resolved.Domain?.ConfigurationObject?.ResponseHeaders))) {
            res.setHeader(name, value);
        }
        for (const [name, value] of Object.entries(state.Guard.Headers)) {
            res.setHeader(name, value);
        }
        res.setHeader('Content-Security-Policy', csp);
        if (/frame-ancestors 'none'/.test(csp)) {
            res.setHeader('X-Frame-Options', 'DENY');
        } else {
            res.removeHeader('X-Frame-Options');
        }
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
        res.setHeader('Cache-Control', this.cacheControl(state.Resolved.Version, personalized));
        // Cookie is always a cache key: even invariant public HTML must never be replayed over a
        // request whose cookies the origin would have processed differently.
        res.setHeader('Vary', 'Cookie, Origin');
        if (setCookies.length > 0) {
            res.setHeader('Set-Cookie', setCookies);
        }
    }

    /** `private, no-store` when personalized (see {@link IsPersonalizedPageResponse}), else the version TTL, else `no-cache`. */
    private cacheControl(version: MJPageVersionEntity, personalized: boolean): string {
        if (personalized) {
            return 'private, no-store';
        }
        const ttl = version.ConfigurationObject?.CacheTTLSeconds;
        return typeof ttl === 'number' && Number.isFinite(ttl) && ttl > 0 ? `public, max-age=${Math.floor(ttl)}` : 'no-cache';
    }

    private async recordPageView(req: Request, state: RenderState, view: PageViewInputs): Promise<void> {
        const page = state.Resolved.Page;
        const attribution = view.Consent.AnalyticsAllowed ? ExtractPageAttribution(req) : null;
        const event: PageEngagementEventInput = {
            EventType: 'Page View',
            Channel: 'Web',
            VisitorID: view.Consent.AnalyticsAllowed ? view.VisitorID : null,
            SourceEntityID: state.Data.EntityID('MJ: Pages'),
            SourceRecordID: page.ID,
            SplitTestID: view.Assignment?.SplitTestID ?? null,
            SplitTestVariantID: view.Assignment?.VariantID ?? null,
            CampaignCode: attribution?.CampaignCode ?? null,
            UTMSource: attribution?.UTMSource ?? null,
            UTMMedium: attribution?.UTMMedium ?? null,
            UTMCampaign: attribution?.UTMCampaign ?? null,
            UTMTerm: attribution?.UTMTerm ?? null,
            UTMContent: attribution?.UTMContent ?? null,
            ClickID: attribution?.ClickID ?? null,
            ReferrerHost: attribution?.ReferrerHost ?? null,
            PageURL: view.Consent.AnalyticsAllowed ? BuildPageURL(req.protocol, state.Hostname, req.originalUrl ?? req.url) : null,
            SessionID: view.SessionID,
            IsMachineEvent: view.IsMachine,
            Properties: serializeEventProperties({
                Consent: view.Consent.Reason,
                VariantKey: view.Assignment?.VariantKey ?? null,
                Host: state.Hostname,
                CapturedCookies: view.Consent.CapturedCookies,
            }),
            OccurredAt: this.now(),
        };
        await this.applyEnrichers(event, req, state, view.Consent);
        await state.Data.SaveEngagementEvent(event);
    }

    private async applyEnrichers(event: PageEngagementEventInput, req: Request, state: RenderState, consent: PageConsentDecision): Promise<void> {
        for (const enricher of this.enrichers) {
            try {
                await enricher.EnrichPageView(event, {
                    Page: state.Resolved.Page,
                    Request: req,
                    Consent: consent,
                    ClientIdentity: state.Guard.ClientIdentity ?? null,
                    TrackingContext: state.Guard.TrackingContext ?? null,
                });
            } catch (error) {
                LogError(`[Pages] Page view enricher failed: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
    }

    /** Records a consented client beacon (`Page CTA`, `Form Start`, ...). Always answers 204 unless rejected. */
    public async HandleBeacon(req: Request, res: Response): Promise<void> {
        try {
            const payload = ParseBeaconPayload(req.body);
            const context = payload ? await this.createRequestContext() : null;
            if (!payload || !context) {
                res.status(payload ? 503 : 400).end();
                return;
            }
            await this.recordBeacon(req, res, payload, context);
        } catch (error) {
            LogError(`[Pages] Beacon failed: ${error instanceof Error ? error.message : String(error)}`);
            if (!res.headersSent) res.status(500).end();
        }
    }

    private async recordBeacon(req: Request, res: Response, payload: PageBeaconPayload, context: PagesRequestContext): Promise<void> {
        const data = new PagesDataAccess(context.Provider, context.ContextUser);
        const page = await data.LoadPage(payload.PageID);
        if (!page || page.Status !== 'Published') {
            res.status(404).end();
            return;
        }
        const guard = await this.guard.EvaluateRequest(req, { Endpoint: BuildDefaultPageEndpoint(page), SkipWriteBotChecks: true, AllowedMethods: ['POST'], Provider: context.Provider });
        const consent = EvaluatePageConsent({ Configuration: ToPageConfiguration(page.ConfigurationObject), Cookies: ReadRequestCookies(req), PrivacySignal: HasPrivacySignal(req), CountryCode: guard.ClientIdentity?.CountryCode ?? null });
        if (!guard.Allowed || !consent.AnalyticsAllowed || LooksLikeBot(ReadRequestHeader(req, 'user-agent'))) {
            res.status(guard.Allowed ? 204 : guard.StatusCode).end();
            return;
        }
        const variantID = await ResolveBeaconVariantID(data, page.SplitTestID, payload);
        await data.SaveEngagementEvent({
            ...emptyAttribution(),
            EventType: payload.EventType,
            Channel: 'Web',
            VisitorID: null,
            SourceEntityID: data.EntityID('MJ: Pages'),
            SourceRecordID: page.ID,
            SplitTestID: page.SplitTestID,
            SplitTestVariantID: variantID,
            PageURL: null,
            SessionID: payload.SessionID,
            IsMachineEvent: false,
            Properties: serializeEventProperties({ ...payload.Properties, VariantKey: variantID ? payload.VariantKey : null, Source: 'beacon' }),
            OccurredAt: this.now(),
        });
        res.status(204).end();
    }

    private sendGuardDecision(res: Response, guard: PublicEdgeGuardResult): void {
        for (const [name, value] of Object.entries(guard.Headers)) {
            res.setHeader(name, value);
        }
        if (guard.PreflightHandled) {
            res.status(204).end();
            return;
        }
        this.sendError(res, new PageHttpError(guard.StatusCode, guard.StatusCode === 429 ? 'Too many requests. Please try again shortly.' : 'This page is not available.'));
    }

    private sendError(res: Response, error: Error | PageHttpError | string | object | null | undefined): void {
        const status = error instanceof PageHttpError ? error.StatusCode : 500;
        if (!(error instanceof PageHttpError)) {
            LogError(`[Pages] Render failed: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (res.headersSent) {
            return;
        }
        const message = error instanceof PageHttpError ? error.message : 'This page is temporarily unavailable.';
        res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        res.status(status).type('html').send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${EscapeHtml(String(status))}</title></head><body><h1>${EscapeHtml(message)}</h1></body></html>`);
    }

    private track(work: Promise<void>): void {
        const tracked = work
            .catch((error) => LogError(`[Pages] Background write failed: ${error instanceof Error ? error.message : String(error)}`))
            .finally(() => this.pendingWrites.delete(tracked));
        this.pendingWrites.add(tracked);
    }

    private now(): Date {
        return this.options.Now?.() ?? new Date();
    }
}

/** State shared across the render steps of one request. */
interface RenderState {
    Path: string;
    Data: PagesDataAccess;
    Context: PagesRequestContext;
    Resolved: ResolvedPage;
    Endpoint: ResolvedPublicEndpoint;
    Guard: PublicEdgeGuardResult;
    Hostname: string | null;
    Registry: BlockRegistry;
    PasswordProtected: boolean;
}

interface PasswordGateRenderInput {
    Context: PagesRequestContext;
    Pair: PublishedPagePair;
    Endpoint: ResolvedPublicEndpoint;
    Guard: PublicEdgeGuardResult;
    Target: PageRouteTarget;
    PasswordHint: string | null;
    ErrorMessage: string | null;
    StatusCode: number;
    IsUnlockPost: boolean;
}

interface RenderInputs {
    Consent: PageConsentDecision;
    IsMachine: boolean;
    Assignment: PageVariantAssignment | null;
    SessionID: string | null;
    Brand: PageBrandResolution | null;
    Static: boolean;
    ArtifactModels: Record<string, ArtifactRenderModel>;
}

interface PageViewInputs {
    Consent: PageConsentDecision;
    IsMachine: boolean;
    Assignment: PageVariantAssignment | null;
    SessionID: string | null;
    VisitorID: string | null;
}

/** Validated beacon payload. */
export interface PageBeaconPayload {
    PageID: string;
    EventType: PageEngagementEventInput['EventType'];
    /** Assigned split-test arm key (control arms included), as stamped on `<mj-pages-beacon>`. */
    VariantKey: string | null;
    /** `MJ: Split Test Variants` ID stamped on the beacon (a hint; the server re-resolves it). */
    VariantID: string | null;
    /** `MJ: Split Tests` ID the visitor was assigned under. */
    SplitTestID: string | null;
    SessionID: string | null;
    Properties: Record<string, string | number | boolean>;
}

type BeaconScalar = string | number | boolean | null;
interface BeaconJsonObject {
    [key: string]: BeaconScalar | BeaconJsonObject | BeaconScalar[];
}

/** Parses and validates a beacon body (text or parsed JSON). Returns null when invalid. */
export function ParseBeaconPayload(body: string | object | null | undefined): PageBeaconPayload | null {
    let parsed: BeaconJsonObject | null = null;
    try {
        const candidate: BeaconJsonObject | BeaconScalar | BeaconScalar[] = typeof body === 'string' ? JSON.parse(body) : (body as BeaconJsonObject | null);
        parsed = candidate && typeof candidate === 'object' && !Array.isArray(candidate) ? candidate : null;
    } catch {
        return null;
    }
    if (!parsed) return null;
    const pageID = parsed['PageID'];
    const eventType = BEACON_EVENT_TYPES.find((t) => t === parsed?.['EventType']);
    if (typeof pageID !== 'string' || !UUID_PATTERN.test(pageID) || !eventType) {
        return null;
    }
    const variantKey = parsed['VariantKey'];
    const variantID = parsed['VariantID'];
    const splitTestID = parsed['SplitTestID'];
    const sessionID = parsed['SessionID'];
    return {
        PageID: pageID,
        EventType: eventType,
        VariantKey: typeof variantKey === 'string' && IsValidVariantKey(variantKey) ? variantKey : null,
        VariantID: typeof variantID === 'string' && UUID_PATTERN.test(variantID) ? variantID : null,
        SplitTestID: typeof splitTestID === 'string' && UUID_PATTERN.test(splitTestID) ? splitTestID : null,
        SessionID: typeof sessionID === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(sessionID) ? sessionID : null,
        Properties: sanitizeBeaconProperties(parsed['Properties']),
    };
}

/** Shape of a UUID as sent by the browser (any case). */
const UUID_PATTERN = /^[0-9a-fA-F-]{36}$/;

/**
 * Resolves the `MJ: Split Test Variants` ID a beacon event is attributed to. The variant is looked
 * up from the page's CURRENT split test and the beacon's assigned key (so control arms such as `A`
 * are attributed exactly like treatments, and a forged `VariantID` is never trusted). A beacon
 * stamped under a different split test than the page now runs is not attributed to any arm.
 */
export async function ResolveBeaconVariantID(data: Pick<PagesDataAccess, 'FindVariantID'>, pageSplitTestID: string | null, payload: Pick<PageBeaconPayload, 'VariantKey' | 'SplitTestID'>): Promise<string | null> {
    if (!pageSplitTestID || !payload.VariantKey) {
        return null;
    }
    if (payload.SplitTestID && !UUIDsEqual(payload.SplitTestID, pageSplitTestID)) {
        return null;
    }
    return data.FindVariantID(pageSplitTestID, payload.VariantKey);
}

/** Inputs to {@link IsPersonalizedPageResponse}. */
export interface PagePersonalizationInput {
    Page: Pick<MJPageEntity, 'SplitTestID' | 'ConfigurationObject'>;
    /** Cookies sent with the request. */
    Cookies: Record<string, string>;
    /** `Set-Cookie` values this response writes. */
    SetCookies: readonly string[];
    SessionID: string | null;
    VisitorID: string | null;
    /** True when UTM / click-ID / campaign parameters are present. */
    HasAttribution: boolean;
}

/** First-party cookies the Pages edge reads or writes; their presence makes a response per-visitor. */
export const PAGES_STATE_COOKIES: readonly string[] = [PAGES_VISITOR_COOKIE, PAGES_SESSION_COOKIE, PAGES_ASSIGNMENT_COOKIE, PAGES_CONSENT_COOKIE];

/**
 * True when request processing for a page cannot depend on cookies, consent, privacy signals or
 * jurisdiction: `functional_only` consent (analytics never run, so no visitor/session is minted
 * whatever the consent cookie, DNT/GPC or country says) with no split test (no sticky assignment).
 * Any other consent mode changes origin processing per visitor (an opt-in cookie, a GPC header or
 * an opt-in jurisdiction), which a shared cache cannot key on, so those pages are never public.
 */
export function IsCookieInvariantPage(page: Pick<MJPageEntity, 'SplitTestID' | 'ConfigurationObject'>): boolean {
    return page.SplitTestID === null && page.ConfigurationObject?.ConsentMode === 'functional_only';
}

/**
 * True when two reads of the same page still route to the same URL (slug, domain, parent), so a
 * re-read after a concurrent publish never serves a page that has since moved away from the request path.
 */
export function IsSamePageRoute(
    original: Pick<MJPageEntity, 'ID' | 'Slug' | 'PageDomainID' | 'ParentPageID'>,
    reloaded: Pick<MJPageEntity, 'ID' | 'Slug' | 'PageDomainID' | 'ParentPageID'>,
): boolean {
    return (
        UUIDsEqual(original.ID, reloaded.ID) &&
        original.Slug === reloaded.Slug &&
        UUIDsEqual(original.PageDomainID, reloaded.PageDomainID) &&
        UUIDsEqual(original.ParentPageID, reloaded.ParentPageID)
    );
}

/**
 * True when the response must not be shared by caches (`private, no-store` + `Vary: Cookie`):
 * a page whose processing is not cookie-invariant (see {@link IsCookieInvariantPage}), any Pages
 * cookie read or written, an active split test, a consent-dependent beacon (its presence and
 * session ID vary per visitor), a rendered visitor/session ID, or attribution parameters (the visit
 * must reach the origin to be attributed). Only invariant anonymous HTML may be cached publicly.
 */
export function IsPersonalizedPageResponse(input: PagePersonalizationInput): boolean {
    return (
        !IsCookieInvariantPage(input.Page) ||
        input.Page.SplitTestID !== null ||
        input.SetCookies.length > 0 ||
        PAGES_STATE_COOKIES.some((name) => input.Cookies[name] !== undefined) ||
        input.Page.ConfigurationObject?.EnableBeacon === true ||
        input.SessionID !== null ||
        input.VisitorID !== null ||
        input.HasAttribution
    );
}

/** Max beacon property keys kept. */
const MAX_BEACON_PROPERTIES = 10; // ResourceGuard: CTA label + island ID are all the bootstrapper sends

function sanitizeBeaconProperties(value: BeaconJsonObject[string] | undefined): Record<string, string | number | boolean> {
    const out: Record<string, string | number | boolean> = {};
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return out;
    }
    for (const [key, item] of Object.entries(value).slice(0, MAX_BEACON_PROPERTIES)) {
        if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key)) continue;
        if (typeof item === 'string') out[key] = item.replace(/[\u0000-\u001f<>]/g, '').slice(0, 200);
        else if (typeof item === 'number' && Number.isFinite(item)) out[key] = item;
        else if (typeof item === 'boolean') out[key] = item;
    }
    return out;
}

function emptyAttribution(): Pick<PageEngagementEventInput, 'CampaignCode' | 'UTMSource' | 'UTMMedium' | 'UTMCampaign' | 'UTMTerm' | 'UTMContent' | 'ClickID' | 'ReferrerHost'> {
    return { CampaignCode: null, UTMSource: null, UTMMedium: null, UTMCampaign: null, UTMTerm: null, UTMContent: null, ClickID: null, ReferrerHost: null };
}

/** Serializes event `Properties` (plain primitives/maps only — never entity data). */
function serializeEventProperties(properties: Record<string, string | number | boolean | null | Record<string, string>>): string {
    return JSON.stringify(properties);
}

/** Projects the generated `Page.Configuration` type onto the core type (drops the free-form `Custom` bag). */
export function ToPageConfiguration(configuration: MJPageEntity['ConfigurationObject']): IPageConfiguration | null {
    if (!configuration) {
        return null;
    }
    const { Custom: _custom, ...known } = configuration;
    return known;
}

/** The guard policy used when a page has no `MJ: Public Endpoints` row: any origin may GET, framing denied, default rate limit. */
export function BuildDefaultPageEndpoint(page: Pick<MJPageEntity, 'ID' | 'Slug'>): ResolvedPublicEndpoint {
    return {
        ID: page.ID,
        PublicKey: 'mj-pages-default',
        Slug: page.Slug,
        ResourceType: 'Page',
        ResourceTypeDetails: null,
        ResourceEntityID: '',
        ResourceRecordID: page.ID,
        Status: 'Active',
        AllowAnyOrigin: true,
        AllowedOrigins: [],
        AllowedFrameDomains: [],
        RequireTurnstile: false,
        Configuration: { RateLimit: { ...DEFAULT_PAGE_RATE_LIMIT } },
    };
}

function readAssignmentCookie(value: string | undefined, splitTestID: string): PageVariantAssignment | null {
    const [testID, variantKey] = (value ?? '').split(':');
    if (!testID || !variantKey || !UUIDsEqual(testID, splitTestID) || !IsValidVariantKey(variantKey)) {
        return null;
    }
    return { SplitTestID: splitTestID, VariantKey: variantKey, VariantID: null };
}

function readHostParam(req: Request): string | null {
    const value: string | string[] | undefined = Reflect.get(req.params, 'hostname');
    return typeof value === 'string' ? NormalizePageHostname(value) ?? '' : '';
}

function readWildcard(req: Request): string[] {
    const value: string | string[] | undefined = Reflect.get(req.params, 'path');
    return SplitPageSegments(value);
}

function readUnlockBodyField(body: unknown, field: string): string | null {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return null;
    }
    const raw = (body as Record<string, unknown>)[field];
    return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

function matchesRequestHost(rawUrl: string, expectedHost: string): boolean {
    try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return false;
        }
        return parsed.host.toLowerCase() === expectedHost.toLowerCase();
    } catch {
        return false;
    }
}

function isSecureRequest(req: Request): boolean {
    if (req.secure) return true;
    const proto = ReadRequestHeader(req, 'x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
    return proto === 'https';
}

/** Creates the Express router for MJ Pages (mount with `app.use(ApiRoute(PAGES_MOUNT_PATH), router)`). */
export function CreatePagesEdgeRouter(options: PagesEdgeRouterOptions = {}): Router {
    return new PagesEdgeRouter(options).CreateRouter();
}
