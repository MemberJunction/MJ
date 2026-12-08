/**
 * Drives the real OAuth proxy router across a simulated restart: a client registers, the process
 * "restarts" (the client registry is discarded and the router built again), and the client then
 * uses the client ID it was given.
 *
 * An MCP client such as Claude registers once and keeps its client ID. If the server forgets the
 * registration, the client's next token refresh is refused with `invalid_client` and its user
 * has to connect again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Application, Request, Response, Router } from 'express';

// ScopeService reaches @memberjunction/server, whose config loader validates database settings
// at import time. Nothing under test here consults scopes.
vi.mock('../auth/ScopeService.js', () => ({
  LoadActiveScopes: async () => [],
    get loadActiveScopes() { return this.LoadActiveScopes; },
  GetDefaultScopes: () => [],
    get getDefaultScopes() { return this.GetDefaultScopes; },
  GroupScopesHierarchically: () => ({ fullAccessScope: null, categories: new Map() }),
}));

import { CreateOAuthProxyRouter } from '../auth/OAuthProxyRouter.js';
import { GetAuthorizationStateManager } from '../auth/AuthorizationStateManager.js';
import { ResetClientRegistry } from '../auth/ClientRegistry.js';
import type { OAuthProxyConfig } from '../auth/OAuthProxyTypes.js';

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

const signedConfig: OAuthProxyConfig = {
  baseUrl: 'https://mcp.example.test',
  upstream: {
    authorizationEndpoint: 'https://idp.example.test/authorize',
    tokenEndpoint: 'https://idp.example.test/token',
    clientId: 'upstream-client',
    scopes: ['openid'],
  },
  enableDynamicRegistration: true,
  jwt: { signingSecret: 'test-signing-secret-that-is-at-least-32-bytes-long', expiresIn: '1h', issuer: 'urn:mj:mcp-server' },
};

/** The same server without a signing secret: upstream tokens are passed through, registrations are in memory. */
const unsignedConfig: OAuthProxyConfig = { ...signedConfig, jwt: undefined };

interface Outcome {
  statusCode: number;
  redirectedTo?: string;
  body: string;
}

interface Call {
  method: 'GET' | 'POST';
  url: string;
  query?: Record<string, string>;
  body?: Record<string, unknown>;
}

function dispatch(router: Router, call: Call): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    const out: Outcome = { statusCode: 200, body: '' };
    const res: Partial<Response> = {};
    res.status = (code: number) => {
      out.statusCode = code;
      return res as Response;
    };
    res.type = () => res as Response;
    res.set = () => res as Response;
    res.setHeader = () => res as Response;
    res.getHeader = () => undefined;
    res.send = (body: string) => {
      out.body = body;
      resolve(out);
      return res as Response;
    };
    res.json = (body: unknown) => {
      out.body = JSON.stringify(body);
      resolve(out);
      return res as Response;
    };
    res.redirect = ((url: string) => {
      out.statusCode = 302;
      out.redirectedTo = url;
      resolve(out);
    }) as Response['redirect'];

    const req: Partial<Request> = {
      method: call.method,
      url: call.url,
      originalUrl: call.url,
      // No content-length, so the router's body parsers leave the body below alone.
      headers: {},
      query: call.query ?? {},
      body: call.body,
      ip: '203.0.113.10',
      // express-rate-limit's trust-proxy validation reads app settings; give it an app with none.
      app: { get: () => undefined } as Application,
    };
    router(req as Request, res as Response, (err?: unknown) => {
      reject(err instanceof Error ? err : new Error('request fell through the router'));
    });
  });
}

/** Builds the router the way a freshly started server process does: with no registry left over. */
function startServer(config: OAuthProxyConfig): Router {
  ResetClientRegistry();
  return CreateOAuthProxyRouter(config);
}

async function register(router: Router): Promise<{ client_id: string; client_secret: string }> {
  const out = await dispatch(router, {
    method: 'POST',
    url: '/oauth/register',
    body: { redirect_uris: [CALLBACK], client_name: 'Claude', grant_types: ['authorization_code', 'refresh_token'] },
  });
  expect(out.statusCode).toBe(201);
  return JSON.parse(out.body);
}

