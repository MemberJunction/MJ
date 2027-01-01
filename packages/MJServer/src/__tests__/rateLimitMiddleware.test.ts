/**
 * The server's request limiters: `trust proxy` reaching Express, CORS headers on 429 responses,
 * preflights not counted, and the GraphQL limiter keyed on the signed-in user rather than on
 * anything the caller sends before sign-in. Runs real Express apps on an ephemeral port.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import express, { type Express, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { UserInfo } from '@memberjunction/core';
import type { UserPayload } from '../types.js';

const mockConfig = vi.hoisted(() => ({
  configInfo: {
    rateLimiting: {
      enabled: false,
      trustProxy: 1 as boolean | number | string | undefined,
      global: { windowMs: 60_000, maxRequests: 1200, message: 'Too many requests, please try again later' },
      auth: { windowMs: 900_000, maxAttempts: 15 },
      graphql: { windowMs: 60_000, maxRequests: 600 },
    },
    cors: { allowedOrigins: ['*'], allowCredentials: true, maxAge: 86400 },
    graphqlRootPath: '/',
  },
}));
vi.mock('../config.js', () => mockConfig);
vi.mock('../apiRoot.js', () => ({ ApiRoute: (subpath: string) => subpath }));
vi.mock('../auth/initializeProviders.js', () => ({ IsLocalDevAuthEnabled: () => false }));

import { RateLimitMiddleware } from '../middleware/RateLimitMiddleware.js';
import {
  ApplyRateLimitTrustProxy,
  CreateGlobalIpRateLimiter,
  CreateGraphQLUserRateLimiter,
  type RateLimitWindowSettings,
} from '../middleware/rateLimitHandlers.js';
import { CreateGlobalCorsMiddleware } from '../globalCors.js';

const ALLOWED_ORIGIN = 'https://app.example.com';
const ONE_REQUEST: RateLimitWindowSettings = { WindowMs: 60_000, MaxRequests: 1, Message: 'Too many requests' };

let server: Server | undefined;

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
});

async function listen(app: Express): Promise<string> {
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server!.once('listening', () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function okRoute(app: Express): void {
  app.all('/{*path}', (_req, res) => {
    res.status(200).json({ ok: true });
  });
}

/** Stands in for sign-in: the verified user comes from the server, never from the caller's credentials. */
function signedInAs(userIdFor: (req: Request) => string): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const user = { ID: userIdFor(req) } as UserInfo;
    const payload: UserPayload = { email: `${user.ID}@example.com`, userRecord: user, sessionId: 's' };
    req.userPayload = payload;
    next();
  };
}

