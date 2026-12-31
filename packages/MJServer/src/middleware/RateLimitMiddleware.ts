/**
 * Global rate-limiting middleware for MJ Server.
 *
 * Registers as a BaseServerMiddleware plugin via @RegisterClass and contributes
 * pre-auth Express handlers when `rateLimiting.enabled` is true (default in 6.3+).
 */

import { createHash } from 'node:crypto';
import { RegisterClass } from '@memberjunction/global';
import { BaseServerMiddleware } from './BaseServerMiddleware.js';
import { configInfo } from '../config.js';
import { ApiRoute } from '../apiRoot.js';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import type { Request, RequestHandler } from 'express';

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

function isSystemApiKeyRequest(req: Request): boolean {
    const configuredKey = configInfo.apiKey;
    if (!configuredKey) return false;
    const header = req.headers['x-mj-api-key'];
    return typeof header === 'string' && header === configuredKey;
}

/**
 * Extracts a stable per-caller bucket key for GraphQL/REST requests so distinct
 * authenticated users behind a shared corporate NAT IP do not share one bucket.
 * Falls back to normalized client IP for unauthenticated requests.
 */
function resolveCallerBucketKey(req: Request): string {
    const apiKey = req.headers['x-api-key'];
    if (typeof apiKey === 'string' && apiKey.trim().length > 0) {
        const digest = createHash('sha256').update(apiKey.trim()).digest('hex').slice(0, 24);
        return `apikey:${digest}`;
    }
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
        const token = authHeader.slice(7).trim();
        const parts = token.split('.');
        if (parts.length === 3) {
            try {
                const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
                    iss?: string;
                    sub?: string;
                    email?: string;
                };
                if (payload.iss && payload.sub) {
                    return `jwt:${payload.iss}|${payload.sub}`;
                }
                if (payload.email) {
                    return `jwt-email:${payload.email.toLowerCase()}`;
                }
            } catch {
                // Fall through to IP key for malformed tokens
            }
        }
    }
    return `ip:${ipKeyGenerator(req.ip ?? '')}`;
}

/**
 * Returns true only for credential-exchange auth endpoints that warrant the strict
 * brute-force limiter. Read-only metadata endpoints (`GET /auth/login-screen`,
 * `GET /auth/providers`) are explicitly excluded so Explorer page loads never trip it.
 */
function isCredentialExchangeAuthRequest(req: Request): boolean {
    if (req.method.toUpperCase() !== 'POST') {
        return false;
    }
    const reqPath = normalizeRoutePath(req.path);
    const authPrefix = normalizeRoutePath(ApiRoute('/auth'));
    const magicLinkPrefix = normalizeRoutePath(ApiRoute('/magic-link'));
    const oauthPrefix = normalizeRoutePath(ApiRoute('/oauth'));

    const isAuthExchange =
        reqPath === `${authPrefix}/dev-login` ||
        reqPath === '/auth/dev-login' ||
        reqPath.startsWith(`${authPrefix}/magic-link`) ||
        reqPath.startsWith('/auth/magic-link') ||
        reqPath.startsWith(`${magicLinkPrefix}/redeem`) ||
        reqPath.startsWith('/magic-link/redeem') ||
        reqPath === `${oauthPrefix}/token` ||
        reqPath === '/oauth/token';

    return isAuthExchange;
}

@RegisterClass(BaseServerMiddleware, 'mj:rateLimit')
export class RateLimitMiddleware extends BaseServerMiddleware {
    get Label(): string { return 'mj:rateLimit'; }

    get Enabled(): boolean {
        return configInfo.rateLimiting?.enabled ?? true;
    }

    GetPreAuthMiddleware(): RequestHandler[] {
        const cfg = configInfo.rateLimiting;
        if (!cfg?.enabled) return [];

        const handlers: RequestHandler[] = [];

        // Global rate limit — skips /healthcheck and system API key calls
        handlers.push(
            rateLimit({
                windowMs: cfg.global.windowMs,
                max: cfg.global.maxRequests,
                message: cfg.global.message,
                standardHeaders: true,
                legacyHeaders: false,
                skip: (req) => isHealthcheckRequest(req) || isSystemApiKeyRequest(req),
            }) as RequestHandler
        );

        // GraphQL-specific rate limit — exact normalized path match (fixes graphqlRootPath === '/'
        // previously matching every route via startsWith) and per-user/API-key identity bucketing.
        const resolvedGraphqlPath = normalizeRoutePath(ApiRoute(configInfo.graphqlRootPath ?? '/'));
        const gqlLimiter = rateLimit({
            windowMs: cfg.graphql.windowMs,
            max: cfg.graphql.maxRequests,
            standardHeaders: true,
            legacyHeaders: false,
            keyGenerator: resolveCallerBucketKey,
            skip: (req) => isHealthcheckRequest(req) || isSystemApiKeyRequest(req),
        }) as RequestHandler;

        handlers.push((req, res, next) => {
            const reqPath = normalizeRoutePath(req.path);
            if (reqPath === resolvedGraphqlPath && !isHealthcheckRequest(req)) {
                gqlLimiter(req, res, next);
            } else {
                next();
            }
        });

        // Auth brute-force limiter — strictly POST credential-exchange endpoints, failed attempts only
        const authLimiter = rateLimit({
            windowMs: cfg.auth.windowMs,
            max: cfg.auth.maxAttempts,
            standardHeaders: true,
            legacyHeaders: false,
            skipSuccessfulRequests: true,
        }) as RequestHandler;

        handlers.push((req, res, next) => {
            if (isCredentialExchangeAuthRequest(req)) {
                authLimiter(req, res, next);
            } else {
                next();
            }
        });

        return handlers;
    }
}
