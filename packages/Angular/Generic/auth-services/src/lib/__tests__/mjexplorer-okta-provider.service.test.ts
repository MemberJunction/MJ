import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { firstValueFrom } from 'rxjs';

type AuthStateListener = (state: { isAuthenticated?: boolean; idToken?: { idToken: string; expiresAt?: number; scopes?: string[]; claims: Record<string, unknown> } }) => void;

const oktaMock = vi.hoisted(() => {
  const listeners: AuthStateListener[] = [];
  const instance = {
    isLoginRedirect: vi.fn(() => false),
    handleRedirect: vi.fn(async () => undefined),
    isAuthenticated: vi.fn(async () => false),
    signInWithRedirect: vi.fn(async () => undefined),
    signOut: vi.fn(async () => undefined),
    getUser: vi.fn(async () => null),
    authStateManager: {
      subscribe: vi.fn((cb: AuthStateListener) => {
        listeners.push(cb);
      }),
      getAuthState: vi.fn(async () => ({ isAuthenticated: false })),
      updateAuthState: vi.fn(async (): Promise<unknown> => ({ isAuthenticated: false })),
    },
    tokenManager: {
      get: vi.fn(async (_key: string): Promise<unknown> => null),
      setTokens: vi.fn(),
      clear: vi.fn(async () => undefined),
    },
    token: {
      renewTokens: vi.fn(async () => ({})),
    },
  };

  class MockOktaAuth {
    constructor() {
      return instance;
    }
  }

  return { instance, listeners, MockOktaAuth };
});

vi.mock('@okta/okta-auth-js', () => ({
  default: oktaMock.MockOktaAuth,
}));

vi.mock('@angular/core', () => ({
  Injectable: () => (target: unknown) => target,
  Inject: () => () => undefined,
}));

vi.mock('@memberjunction/global', () => ({
  RegisterClass: () => (target: unknown) => target,
}));

vi.mock('@memberjunction/core', () => ({
  AuthProviderConfig: class {},
  Metadata: { Provider: {} },
}));

vi.mock('@memberjunction/realtime-runtime', () => ({
  ReleaseRecordingShardsAtLogout: async () => ({ Delivered: 0, TimedOut: false }),
}));

async function importProvider() {
  const mod = await import('../providers/mjexplorer-okta-provider.service');
  return mod.MJOktaProvider;
}

