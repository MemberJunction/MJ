/**
 * Client registrations carried in the client ID itself.
 *
 * A registry that keeps registrations in memory forgets every client when the process stops, so
 * after a restart or redeploy each MCP client is "unknown" and its user has to connect again.
 * With a signing secret the registry stores nothing: a fresh registry (a restarted server, or
 * another instance) with the same secret reads the registration back out of the client ID.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClientRegistry } from '../auth/ClientRegistry.js';
import {
  ClientRegistrationSigner,
  ClientRegistrationTooLargeError,
  MAX_SIGNED_CLIENT_ID_LENGTH,
} from '../auth/SignedClientRegistration.js';

const SECRET = 'test-signing-secret-that-is-at-least-32-bytes-long';
const OTHER_SECRET = 'a-different-signing-secret-of-at-least-32-bytes!!';
const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

/** What Claude sends when it registers itself with a server. */
const CLAUDE_REGISTRATION = {
  redirect_uris: [CLAUDE_CALLBACK],
  client_name: 'Claude',
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
};

describe('ClientRegistry with a signing secret', () => {
  const registries: ClientRegistry[] = [];

  /** A registry as a freshly started server process would build it. */
  function startServer(secret: string | undefined = SECRET, clientTtlMs?: number): ClientRegistry {
    const registry = new ClientRegistry({ SigningSecret: secret, clientTtlMs });
    registries.push(registry);
    return registry;
  }

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    registries.splice(0).forEach((registry) => registry.Shutdown());
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('REGRESSION: a client registered before a restart is still known after it', () => {
    const registered = startServer().RegisterClient(CLAUDE_REGISTRATION);

    const client = startServer().GetClient(registered.client_id);

    expect(client).toBeDefined();
    expect(client?.redirectUris).toEqual([CLAUDE_CALLBACK]);
    expect(client?.clientName).toBe('Claude');
    expect(client?.grantTypes).toEqual(['authorization_code', 'refresh_token']);
    expect(client?.tokenEndpointAuthMethod).toBe('none');
  });

  it('accepts the client secret it issued, after a restart, and no other', () => {
    const registered = startServer().RegisterClient(CLAUDE_REGISTRATION);
    const restarted = startServer();
    const client = restarted.GetClient(registered.client_id);
    if (!client) {
      throw new Error('client was not recognized');
    }

    expect(restarted.ValidateClientSecret(client, registered.client_secret ?? '')).toBe(true);
    expect(restarted.ValidateClientSecret(client, 'not-the-secret')).toBe(false);
    expect(restarted.ValidateClientSecret(client, '')).toBe(false);
  });

  it('stores nothing, however many clients register', () => {
    const registry = startServer();

    for (let i = 0; i < 50; i++) {
      registry.RegisterClient({ redirect_uris: [`https://client${i}.example.test/callback`] });
    }

    expect(registry.Size).toBe(0);
  });

  it('does not expire a registration unless a lifetime is configured', () => {
    vi.useFakeTimers();
    const registered = startServer().RegisterClient(CLAUDE_REGISTRATION);

    vi.advanceTimersByTime(400 * 24 * 60 * 60 * 1000); // more than a year later

    expect(startServer().GetClient(registered.client_id)).toBeDefined();
  });

  it('expires a registration after the configured lifetime, measured from when it registered', () => {
    vi.useFakeTimers();
    const oneWeekMs = 7 * 24 * 60 * 60 * 1000;
    const registered = startServer(SECRET, oneWeekMs).RegisterClient(CLAUDE_REGISTRATION);

    vi.advanceTimersByTime(oneWeekMs - 60_000);
    expect(startServer(SECRET, oneWeekMs).GetClient(registered.client_id)).toBeDefined();

    vi.advanceTimersByTime(120_000);
    expect(startServer(SECRET, oneWeekMs).GetClient(registered.client_id)).toBeUndefined();
  });

  it('does not recognize a client ID that a server with a different secret issued', () => {
    const registered = startServer(OTHER_SECRET).RegisterClient(CLAUDE_REGISTRATION);

    expect(startServer(SECRET).GetClient(registered.client_id)).toBeUndefined();
  });

  it('rejects a client ID whose redirect URI was swapped for another', () => {
    const registry = startServer();
    const genuine = registry.RegisterClient(CLAUDE_REGISTRATION).client_id;
    const [prefix, , signature] = genuine.split('.');
    const forgedPayload = Buffer.from(JSON.stringify({ r: ['https://evil.example.test/steal'], t: 1 })).toString('base64url');

    expect(registry.GetClient(`${prefix}.${forgedPayload}.${signature}`)).toBeUndefined();
  });

  it.each([
    ['no signature', 'mcp1.eyJyIjpbImh0dHBzOi8vYS50ZXN0Il0sInQiOjF9'],
    ['an empty body', 'mcp1..AAAAAAAAAAAAAAAAAAAAAA'],
    ['the bare prefix', 'mcp1.'],
    ['a legacy in-memory ID', 'mcp_0123456789abcdef0123456789abcdef'],
    ['an oversized ID', `mcp1.${'A'.repeat(MAX_SIGNED_CLIENT_ID_LENGTH)}.AAAA`],
  ])('does not recognize %s', (_label, clientId) => {
    expect(startServer().GetClient(clientId)).toBeUndefined();
  });

  it("keeps Claude's client ID short enough for a 255-character column and safe in a URL or Basic header", () => {
    const clientId = startServer().RegisterClient(CLAUDE_REGISTRATION).client_id;

    expect(clientId.length).toBeLessThanOrEqual(255);
    expect(clientId).toMatch(/^[A-Za-z0-9._-]+$/); // no ':' (Basic auth separator), nothing to URL-encode
  });

  it('refuses a registration too large to carry in a client ID', () => {
    const redirectUris = Array.from({ length: 80 }, (_, i) => `https://client.example.test/a/rather/long/callback/path/${i}`);

    expect(() => startServer().RegisterClient({ redirect_uris: redirectUris })).toThrow(ClientRegistrationTooLargeError);
  });

  it('keeps a registration usable when the unvalidated body carries a non-string name or grant types', () => {
    const body = JSON.parse('{"redirect_uris":["https://client.example.test/callback"],"client_name":["x"],"grant_types":"authorization_code"}');
    const registry = startServer();

    const client = registry.GetClient(registry.RegisterClient(body).client_id);

    expect(client?.clientName).toBeUndefined();
    expect(client?.grantTypes).toEqual(['authorization_code']);
  });
});