function unsignedToken(claims: Record<string, string>): string {
  const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'none' })}.${encode(claims)}.sig`;
}

describe('rateLimiting.trustProxy', () => {
  it('reaches Express through the middleware app hook', async () => {
    const app = express();
    const middleware = new RateLimitMiddleware();
    expect(middleware.Enabled).toBe(true);
    await middleware.ConfigureExpressApp(app);
    expect(app.get('trust proxy')).toBe(1);
    app.get('/ip', (req, res) => {
      res.json({ ip: req.ip });
    });
    const base = await listen(app);
    const res = await fetch(`${base}/ip`, { headers: { 'X-Forwarded-For': '203.0.113.7' } });
    expect(await res.json()).toEqual({ ip: '203.0.113.7' });
  });

  it('leaves Express unchanged when it is not set', () => {
    const app = express();
    expect(ApplyRateLimitTrustProxy(app, undefined)).toBe(false);
    expect(app.get('trust proxy')).toBe(false);
  });
});

describe('429 responses before the CORS middleware', () => {
  function appWithGlobalLimiter(): Express {
    const app = express();
    const applyCorsHeaders = CreateGlobalCorsMiddleware({ allowedOrigins: [ALLOWED_ORIGIN] });
    app.use(CreateGlobalIpRateLimiter(ONE_REQUEST, { IsExempt: () => false, ApplyCorsHeaders: applyCorsHeaders }));
    app.use(applyCorsHeaders);
    okRoute(app);
    return app;
  }

  it('carry the CORS headers the app would send', async () => {
    const base = await listen(appWithGlobalLimiter());
    const headers = { Origin: ALLOWED_ORIGIN };
    expect((await fetch(`${base}/graphql`, { method: 'POST', headers })).status).toBe(200);
    const limited = await fetch(`${base}/graphql`, { method: 'POST', headers });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
    expect(await limited.text()).toBe('Too many requests');
  });

  it('do not apply to CORS preflight requests', async () => {
    const base = await listen(appWithGlobalLimiter());
    const preflight = {
      method: 'OPTIONS',
      headers: { Origin: ALLOWED_ORIGIN, 'Access-Control-Request-Method': 'POST' },
    };
    expect((await fetch(`${base}/graphql`, { method: 'POST' })).status).toBe(200);
    expect((await fetch(`${base}/graphql`, { method: 'POST' })).status).toBe(429);
    const res = await fetch(`${base}/graphql`, preflight);
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(ALLOWED_ORIGIN);
  });
});

describe('GraphQL limiter per signed-in user', () => {
  function appWithUserLimiter(userIdFor: (req: Request) => string): Express {
    const app = express();
    app.use(signedInAs(userIdFor));
    app.use(CreateGraphQLUserRateLimiter(ONE_REQUEST, (req) => req.path === '/graphql', { IsExempt: () => false }));
    okRoute(app);
    return app;
  }

  it('gives two signed-in users behind one IP separate allowances', async () => {
    const base = await listen(appWithUserLimiter((req) => String(req.headers['x-test-user'])));
    const asUser = (id: string): RequestInit => ({ method: 'POST', headers: { 'x-test-user': id } });
    expect((await fetch(`${base}/graphql`, asUser('user-a'))).status).toBe(200);
    expect((await fetch(`${base}/graphql`, asUser('user-a'))).status).toBe(429);
    expect((await fetch(`${base}/graphql`, asUser('user-b'))).status).toBe(200);
  });

  it('keeps one bucket when the caller changes its unverified credentials', async () => {
    const base = await listen(appWithUserLimiter(() => 'user-a'));
    const first = { authorization: `Bearer ${unsignedToken({ iss: 'issuer', sub: 'one' })}`, 'x-api-key': 'key-1' };
    const second = { authorization: `Bearer ${unsignedToken({ iss: 'issuer', sub: 'two' })}`, 'x-api-key': 'key-2' };
    expect((await fetch(`${base}/graphql`, { method: 'POST', headers: first })).status).toBe(200);
    expect((await fetch(`${base}/graphql`, { method: 'POST', headers: second })).status).toBe(429);
  });

  it('does not count requests to other paths', async () => {
    const base = await listen(appWithUserLimiter(() => 'user-a'));
    expect((await fetch(`${base}/graphql`, { method: 'POST' })).status).toBe(200);
    expect((await fetch(`${base}/api/v1/entities`, { method: 'GET' })).status).toBe(200);
    expect((await fetch(`${base}/graphql`, { method: 'POST' })).status).toBe(429);
  });
});

describe('global limiter per client IP', () => {
  it('keeps one bucket when the caller changes its credentials', async () => {
    const app = express();
    app.use(CreateGlobalIpRateLimiter(ONE_REQUEST, { IsExempt: () => false }));
    okRoute(app);
    const base = await listen(app);
    const first = { authorization: `Bearer ${unsignedToken({ email: 'a@example.com' })}` };
    const second = { authorization: `Bearer ${unsignedToken({ email: 'b@example.com' })}`, 'x-api-key': 'key-3' };
    expect((await fetch(`${base}/graphql`, { method: 'POST', headers: first })).status).toBe(200);
    expect((await fetch(`${base}/graphql`, { method: 'POST', headers: second })).status).toBe(429);
  });
});
