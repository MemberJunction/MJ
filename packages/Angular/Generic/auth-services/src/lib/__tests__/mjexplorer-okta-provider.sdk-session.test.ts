import { describe, it, expect, vi } from 'vitest';
import { firstValueFrom } from 'rxjs';
import type { OktaAuth } from '@okta/okta-auth-js';

vi.mock('@angular/core', () => ({
  Injectable: () => (target: unknown) => target,
  Inject: () => () => undefined,
}));
vi.mock('@memberjunction/global', () => ({ RegisterClass: () => (target: unknown) => target }));
vi.mock('@memberjunction/core', () => ({ AuthProviderConfig: class {}, Metadata: { Provider: {} } }));
vi.mock('@memberjunction/realtime-runtime', () => ({
  ReleaseRecordingShardsAtLogout: async () => ({ Delivered: 0, TimedOut: false }),
}));

describe('MJOktaProvider with the real okta-auth-js SDK', () => {
  it('is signed out after a refresh finds expired tokens and the Okta session is gone', async () => {
    (globalThis as Record<string, unknown>).window = { location: { origin: 'http://localhost:4202', search: '', pathname: '/', hostname: 'localhost' }, addEventListener: () => undefined, removeEventListener: () => undefined };
    const { MJOktaProvider } = await import('../providers/mjexplorer-okta-provider.service');
    const issuer = 'https://example.okta.com/oauth2/default';
    const provider = new MJOktaProvider({
      clientId: 'client-1', issuer, tokenManager: { storage: 'memory' },
    } as ConstructorParameters<typeof MJOktaProvider>[0]);
    const sdk = (provider as unknown as { oktaAuth: OktaAuth }).oktaAuth;
    const now = Math.floor(Date.now() / 1000);
    const common = { scopes: ['openid'], authorizeUrl: 'u', expiresAt: now + 600 };
    sdk.tokenManager.setTokens({
      idToken: { ...common, idToken: 'id', issuer, clientId: 'client-1', claims: { sub: 'a', email: 'user-a@example.com' } },
      accessToken: { ...common, accessToken: 'at', tokenType: 'Bearer', userinfoUrl: 'u', claims: { sub: 'a' } },
    } as unknown as Parameters<typeof sdk.tokenManager.setTokens>[0]);
    await vi.waitFor(async () => expect(await firstValueFrom(provider.isAuthenticated())).toBe(true));
    sdk.token.renewTokens = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      throw new Error('login_required');
    }) as unknown as typeof sdk.token.renewTokens;
    const realNow = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 3_600_000);
    await provider.refreshToken().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 300));
    expect(sdk.tokenManager.getTokensSync().idToken).toBeUndefined();
    expect(await firstValueFrom(provider.isAuthenticated())).toBe(false);
  });
});