/** An authorize request with an unsupported response type: it is redirected only once the client and its redirect URI are accepted. */
function authorize(router: Router, clientId: string): Promise<Outcome> {
  return dispatch(router, {
    method: 'GET',
    url: '/oauth/authorize',
    query: { client_id: clientId, redirect_uri: CALLBACK, response_type: 'token', state: 'xyz' },
  });
}

function refresh(router: Router, clientId: string, clientSecret: string): Promise<Outcome> {
  return dispatch(router, {
    method: 'POST',
    url: '/oauth/token',
    body: { grant_type: 'refresh_token', refresh_token: 'upstream-refresh-token', client_id: clientId, client_secret: clientSecret },
  });
}

describe('OAuth proxy client registration across a restart', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // The identity provider turns the made-up refresh token down. Reaching it at all means the
    // proxy accepted the client.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"invalid_grant"}', { status: 400 })));
  });

  afterEach(() => {
    ResetClientRegistry();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('REGRESSION: a client that registered before a restart can still start an authorization after it', async () => {
    const client = await register(startServer(signedConfig));

    const out = await authorize(startServer(signedConfig), client.client_id);

    expect(out.body).not.toContain('Unknown client_id');
    expect(out.statusCode).toBe(302);
    expect(out.redirectedTo).toContain(CALLBACK);
  });

  it('REGRESSION: a client that registered before a restart can still refresh its token after it', async () => {
    const client = await register(startServer(signedConfig));

    const out = await refresh(startServer(signedConfig), client.client_id, client.client_secret);

    // Past client authentication: the refusal is the identity provider's, about the refresh token.
    expect(JSON.parse(out.body).error).toBe('invalid_grant');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('still refuses a known client that presents the wrong secret', async () => {
    const client = await register(startServer(signedConfig));

    const out = await refresh(startServer(signedConfig), client.client_id, 'not-the-secret');

    expect(JSON.parse(out.body).error).toBe('invalid_client');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('REGRESSION: honors the configured client lifetime', async () => {
    vi.useFakeTimers();
    const oneHour: OAuthProxyConfig = { ...signedConfig, ClientTtlMs: 60 * 60 * 1000 };
    const router = startServer(oneHour);
    const client = await register(router);

    vi.advanceTimersByTime(61 * 60 * 1000);
    const out = await authorize(router, client.client_id);

    expect(out.statusCode).toBe(400);
    expect(out.body).toContain('Unknown client_id');
  });

  it('without a signing secret, keeps registrations in memory and forgets them on restart', async () => {
    const client = await register(startServer(unsignedConfig));

    const out = await authorize(startServer(unsignedConfig), client.client_id);

    expect(out.statusCode).toBe(400);
    expect(out.body).toContain('Unknown client_id');
  });

  it('shows the name a client registered on the login page, not its client ID', async () => {
    const router = startServer(signedConfig);
    const client = await register(router);

    const out = await dispatch(router, { method: 'GET', url: '/oauth/login', query: { client_id: client.client_id, redirect_uri: CALLBACK } });

    expect(out.body).toContain('<span class="client-name">Claude</span>');
  });

  it('shows the name a client registered on the consent page, not its client ID', async () => {
    const consentConfig: OAuthProxyConfig = { ...signedConfig, enableConsentScreen: true };
    const client = await register(startServer(consentConfig));
    const restartedRouter = startServer(consentConfig);
    const requestId = GetAuthorizationStateManager().CreateConsentRequest({
      user: { email: 'user@example.test', mjUserId: 'user-1' },
      upstreamProvider: 'test-idp',
      upstreamSub: 'sub-1',
      availableScopes: [],
      redirectUri: CALLBACK,
      clientId: client.client_id,
    });

    const out = await dispatch(restartedRouter, { method: 'GET', url: '/oauth/consent', query: { request_id: requestId } });

    expect(out.statusCode).toBe(200);
    expect(out.body).toContain('<strong>Claude</strong>');
    expect(out.body).not.toContain(client.client_id);
  });
});
