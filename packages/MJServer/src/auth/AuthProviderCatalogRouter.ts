/**
 * @fileoverview Unauthenticated provider-catalog and login-screen endpoints.
 *
 * The browser, mobile app, and desktop app must know which identity providers and pre-auth
 * branding exist BEFORE authenticating, so this router is mounted ahead of the unified auth
 * middleware via `ApiRoute(AUTH_CATALOG_MOUNT_PATH)` — the same pattern the magic-link JWKS
 * and widget-session routes already use.
 *
 * @module @memberjunction/server/auth
 */

import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { LogError, type PublicAuthProviderCatalog } from '@memberjunction/core';
import { AuthProviderEngine } from './AuthProviderEngine.js';
import {
  EMPTY_SCOPED_PUBLIC_LOGIN_SCREEN,
  LoginScreenEngine,
  NormalizeAppSlug,
  ResolveLoginScreenHostname,
} from './LoginScreenEngine.js';
import { AttachLocalDevAuthRoutes } from './localDevAuth.js';

/** Mount path for the public catalog router (composed under `MJAPI_BASE_PATH` via `ApiRoute()`). */
export const AUTH_CATALOG_MOUNT_PATH = '/auth';

/** Requests per window per IP. Generous — a client makes one call per page/app launch. */
const DEFAULT_RATE_LIMIT_MAX = 60; // 60 req/min/IP balances login reloads against pre-auth abuse

/** Rate-limit window. */
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000; // 1-minute sliding rate-limit window

/**
 * How long a browser or CDN may cache the catalog and login screen.
 *
 * Short by design: this drives the login screen, so an admin who enables a provider or publishes
 * a brand change expects to see it without telling users to hard-refresh. A minute keeps the
 * endpoint cheap without making configuration changes feel stuck.
 */
const CACHE_MAX_AGE_SECONDS = 60; // 60s HTTP cache TTL for pre-auth branding and provider discovery

/** Options controlling the unauthenticated auth catalog and login-screen router. */
export interface AuthProviderCatalogRouterOptions {
  /**
   * Whether `GET /auth/login-screen` honors a validated `X-Forwarded-Host` header ahead of `Host`
   * when matching configured `MJ: Page Domains`.
   *
   * Fails closed (`false`) by default so unauthenticated callers cannot spoof `X-Forwarded-Host`
   * to poison public caches or trigger cross-tenant branding. Opt in explicitly via this option,
   * `MJ_AUTH_TRUST_FORWARDED_HOST=true`, `MJ_PAGES_TRUST_FORWARDED_HOST=true`, or Express's
   * `app.set('trust proxy', ...)`. Setting `TrustForwardedHost: false` or
   * `MJ_AUTH_TRUST_FORWARDED_HOST=false` disables forwarded-host trust even when `trust proxy`
   * is enabled.
   */
  TrustForwardedHost?: boolean;
}

function resolveTrustForwardedHost(req: Request, explicit?: boolean): boolean {
  if (typeof explicit === 'boolean') {
    return explicit;
  }
  const authEnv = process.env['MJ_AUTH_TRUST_FORWARDED_HOST']?.trim().toLowerCase();
  if (authEnv === 'false') {
    return false;
  }
  if (authEnv === 'true') {
    return true;
  }
  if (process.env['MJ_PAGES_TRUST_FORWARDED_HOST']?.trim().toLowerCase() === 'true') {
    return true;
  }
  return Boolean(req.app?.get('trust proxy'));
}

/**
 * Builds the unauthenticated `GET /auth/providers` and `GET /auth/login-screen` router.
 *
 * **What it exposes.** Only `Active` + `ClientVisible` auth providers (via
 * {@link AuthProviderEngine.GetPublicCatalog}) and strictly sanitized public login-screen branding
 * (via {@link LoginScreenEngine.ResolvePublicLoginScreen}). Secret material, drafts, internal IDs,
 * and tenant PII are structurally unable to reach these responses.
 *
 * **Multi-host and `?appSlug=` scoping.** `GET /auth/login-screen` validates `?appSlug=<slug>` and
 * `Host`/`X-Forwarded-Host` strictly against configured metadata records (never reflecting untrusted
 * inputs or making outbound requests) and emits `Vary` headers so shared caches never mix tenants.
 *
 * **Failure is empty, not an error.** If the catalog or login screen cannot be read, the endpoints
 * return an empty shape (`200`) so clients fall back cleanly to defaults and users can still sign in.
 */
export function CreateAuthProviderCatalogRouter(options: AuthProviderCatalogRouterOptions = {}): Router {
  const router = Router();

  const limiter = rateLimit({
    windowMs: DEFAULT_RATE_LIMIT_WINDOW_MS,
    limit: DEFAULT_RATE_LIMIT_MAX,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { providers: [] },
  });

  router.get('/providers', limiter, (_req: Request, res: Response) => {
    try {
      const body: PublicAuthProviderCatalog = { providers: AuthProviderEngine.Instance.GetPublicCatalog() };
      res.set('Cache-Control', `public, max-age=${CACHE_MAX_AGE_SECONDS}`);
      res.set('X-Content-Type-Options', 'nosniff');
      res.status(200).json(body);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      LogError(`[Auth] Failed to serve the public provider catalog: ${message}`);
      const empty: PublicAuthProviderCatalog = { providers: [] };
      res.status(200).json(empty);
    }
  });

  /**
   * `GET /auth/login-screen`: the scoped or default theme's PUBLISHED sign-in page, Brand Kit
   * seeds/logos, display name, and public auth provider catalog for pre-auth branding. Its own
   * rate-limit budget (a 429 answers in this route's shape), `Vary` headers for multi-host cache
   * safety, and the same failure rule: empty, never an error.
   */
  const loginScreenLimiter = rateLimit({
    windowMs: DEFAULT_RATE_LIMIT_WINDOW_MS,
    limit: DEFAULT_RATE_LIMIT_MAX,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: EMPTY_SCOPED_PUBLIC_LOGIN_SCREEN,
  });

  router.get('/login-screen', loginScreenLimiter, async (req: Request, res: Response) => {
    try {
      const trustForwardedHost = resolveTrustForwardedHost(req, options.TrustForwardedHost);
      const appSlug = NormalizeAppSlug(req.query?.['appSlug']);
      const fallbackHostname = trustForwardedHost || !req.app?.get('trust proxy') ? req.hostname : undefined;
      const host = ResolveLoginScreenHostname(req.headers, fallbackHostname, trustForwardedHost);
      const body = await LoginScreenEngine.Instance.ResolvePublicLoginScreen({
        AppSlug: appSlug,
        Host: host,
      });
      res.set('Cache-Control', `public, max-age=${CACHE_MAX_AGE_SECONDS}`);
      res.set('Vary', trustForwardedHost ? 'Host, X-Forwarded-Host' : 'Host');
      res.set('X-Content-Type-Options', 'nosniff');
      res.status(200).json(body);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      LogError(`[Auth] Failed to serve the public login screen: ${message}`);
      res.set('X-Content-Type-Options', 'nosniff');
      res.status(200).json(EMPTY_SCOPED_PUBLIC_LOGIN_SCREEN);
    }
  });

  AttachLocalDevAuthRoutes(router);

  return router;
}

/** @deprecated Use {@link CreateAuthProviderCatalogRouter}. */
export function createAuthProviderCatalogRouter(options?: AuthProviderCatalogRouterOptions): Router {
  return CreateAuthProviderCatalogRouter(options);
}