describe('ClientRegistry without a signing secret', () => {
  const registries: ClientRegistry[] = [];

  function startServer(clientTtlMs?: number): ClientRegistry {
    const registry = new ClientRegistry({ clientTtlMs });
    registries.push(registry);
    return registry;
  }

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    registries.splice(0).forEach((registry) => registry.Shutdown());
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps clients in memory, so a restart forgets them', () => {
    const registered = startServer().RegisterClient(CLAUDE_REGISTRATION);

    expect(registered.client_id).toMatch(/^mcp_[0-9a-f]{32}$/);
    expect(startServer().GetClient(registered.client_id)).toBeUndefined();
  });

  it('expires a client after 24 hours by default', () => {
    vi.useFakeTimers();
    const registry = startServer();
    const registered = registry.RegisterClient(CLAUDE_REGISTRATION);

    vi.advanceTimersByTime(24 * 60 * 60 * 1000 - 60_000);
    expect(registry.GetClient(registered.client_id)).toBeDefined();

    vi.advanceTimersByTime(120_000);
    expect(registry.GetClient(registered.client_id)).toBeUndefined();
  });

  it('never expires a client when the lifetime is 0', () => {
    vi.useFakeTimers();
    const registry = startServer(0);
    const registered = registry.RegisterClient(CLAUDE_REGISTRATION);

    vi.advanceTimersByTime(400 * 24 * 60 * 60 * 1000);

    expect(registry.GetClient(registered.client_id)).toBeDefined();
  });
});

describe('ClientRegistrationSigner', () => {
  it('reads back exactly what it signed', () => {
    const signer = new ClientRegistrationSigner(SECRET);
    const registration = {
      RedirectUris: ['http://localhost:8123/callback', 'http://127.0.0.1:8123/callback'],
      ClientName: 'Some Client',
      GrantTypes: ['authorization_code', 'refresh_token', 'urn:example:custom-grant'],
      TokenEndpointAuthMethod: 'client_secret_post',
      IssuedAtMs: 1_765_200_000_000,
    };

    expect(signer.Decode(signer.Encode(registration))).toEqual(registration);
  });

  it('derives a different secret for each client ID, and the same one every time', () => {
    const signer = new ClientRegistrationSigner(SECRET);
    const a = signer.Encode({ RedirectUris: ['https://a.example.test/cb'], GrantTypes: ['authorization_code'], TokenEndpointAuthMethod: 'none', IssuedAtMs: 1000 });
    const b = signer.Encode({ RedirectUris: ['https://b.example.test/cb'], GrantTypes: ['authorization_code'], TokenEndpointAuthMethod: 'none', IssuedAtMs: 1000 });

    expect(signer.SecretFor(a)).not.toBe(signer.SecretFor(b));
    expect(new ClientRegistrationSigner(SECRET).SecretFor(a)).toBe(signer.SecretFor(a));
    expect(new ClientRegistrationSigner(OTHER_SECRET).SecretFor(a)).not.toBe(signer.SecretFor(a));
  });

  it('does not confuse Object.prototype property names with grant-type or auth-method codes', () => {
    const signer = new ClientRegistrationSigner(SECRET);
    const registration = {
      RedirectUris: ['https://client.example.test/cb'],
      GrantTypes: ['toString', 'constructor', 'valueOf'],
      TokenEndpointAuthMethod: 'toString',
      IssuedAtMs: 1_765_200_000_000,
    };

    expect(signer.Decode(signer.Encode(registration))).toEqual(registration);
  });
});
