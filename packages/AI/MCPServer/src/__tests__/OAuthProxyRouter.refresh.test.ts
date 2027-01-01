/**
 * Drives the refresh_token grant through the real OAuth proxy router, in pass-through mode (no
 * signing secret) and with JWT signing, to pin when a refresh re-checks and refuses the user.
 *
 * The upstream token endpoint (`fetch`) is stubbed. `@memberjunction/server` is mocked for the user
 * lookup and the email screen is MJServer's own module, as in the callback email tests.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Application, Request, Response, Router } from 'express';
import jwt from 'jsonwebtoken';

const { mockVerifyUserRecord, mockConfigInfo } = vi.hoisted(() => ({
  mockVerifyUserRecord: vi.fn(),
  mockConfigInfo: {
    userHandling: { inviteOnly: false, requireVerifiedEmail: false, verifiedEmailOptionalProviders: [] as string[] },
  },
}));

vi.mock('@memberjunction/server', async () => {
  const screen = await import('../../../../MJServer/src/auth/tokenEmailScreen.js');
  const policy = await import('../../../../MJServer/src/auth/inviteOnlyPolicy.js');
  return {
    configInfo: mockConfigInfo,
    verifyUserRecord: mockVerifyUserRecord,
    ScreenTokenEmailClaims: screen.ScreenTokenEmailClaims,
    IssuerRequiresVerifiedEmail: screen.IssuerRequiresVerifiedEmail,
    EvaluateExternalEmailVerification: policy.EvaluateExternalEmailVerification,
    IsVerifiedEmailRequired: policy.IsVerifiedEmailRequired,
    EvaluateServerExternalEmailVerification: (params: { Payload: jwt.JwtPayload; ProviderName?: string; Issuer?: string }) =>
      policy.EvaluateRequiredExternalEmailVerification({
        Payload: params.Payload,
        UserHandling: mockConfigInfo.userHandling,
        ProviderName: params.ProviderName,
        Issuer: params.Issuer,
      }),
  };
});

// ScopeService reaches @memberjunction/server's config loader; refresh never consults scopes.
vi.mock('../auth/ScopeService.js', () => ({
  LoadActiveScopes: async () => [],
  GetDefaultScopes: () => [],
}));

import { AuthProviderFactory } from '@memberjunction/auth-providers';
import { CreateOAuthProxyRouter } from '../auth/OAuthProxyRouter.js';
import { ResetClientRegistry } from '../auth/ClientRegistry.js';
import type { OAuthProxyConfig } from '../auth/OAuthProxyTypes.js';

const CALLBACK = 'https://client.example.test/callback';
const USER_EMAIL = 'person@corp.example';

const passThroughConfig: OAuthProxyConfig = {
  baseUrl: 'https://mcp.example.test',
  upstream: {
    authorizationEndpoint: 'https://idp.example.test/authorize',
    tokenEndpoint: 'https://idp.example.test/token',
    clientId: 'upstream-client',
    scopes: ['openid'],
    providerName: 'test-idp',
  },
  enableDynamicRegistration: true,
};

const signedConfig: OAuthProxyConfig = {
  ...passThroughConfig,
  jwt: { signingSecret: 'test-signing-secret-that-is-at-least-32-bytes-long', expiresIn: '1h', issuer: 'urn:mj:mcp-server' },
};

interface Outcome {
  statusCode: number;
  body: Record<string, string | number | undefined>;
}

function dispatch(router: Router, url: string, body: Record<string, unknown>): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    const out: Outcome = { statusCode: 200, body: {} };
    const res: Partial<Response> = {};
    res.status = (code: number) => { out.statusCode = code; return res as Response; };
    res.type = () => res as Response;
    res.set = () => res as Response;
    res.setHeader = () => res as Response;
    res.getHeader = () => undefined;
    res.json = (payload: Outcome['body']) => { out.body = payload; resolve(out); return res as Response; };
    res.send = () => { resolve(out); return res as Response; };
    const req: Partial<Request> = {
      method: 'POST', url, originalUrl: url, headers: {}, query: {}, body, ip: '203.0.113.40',
      app: { get: () => undefined } as Application,
    };
    router(req as Request, res as Response, (err?: unknown) => {
      reject(err instanceof Error ? err : new Error('request fell through the router'));
    });
  });
}

/** Builds the router, registers a client and sends one refresh_token grant. */
async function refreshThrough(config: OAuthProxyConfig): Promise<Outcome> {
  ResetClientRegistry();
  const router = CreateOAuthProxyRouter(config);
  const registered = await dispatch(router, '/oauth/register', {
    redirect_uris: [CALLBACK], client_name: 'Client', grant_types: ['authorization_code', 'refresh_token'],
  });
  return dispatch(router, '/oauth/token', {
    grant_type: 'refresh_token', refresh_token: 'upstream-refresh',
    client_id: registered.body.client_id, client_secret: registered.body.client_secret,
  });
}