describe('MJOktaProvider redirect deduplication and token refresh state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    oktaMock.listeners.length = 0;
    oktaMock.instance.isLoginRedirect.mockReturnValue(false);
    oktaMock.instance.handleRedirect.mockResolvedValue(undefined);
    oktaMock.instance.isAuthenticated.mockResolvedValue(false);
    oktaMock.instance.authStateManager.getAuthState.mockResolvedValue({ isAuthenticated: false });
    oktaMock.instance.tokenManager.get.mockResolvedValue(null);
    oktaMock.instance.token.renewTokens.mockResolvedValue({});

    (global as Record<string, unknown>).window = {
      location: {
        pathname: '/callback',
        search: '?code=pkce-code-1&state=state-1',
        origin: 'http://localhost:4202',
        href: 'http://localhost:4202/callback?code=pkce-code-1&state=state-1',
      },
      history: { replaceState: vi.fn() },
    };
    (global as Record<string, unknown>).document = { title: 'Test' };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('exchanges the OAuth redirect code only once when initialize() and handleCallback() overlap and does not schedule a hard reload', async () => {
    vi.useFakeTimers();
    const MJOktaProvider = await importProvider();

    let resolveRedirect!: () => void;
    const redirectPending = new Promise<void>((resolve) => {
      resolveRedirect = resolve;
    });

    let redirectStillInUrl = true;
    oktaMock.instance.isLoginRedirect.mockImplementation(() => redirectStillInUrl);
    oktaMock.instance.handleRedirect.mockImplementation(async () => {
      await redirectPending;
      redirectStillInUrl = false;
    });
    oktaMock.instance.authStateManager.getAuthState.mockResolvedValue({ isAuthenticated: true });
    oktaMock.instance.tokenManager.get.mockResolvedValue({
      idToken: 'okta-id-token-1',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      scopes: ['openid', 'profile', 'email'],
      claims: { sub: 'okta-user-a', email: 'user-a@example.com', name: 'User A' },
    });

    const provider = new MJOktaProvider({
      clientId: 'client-1',
      domain: 'example.okta.com',
      issuer: 'https://example.okta.com/oauth2/default',
    });

    const initPromise = provider.initialize();
    const callbackPromise = provider.handleCallback();

    resolveRedirect();
    await Promise.all([initPromise, callbackPromise]);

    // Advance timers to verify handleCallback does not issue an unguarded window.location.href reload
    await vi.advanceTimersByTimeAsync(200);

    expect(oktaMock.instance.handleRedirect).toHaveBeenCalledTimes(1);
    expect(await firstValueFrom(provider.isAuthenticated())).toBe(true);
    expect((await firstValueFrom(provider.getUserInfo()))?.email).toBe('user-a@example.com');
    expect((global as unknown as { window: { location: { href: string } } }).window.location.href)
      .toBe('http://localhost:4202/callback?code=pkce-code-1&state=state-1');
  });

  it('coalesces concurrent refreshToken() calls and preserves auth state during intermediate authStateManager emissions', async () => {
    const MJOktaProvider = await importProvider();
    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    const currentIdToken = {
      idToken: 'id-token-v1',
      expiresAt: futureExp,
      scopes: ['openid', 'profile', 'email'],
      claims: { sub: 'okta-user-a', email: 'user-a@example.com', name: 'User A' },
    };
    const renewedIdToken = {
      idToken: 'id-token-v2',
      expiresAt: futureExp + 3600,
      scopes: ['openid', 'profile', 'email'],
      claims: { sub: 'okta-user-a', email: 'user-a@example.com', name: 'User A' },
    };

    oktaMock.instance.isAuthenticated.mockResolvedValue(true);
    oktaMock.instance.tokenManager.get.mockImplementation(async (key: string) => {
      if (key === 'idToken') return currentIdToken;
      if (key === 'accessToken') return { accessToken: 'access-token-v1' };
      return null;
    });

    let resolveRenew!: (tokens: { idToken: typeof renewedIdToken; accessToken: { accessToken: string } }) => void;
    let renewCalls = 0;
    oktaMock.instance.token.renewTokens.mockImplementation(() => {
      renewCalls++;
      return new Promise((resolve) => {
        if (renewCalls === 1) {
          resolveRenew = resolve;
        } else {
          // If a second uncoalesced renewal starts, leave it pending longer than the first
          setTimeout(() => resolve({ idToken: renewedIdToken, accessToken: { accessToken: 'access-token-v2' } }), 500);
        }
      });
    });

    const provider = new MJOktaProvider({
      clientId: 'client-1',
      domain: 'example.okta.com',
      issuer: 'https://example.okta.com/oauth2/default',
    });

    // Establish initial authenticated state via authStateManager
    oktaMock.listeners[0]({ isAuthenticated: true, idToken: currentIdToken });
    expect(await firstValueFrom(provider.isAuthenticated())).toBe(true);
    expect((await firstValueFrom(provider.getUserInfo()))?.email).toBe('user-a@example.com');

    const observedAuthStates: boolean[] = [];
    const observedUsers: Array<string | null> = [];
    const authSub = provider.isAuthenticated().subscribe((v) => observedAuthStates.push(v));
    const userSub = provider.getUserInfo().subscribe((u) => observedUsers.push(u?.email ?? null));

    const refresh1 = provider.refreshToken();
    const refresh2 = provider.refreshToken();

    await vi.waitFor(() => {
      expect(oktaMock.instance.token.renewTokens).toHaveBeenCalledTimes(1);
    });

    // Simulate intermediate Okta authStateManager emission during token renewal
    oktaMock.listeners[0]({ isAuthenticated: false, idToken: undefined });

    oktaMock.instance.authStateManager.updateAuthState.mockResolvedValue({ isAuthenticated: true, idToken: renewedIdToken });
    resolveRenew({ idToken: renewedIdToken, accessToken: { accessToken: 'access-token-v2' } });
    const [token1, token2] = await Promise.all([refresh1, refresh2]);

    authSub.unsubscribe();
    userSub.unsubscribe();

    expect(oktaMock.instance.token.renewTokens).toHaveBeenCalledTimes(1);
    expect(token1.idToken).toBe('id-token-v2');
    expect(token2.idToken).toBe('id-token-v2');
    // Neither auth state nor user info should have dropped to false/null during renewal
    expect(observedAuthStates).not.toContain(false);
    expect(observedUsers).not.toContain(null);
  });

  it('login() starts a new sign-in after an earlier redirect was handled on the same page', async () => {
    const MJOktaProvider = await importProvider();
    let inUrl = true;
    oktaMock.instance.isLoginRedirect.mockImplementation(() => inUrl);
    oktaMock.instance.handleRedirect.mockImplementation(async () => { inUrl = false; return undefined; });
    const provider = new MJOktaProvider({ clientId: 'client-1', domain: 'example.okta.com', issuer: 'https://example.okta.com/oauth2/default' });
    await provider.initialize();
    await firstValueFrom(provider.login(), { defaultValue: undefined });
    expect(oktaMock.instance.signInWithRedirect).toHaveBeenCalledTimes(1);
  });
});
