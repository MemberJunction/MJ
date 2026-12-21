/**
 * Opt-in for the bundled desktop shell origin (`app://mj-shell`) on local dev auth and CORS.
 * Production, non-loopback sockets, and every other `app://` host stay forbidden.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Request } from 'express';
import cors from 'cors';

vi.mock('../../config.js', () => ({
  configInfo: {
    devAuth: { enabled: false },
    magicLink: {},
    authProviders: [],
  },
}));

import { VerifyLocalhostRequest } from '../localDevAuth.js';
import {
  BUNDLED_DESKTOP_SHELL_ORIGIN,
  IsLocalDevDesktopCorsOriginAllowed,
  RefererHasBundledDesktopShellOrigin,
} from '../desktopShellDevOrigin.js';
import { CreateGlobalCorsMiddleware } from '../../globalCors.js';

const DESKTOP_ORIGIN = BUNDLED_DESKTOP_SHELL_ORIGIN;

function createMockRequest(overrides: {
  remoteAddress?: string;
  host?: string;
  origin?: string;
  referer?: string;
  xff?: string;
  secFetchSite?: string;
}): Request {
  const headers: Record<string, string | undefined> = {
    host: overrides.host ?? 'localhost:4000',
    origin: overrides.origin,
    referer: overrides.referer,
    'x-forwarded-for': overrides.xff,
    'sec-fetch-site': overrides.secFetchSite,
  };
  return {
    headers,
    hostname: (overrides.host ?? 'localhost:4000').split(':')[0],
    ip: overrides.remoteAddress ?? '127.0.0.1',
    socket: {
      remoteAddress: overrides.remoteAddress ?? '127.0.0.1',
    },
  } as unknown as Request;
}

const optedInEnv: NodeJS.ProcessEnv = {
  NODE_ENV: 'development',
  MJ_DEV_AUTH_ENABLED: 'true',
  MJ_DEV_AUTH_ALLOW_DESKTOP_ORIGIN: 'true',
};

function expectForbidden(result: { Allowed: boolean; Reason?: string }): void {
  expect(result.Allowed).toBe(false);
  expect(result.Reason ?? '').toMatch(/rejected|forbidden/i);
}

describe('bundled desktop shell local-dev origin', () => {
  it('rejects app://mj-shell when the opt-in flag is unset or not exactly true', () => {
    const request = createMockRequest({ origin: DESKTOP_ORIGIN, referer: `${DESKTOP_ORIGIN}/index.html` });
    expectForbidden(VerifyLocalhostRequest(request, { NODE_ENV: 'development', MJ_DEV_AUTH_ENABLED: 'true' }));
    expectForbidden(VerifyLocalhostRequest(request, {
      NODE_ENV: 'development',
      MJ_DEV_AUTH_ENABLED: 'true',
      MJ_DEV_AUTH_ALLOW_DESKTOP_ORIGIN: 'false',
    }));
    expectForbidden(VerifyLocalhostRequest(request, {
      NODE_ENV: 'development',
      MJ_DEV_AUTH_ENABLED: 'true',
      MJ_DEV_AUTH_ALLOW_DESKTOP_ORIGIN: 'TRUE',
    }));
    expectForbidden(VerifyLocalhostRequest(request, {
      NODE_ENV: 'development',
      MJ_DEV_AUTH_ENABLED: 'true',
      MJ_DEV_AUTH_ALLOW_DESKTOP_ORIGIN: '1',
    }));
    expectForbidden(VerifyLocalhostRequest(request, {
      NODE_ENV: 'development',
      MJ_DEV_AUTH_ENABLED: 'true',
      MJ_DEV_AUTH_ALLOW_DESKTOP_ORIGIN: ' true ',
    }));
    expectForbidden(VerifyLocalhostRequest(request, {
      NODE_ENV: 'development',
      MJ_DEV_AUTH_ALLOW_DESKTOP_ORIGIN: 'true',
    }));
  });

  it('accepts exact app://mj-shell when opted in with a loopback socket and loopback Host outside production', () => {
    const allowed = VerifyLocalhostRequest(
      createMockRequest({
        origin: DESKTOP_ORIGIN,
        referer: `${DESKTOP_ORIGIN}/index.html`,
        remoteAddress: '::ffff:127.0.0.1',
        host: '127.0.0.1:4000',
        secFetchSite: 'cross-site',
      }),
      optedInEnv
    );
    expect(allowed).toEqual({ Allowed: true });

    expect(VerifyLocalhostRequest(
      createMockRequest({ origin: DESKTOP_ORIGIN, referer: DESKTOP_ORIGIN }),
      optedInEnv
    ).Allowed).toBe(true);

    expect(VerifyLocalhostRequest(
      createMockRequest({ origin: DESKTOP_ORIGIN, referer: `${DESKTOP_ORIGIN}?next=1` }),
      optedInEnv
    ).Allowed).toBe(true);

    expect(VerifyLocalhostRequest(
      createMockRequest({ origin: DESKTOP_ORIGIN, referer: `${DESKTOP_ORIGIN}#shell` }),
      optedInEnv
    ).Allowed).toBe(true);
  });

  it('still rejects other app hosts, lookalike origins, and non-loopback sockets or Host even when the flag is true', () => {
    const cases: Array<{ origin?: string; referer?: string; remoteAddress?: string; host?: string; xff?: string; secFetchSite?: string }> = [
      { origin: 'app://evil-host' },
      { origin: 'app://mj-shell.evil' },
      { origin: 'app://mj-shell.evil/index.html' },
      { origin: 'APP://mj-shell' },
      { origin: 'app://mj-shell/' },
      { origin: 'app://mj-shell ' },
      { origin: 'app://user@mj-shell' },
      { origin: 'app://mj-shell:1234' },
      { referer: 'app://mj-shell.evil' },
      { referer: 'app://mj-shell@evil' },
      { referer: 'app://evil-host/screen-picker.html' },
      { origin: DESKTOP_ORIGIN, remoteAddress: '192.168.1.50' },
      { origin: DESKTOP_ORIGIN, host: 'evil.example.com' },
      { origin: DESKTOP_ORIGIN, xff: '203.0.113.10' },
      { origin: DESKTOP_ORIGIN, secFetchSite: 'cross-site', remoteAddress: '10.1.1.1' },
      { secFetchSite: 'cross-site' },
      { origin: 'http://localhost:4200', secFetchSite: 'cross-site' },
    ];
    for (const overrides of cases) {
      expectForbidden(VerifyLocalhostRequest(createMockRequest(overrides), optedInEnv));
    }
  });

  it('rejects app://mj-shell in production even when every opt-in flag is set', () => {
    expectForbidden(VerifyLocalhostRequest(createMockRequest({ origin: DESKTOP_ORIGIN }), {
      ...optedInEnv,
      NODE_ENV: 'production',
    }));
  });

  it('matches desktop Referer only for the exact origin plus / ? or #', () => {
    expect(RefererHasBundledDesktopShellOrigin(DESKTOP_ORIGIN)).toBe(true);
    expect(RefererHasBundledDesktopShellOrigin(`  ${DESKTOP_ORIGIN}/index.html  `)).toBe(true);
    expect(RefererHasBundledDesktopShellOrigin(`${DESKTOP_ORIGIN}?x=1`)).toBe(true);
    expect(RefererHasBundledDesktopShellOrigin(`${DESKTOP_ORIGIN}#hash`)).toBe(true);
    expect(RefererHasBundledDesktopShellOrigin('app://mj-shell.evil')).toBe(false);
    expect(RefererHasBundledDesktopShellOrigin('app://mj-shell@evil')).toBe(false);
    expect(RefererHasBundledDesktopShellOrigin('app://evil-host')).toBe(false);
    expect(RefererHasBundledDesktopShellOrigin('http://localhost:4200')).toBe(false);
  });

  it('allows the CORS helper only for the exact origin when the flag is true outside production and dev auth is on', () => {
    expect(IsLocalDevDesktopCorsOriginAllowed(DESKTOP_ORIGIN, optedInEnv, true)).toBe(true);
    expect(IsLocalDevDesktopCorsOriginAllowed(DESKTOP_ORIGIN, { ...optedInEnv, MJ_DEV_AUTH_ALLOW_DESKTOP_ORIGIN: 'false' }, true)).toBe(false);
    expect(IsLocalDevDesktopCorsOriginAllowed(DESKTOP_ORIGIN, optedInEnv, false)).toBe(false);
    expect(IsLocalDevDesktopCorsOriginAllowed(DESKTOP_ORIGIN, { ...optedInEnv, NODE_ENV: 'production' }, true)).toBe(false);
    expect(IsLocalDevDesktopCorsOriginAllowed('app://evil-host', optedInEnv, true)).toBe(false);
    expect(IsLocalDevDesktopCorsOriginAllowed('app://mj-shell.evil', optedInEnv, true)).toBe(false);
    expect(IsLocalDevDesktopCorsOriginAllowed(`${DESKTOP_ORIGIN}/`, optedInEnv, true)).toBe(false);
  });
});

const ENV_KEYS = ['MJ_DEV_AUTH_ALLOW_DESKTOP_ORIGIN', 'MJ_DEV_AUTH_ENABLED', 'NODE_ENV'] as const;
const envSnapshot: Record<(typeof ENV_KEYS)[number], string | undefined> = {
  MJ_DEV_AUTH_ALLOW_DESKTOP_ORIGIN: process.env.MJ_DEV_AUTH_ALLOW_DESKTOP_ORIGIN,
  MJ_DEV_AUTH_ENABLED: process.env.MJ_DEV_AUTH_ENABLED,
  NODE_ENV: process.env.NODE_ENV,
};

function setCorsEnv(next: NodeJS.ProcessEnv): void {
  for (const key of ENV_KEYS) {
    const value = next[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

afterEach(() => {
  setCorsEnv(envSnapshot);
});

let server: Server | undefined;

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
});

async function startCorsApp(options: {
  readonly allowedOrigins: readonly string[];
  readonly devAuthEnabled?: boolean;
}): Promise<string> {
  const app = express();
  const devAuthEnabled = options.devAuthEnabled ?? true;
  app.use(CreateGlobalCorsMiddleware(
    { allowedOrigins: [...options.allowedOrigins], allowCredentials: true },
    [],
    [],
    () => devAuthEnabled
  ));
  app.use('/auth', cors(), (req, res) => {
    res.json({ ok: true, method: req.method });
  });
  app.use('/', cors({
    exposedHeaders: [
      'X-MJ-Cache-Seq',
      'X-MJ-Server-ID',
      'X-MJ-Trace-ID',
      'X-MJ-Diagnostic-Trigger',
      'Server-Timing',
      'ETag',
    ],
  }), (_req, res) => {
    res.json({ graphql: true });
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server!.once('listening', () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('bundled desktop shell CORS', () => {
  it('credential-allows exact app://mj-shell only when the flag is true outside production', async () => {
    setCorsEnv(optedInEnv);
    const base = await startCorsApp({ allowedOrigins: ['http://localhost:4000'] });

    const preflight = await fetch(`${base}/auth/dev-login`, {
      method: 'OPTIONS',
      headers: {
        Origin: DESKTOP_ORIGIN,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(DESKTOP_ORIGIN);
    expect(preflight.headers.get('access-control-allow-credentials')).toBe('true');
    expect(preflight.headers.get('vary')?.toLowerCase()).toContain('origin');

    const login = await fetch(`${base}/auth/dev-login`, {
      method: 'POST',
      headers: { Origin: DESKTOP_ORIGIN, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(login.status).toBe(200);
    expect(login.headers.get('access-control-allow-origin')).toBe(DESKTOP_ORIGIN);
    expect(login.headers.get('access-control-allow-credentials')).toBe('true');
    expect(login.headers.get('access-control-allow-origin')).not.toBe('*');

    const graphql = await fetch(`${base}/`, {
      method: 'POST',
      headers: { Origin: DESKTOP_ORIGIN, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(graphql.headers.get('access-control-allow-origin')).toBe(DESKTOP_ORIGIN);
    expect(graphql.headers.get('access-control-allow-credentials')).toBe('true');

    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
    const wildcardBase = await startCorsApp({ allowedOrigins: ['*'] });
    const wildcardLogin = await fetch(`${wildcardBase}/auth/dev-login`, {
      method: 'POST',
      headers: { Origin: DESKTOP_ORIGIN, 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(wildcardLogin.headers.get('access-control-allow-origin')).toBe(DESKTOP_ORIGIN);
    expect(wildcardLogin.headers.get('access-control-allow-credentials')).toBe('true');
  });

  it('does not credential app://mj-shell when the flag is unset, dev auth is off, or NODE_ENV is production', async () => {
    const cases: NodeJS.ProcessEnv[] = [
      { NODE_ENV: 'development', MJ_DEV_AUTH_ENABLED: 'true' },
      { NODE_ENV: 'development', MJ_DEV_AUTH_ENABLED: 'true', MJ_DEV_AUTH_ALLOW_DESKTOP_ORIGIN: 'false' },
      { NODE_ENV: 'production', MJ_DEV_AUTH_ENABLED: 'true', MJ_DEV_AUTH_ALLOW_DESKTOP_ORIGIN: 'true' },
    ];
    for (const env of cases) {
      setCorsEnv(env);
      const base = await startCorsApp({ allowedOrigins: ['http://localhost:4000'] });
      const res = await fetch(`${base}/auth/dev-users`, { headers: { Origin: DESKTOP_ORIGIN } });
      expect(res.headers.get('access-control-allow-credentials'), JSON.stringify(env)).toBeNull();
      expect(res.headers.get('access-control-allow-origin'), JSON.stringify(env)).not.toBe(DESKTOP_ORIGIN);
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }

    setCorsEnv(optedInEnv);
    const disabled = await startCorsApp({ allowedOrigins: ['*'], devAuthEnabled: false });
    const denied = await fetch(`${disabled}/`, { headers: { Origin: DESKTOP_ORIGIN } });
    expect(denied.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('keeps other origins uncredentialed under the wildcard even when the desktop flag is true', async () => {
    setCorsEnv(optedInEnv);
    const base = await startCorsApp({ allowedOrigins: ['*'] });
    const evil = await fetch(`${base}/auth/dev-login`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example.com', 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(evil.headers.get('access-control-allow-credentials')).toBeNull();
    expect(evil.headers.get('access-control-allow-origin')).not.toBe(DESKTOP_ORIGIN);

    const lookalike = await fetch(`${base}/`, { headers: { Origin: 'app://mj-shell.evil' } });
    expect(lookalike.headers.get('access-control-allow-credentials')).toBeNull();
    expect(lookalike.headers.get('access-control-allow-origin')).not.toBe(DESKTOP_ORIGIN);

    const otherApp = await fetch(`${base}/auth/dev-users`, { headers: { Origin: 'app://evil-host' } });
    expect(otherApp.headers.get('access-control-allow-credentials')).toBeNull();
  });
});
