/**
 * Request rate limiting for MJ Server.
 *
 * Registers as a BaseServerMiddleware plugin via @RegisterClass. When `rateLimiting.enabled` is true
 * (the default) it contributes:
 * - before sign-in: a global limiter per client IP (every route, GraphQL included) and a limiter on
 *   failed credential-exchange attempts per client IP;
 * - after sign-in: a GraphQL limiter per signed-in user, keyed on the verified user ID.
 *
 * It also applies `rateLimiting.trustProxy` to the Express app (whether or not the limiters are on),
 * so per-IP buckets see the client's address behind a reverse proxy or load balancer.
 */

import { timingSafeEqual } from 'node:crypto';
import { RegisterClass } from '@memberjunction/global';
import { BaseServerMiddleware } from './BaseServerMiddleware.js';
import { configInfo } from '../config.js';
import { ApiRoute } from '../apiRoot.js';
import { CreateGlobalCorsMiddleware } from '../globalCors.js';
import { IsLocalDevAuthEnabled } from '../auth/initializeProviders.js';
import {
  ApplyRateLimitTrustProxy,
  CreateAuthAttemptRateLimiter,
  CreateGlobalIpRateLimiter,
  CreateGraphQLUserRateLimiter,
  type RateLimitRequestRules,
} from './rateLimitHandlers.js';
import type { Application, Request, RequestHandler } from 'express';

function normalizeRoutePath(pathValue: string): string {
  const trimmed = pathValue.trim();
  if (!trimmed || trimmed === '/') return '/';
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLeading.replace(/\/+$/, '') || '/';
}

function isHealthcheckRequest(req: Request): boolean {
  const reqPath = normalizeRoutePath(req.path);
  const healthPath = normalizeRoutePath(ApiRoute('/healthcheck'));
  return reqPath === healthPath || reqPath === '/healthcheck';
}

/** True when the request carries the configured system API key (constant-time comparison). */
function isSystemApiKeyRequest(req: Request): boolean {
  const configuredKey = configInfo.apiKey;
  if (!configuredKey) return false;
  const header = req.headers['x-mj-api-key'];
  if (typeof header !== 'string') return false;
  const a = Buffer.from(header, 'utf8');
  const b = Buffer.from(configuredKey, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Returns true only for credential-exchange auth endpoints that warrant the strict
 * failed-attempt limiter. Read-only metadata endpoints (`GET /auth/login-screen`,
 * `GET /auth/providers`) are excluded so Explorer page loads never count against it.
 */
function isCredentialExchangeAuthRequest(req: Request): boolean {
  if (req.method.toUpperCase() !== 'POST') {
    return false;
  }
  const reqPath = normalizeRoutePath(req.path);
  const authPrefix = normalizeRoutePath(ApiRoute('/auth'));
  const magicLinkPrefix = normalizeRoutePath(ApiRoute('/magic-link'));
  const oauthPrefix = normalizeRoutePath(ApiRoute('/oauth'));

  return (
    reqPath === `${authPrefix}/dev-login` ||
    reqPath === '/auth/dev-login' ||
    reqPath.startsWith(`${authPrefix}/magic-link`) ||
    reqPath.startsWith('/auth/magic-link') ||
    reqPath.startsWith(`${magicLinkPrefix}/redeem`) ||
    reqPath.startsWith('/magic-link/redeem') ||
    reqPath === `${oauthPrefix}/token` ||
    reqPath === '/oauth/token'
  );
}

/** Exact match on the GraphQL endpoint (a root path of `/` matches only `/`, not every route). */
function createGraphQLPathMatcher(): (req: Request) => boolean {
  const resolvedGraphqlPath = normalizeRoutePath(ApiRoute(configInfo.graphqlRootPath ?? '/'));
  return (req) => normalizeRoutePath(req.path) === resolvedGraphqlPath;
}

/** The app's CORS policy (`cors` config), applied to 429 responses sent before the app's CORS middleware runs. */
function createCorsHeadersForLimitResponses(): RequestHandler {
  return CreateGlobalCorsMiddleware(configInfo.cors, [], [], IsLocalDevAuthEnabled);
}

@RegisterClass(BaseServerMiddleware, 'mj:rateLimit')
export class RateLimitMiddleware extends BaseServerMiddleware {
  get Label(): string {
    return 'mj:rateLimit';
  }

  get Enabled(): boolean {
    const cfg = configInfo.rateLimiting;
    return (cfg?.enabled ?? true) || cfg?.trustProxy !== undefined;
  }

  ConfigureExpressApp(app: Application): void {
    ApplyRateLimitTrustProxy(app, configInfo.rateLimiting?.trustProxy);
  }

  GetPreAuthMiddleware(): RequestHandler[] {
    const cfg = configInfo.rateLimiting;
    if (!cfg?.enabled) return [];

    const applyCorsHeaders = createCorsHeadersForLimitResponses();
    const rules: RateLimitRequestRules = {
      IsExempt: (req) => isHealthcheckRequest(req) || isSystemApiKeyRequest(req),
      ApplyCorsHeaders: applyCorsHeaders,
    };
    return [
      CreateGlobalIpRateLimiter({ WindowMs: cfg.global.windowMs, MaxRequests: cfg.global.maxRequests, Message: cfg.global.message }, rules),
      CreateAuthAttemptRateLimiter(
        { WindowMs: cfg.auth.windowMs, MaxRequests: cfg.auth.maxAttempts, Message: cfg.global.message },
        isCredentialExchangeAuthRequest,
        applyCorsHeaders,
      ),
    ];
  }

  GetPostAuthMiddleware(): RequestHandler[] {
    const cfg = configInfo.rateLimiting;
    if (!cfg?.enabled) return [];

    return [
      CreateGraphQLUserRateLimiter(
        { WindowMs: cfg.graphql.windowMs, MaxRequests: cfg.graphql.maxRequests, Message: cfg.global.message },
        createGraphQLPathMatcher(),
        // Sign-in has verified any system API key by now; the limiter exempts it from the verified payload.
        { IsExempt: isHealthcheckRequest },
      ),
    ];
  }
}
