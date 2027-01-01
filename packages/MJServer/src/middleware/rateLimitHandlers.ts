/**
 * The request limiters behind `RateLimitMiddleware`, built from explicit settings so they can be
 * created (and tested) without loading the server config.
 *
 * Three limiters:
 * - a global limiter per client IP, mounted before sign-in, covering every route including GraphQL;
 * - a limiter on failed credential-exchange attempts per client IP, mounted before sign-in;
 * - a GraphQL limiter per signed-in user, mounted after sign-in, keyed on the verified user ID so
 *   users who share one IP (an office NAT, a load balancer without `trust proxy`) each get their own
 *   allowance, and nothing the caller sends before verification picks the bucket.
 */
import type { Application, NextFunction, Request, RequestHandler, Response } from 'express';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import type { UserInfo } from '@memberjunction/core';

/** Express `trust proxy` value: a hop count, `true` for every hop, or Express's address/subnet list. */
export type RateLimitTrustProxySetting = boolean | number | string;

/** Window and budget of one limiter. */
export interface RateLimitWindowSettings {
  /** Window length in milliseconds. */
  WindowMs: number;
  /** Requests allowed per bucket per window. */
  MaxRequests: number;
  /** Body of the 429 response. */
  Message: string;
}

/** What every limiter here needs besides its window. */
export interface RateLimitRequestRules {
  /** True for requests no limiter counts (health checks, the system API key). */
  IsExempt: (req: Request) => boolean;
  /**
   * Sets the CORS headers the app would set for this request. The pre-auth limiters run before
   * the app's CORS middleware, so their 429 responses call this first; without it a browser on
   * another origin sees a CORS failure instead of the 429.
   */
  ApplyCorsHeaders?: RequestHandler;
}

/**
 * Applies `rateLimiting.trustProxy` to the Express app, so `req.ip` (and with it every per-IP
 * limiter) is the client's address rather than the proxy's.
 *
 * @returns true when a value was configured and applied
 */
export function ApplyRateLimitTrustProxy(app: Application, setting: RateLimitTrustProxySetting | undefined): boolean {
  if (setting === undefined) {
    return false;
  }
  app.set('trust proxy', setting);
  return true;
}

/** The per-IP bucket key, with IPv6 addresses grouped by subnet. */
export function ClientIpBucketKey(req: Request): string {
  return `ip:${ipKeyGenerator(req.ip ?? '')}`;
}

/**
 * The bucket key of a request that passed sign-in: the verified user's ID. Requests without a
 * verified user (the anonymous guest-meeting operations) fall back to the client IP.
 */
export function VerifiedUserBucketKey(req: Request): string {
  const user: UserInfo | undefined = req.userPayload?.userRecord;
  const userId = user?.ID;
  if (typeof userId === 'string' && userId.length > 0) {
    return `user:${userId.toLowerCase()}`;
  }
  return ClientIpBucketKey(req);
}

/** True when the request signed in with the configured system API key (verified by sign-in). */
export function IsVerifiedSystemRequest(req: Request): boolean {
  return req.userPayload?.AuthMethod === 'System' && req.userPayload.isSystemUser === true;
}

function createLimitResponder(message: string, applyCorsHeaders?: RequestHandler): (req: Request, res: Response) => void {
  return (req, res) => {
    const send = (): void => {
      if (!res.headersSent) {
        res.status(429).send(message);
      }
    };
    if (!applyCorsHeaders) {
      send();
      return;
    }
    // A CORS refusal for the origin is passed to `next` as an error: the 429 still goes out, without CORS headers.
    const afterCors: NextFunction = () => send();
    applyCorsHeaders(req, res, afterCors);
  };
}

interface LimiterOptions {
  Window: RateLimitWindowSettings;
  Skip: (req: Request) => boolean;
  KeyGenerator: (req: Request) => string;
  ApplyCorsHeaders?: RequestHandler;
  SkipSuccessfulRequests?: boolean;
}

function createLimiter(options: LimiterOptions): RequestHandler {
  return rateLimit({
    windowMs: options.Window.WindowMs,
    limit: options.Window.MaxRequests,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: options.SkipSuccessfulRequests ?? false,
    keyGenerator: options.KeyGenerator,
    // A CORS preflight carries no credentials and does no work; the CORS middleware answers it.
    skip: (req) => req.method === 'OPTIONS' || options.Skip(req),
    handler: createLimitResponder(options.Window.Message, options.ApplyCorsHeaders),
  }) as RequestHandler;
}

/** The global limiter: one bucket per client IP across every route. Mount before sign-in. */
export function CreateGlobalIpRateLimiter(window: RateLimitWindowSettings, rules: RateLimitRequestRules): RequestHandler {
  return createLimiter({
    Window: window,
    Skip: rules.IsExempt,
    KeyGenerator: ClientIpBucketKey,
    ApplyCorsHeaders: rules.ApplyCorsHeaders,
  });
}

/**
 * The credential-exchange limiter: counts only failed attempts on the matching requests, one bucket
 * per client IP. Mount before sign-in.
 */
export function CreateAuthAttemptRateLimiter(
  window: RateLimitWindowSettings,
  isCredentialExchange: (req: Request) => boolean,
  applyCorsHeaders?: RequestHandler,
): RequestHandler {
  return createLimiter({
    Window: window,
    Skip: (req) => !isCredentialExchange(req),
    KeyGenerator: ClientIpBucketKey,
    ApplyCorsHeaders: applyCorsHeaders,
    SkipSuccessfulRequests: true,
  });
}

/**
 * The GraphQL limiter: one bucket per signed-in user on the GraphQL path. Mount after sign-in (it
 * reads `req.userPayload`), where the app's CORS headers are already on the response.
 *
 * @param isGraphQLRequest - true for requests to the GraphQL endpoint
 */
export function CreateGraphQLUserRateLimiter(
  window: RateLimitWindowSettings,
  isGraphQLRequest: (req: Request) => boolean,
  rules: RateLimitRequestRules,
): RequestHandler {
  return createLimiter({
    Window: window,
    Skip: (req) => !isGraphQLRequest(req) || rules.IsExempt(req) || IsVerifiedSystemRequest(req),
    KeyGenerator: VerifiedUserBucketKey,
    ApplyCorsHeaders: rules.ApplyCorsHeaders,
  });
}