/** Makes the stubbed upstream token endpoint answer a refresh with this body. */
function upstreamRefreshReturns(body: Record<string, string | number>): void {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => body, text: async () => '' })));
}

function unsignedIdToken(claims: Record<string, unknown>): string {
  return jwt.sign({ sub: 'idp-subject', iss: 'https://idp.example.test/', ...claims }, 'upstream-key');
}

describe('OAuth proxy refresh_token grant', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockVerifyUserRecord.mockReset();
    AuthProviderFactory.Instance.clear();
  });

  afterEach(() => {
    ResetClientRegistry();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('in pass-through mode returns the upstream tokens when the upstream access token is opaque and there is no ID token', async () => {
    upstreamRefreshReturns({ access_token: 'opaque-upstream-access', token_type: 'Bearer', expires_in: 3600, refresh_token: 'next-refresh' });

    const out = await refreshThrough(passThroughConfig);

    expect(out.body.error).toBeUndefined();
    expect(out.body.access_token).toBe('opaque-upstream-access');
    expect(out.body.refresh_token).toBe('next-refresh');
  });

  it('in pass-through mode refuses the refresh when the ID token names an inactive user', async () => {
    mockVerifyUserRecord.mockResolvedValue({ ID: 'user-1', Email: USER_EMAIL, IsActive: false });
    upstreamRefreshReturns({ access_token: 'opaque', token_type: 'Bearer', id_token: unsignedIdToken({ email: USER_EMAIL }) });

    const out = await refreshThrough(passThroughConfig);

    expect(out.statusCode).toBe(400);
    expect(out.body.error).toBe('invalid_grant');
    expect(mockVerifyUserRecord).toHaveBeenCalledWith(USER_EMAIL);
  });

  it('in pass-through mode refuses the refresh when the ID token marks the email address as not verified', async () => {
    upstreamRefreshReturns({ access_token: 'opaque', token_type: 'Bearer', id_token: unsignedIdToken({ email: USER_EMAIL, email_verified: false }) });

    const out = await refreshThrough(passThroughConfig);

    expect(out.body.error).toBe('invalid_grant');
    expect(mockVerifyUserRecord).not.toHaveBeenCalled();
  });

  it('in pass-through mode returns the ID token for an active user', async () => {
    mockVerifyUserRecord.mockResolvedValue({ ID: 'user-1', Email: USER_EMAIL, IsActive: true });
    const idToken = unsignedIdToken({ email: USER_EMAIL });
    upstreamRefreshReturns({ access_token: 'opaque', token_type: 'Bearer', id_token: idToken });

    const out = await refreshThrough(passThroughConfig);

    expect(out.body.access_token).toBe(idToken);
  });

  it('with JWT signing refuses the refresh when the upstream token identifies no user', async () => {
    upstreamRefreshReturns({ access_token: 'opaque-upstream-access', token_type: 'Bearer' });

    const out = await refreshThrough(signedConfig);

    expect(out.body.error).toBe('invalid_grant');
  });

  it('with JWT signing refuses the refresh for an inactive user', async () => {
    mockVerifyUserRecord.mockResolvedValue({ ID: 'user-1', Email: USER_EMAIL, IsActive: false });
    upstreamRefreshReturns({ access_token: 'opaque', token_type: 'Bearer', id_token: unsignedIdToken({ email: USER_EMAIL }) });

    const out = await refreshThrough(signedConfig);

    expect(out.body.error).toBe('invalid_grant');
  });
});
