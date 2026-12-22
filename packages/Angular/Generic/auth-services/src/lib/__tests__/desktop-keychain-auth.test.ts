import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let injectedDesktopBridge: DesktopBridgeService;

vi.mock('@angular/core', () => ({
  Injectable: () => (target: unknown) => target,
  inject: (token: unknown) => {
    if (token === DesktopBridgeService) {
      return injectedDesktopBridge;
    }
    throw new Error(`Unexpected DI token: ${String(token)}`);
  },
}));

import { DesktopBridgeService } from '../desktop-bridge.service';
import {
  DESKTOP_BRIDGE_WINDOW_KEY,
  type DesktopBridgeAuthSession,
  type DesktopBridgeAuthSessionChangedEvent,
  type DesktopBridgePkceStartRequest,
  type DesktopBridgeUpdateSnapshot,
  type DesktopPreloadBridgeContract,
} from '../desktop-bridge.types';
import {
  DEFAULT_TOKEN_EXPIRY_SKEW_MS,
  DESKTOP_KEYCHAIN_PKCE_PROVIDER_TYPES,
  DesktopKeychainAuthService,
  ResolveDesktopAuthStrategy,
} from '../desktop-keychain-auth';

interface FakeDesktopBridgeHarness {
  readonly Bridge: DesktopPreloadBridgeContract;
  readonly StartedPkceRequests: DesktopBridgePkceStartRequest[];
  readonly GetStoredSession: () => DesktopBridgeAuthSession | null;
  readonly SetStoredSession: (session: DesktopBridgeAuthSession | null) => void;
  readonly EmitSessionChanged: (event: DesktopBridgeAuthSessionChangedEvent) => void;
}

function createFakeBridgeHarness(): FakeDesktopBridgeHarness {
  let storedSession: DesktopBridgeAuthSession | null = null;
  let sessionChangedListener: ((event: DesktopBridgeAuthSessionChangedEvent) => void) | null = null;
  const startedPkceRequests: DesktopBridgePkceStartRequest[] = [];

  const bridge: DesktopPreloadBridgeContract = Object.freeze({
    Platform: 'darwin',
    BridgeVersion: '1.0.0',
    AllowedChannels: Object.freeze([
      'mj:auth:get-session',
      'mj:auth:save-session',
      'mj:auth:clear-session',
      'mj:auth:start-pkce-login',
    ]),
    Auth: Object.freeze({
      GetSession: async () => storedSession,
      SaveSession: async (sessionPayload: DesktopBridgeAuthSession) => {
        storedSession = sessionPayload;
      },
      ClearSession: async () => {
        storedSession = null;
      },
      HasSession: async () => storedSession !== null,
      StartPkceLogin: async (request: DesktopBridgePkceStartRequest) => {
        startedPkceRequests.push({ ...request });
        return true;
      },
      OnSessionChanged: (listener: (event: DesktopBridgeAuthSessionChangedEvent) => void) => {
        sessionChangedListener = listener;
        return () => {
          sessionChangedListener = null;
        };
      },
    }),
    Updates: Object.freeze({
      GetSnapshot: async (): Promise<DesktopBridgeUpdateSnapshot> => ({
        status: 'idle',
        currentVersion: '6.3.0',
        platform: 'desktop',
      }),
      CheckForUpdates: async (): Promise<DesktopBridgeUpdateSnapshot> => ({
        status: 'idle',
        currentVersion: '6.3.0',
        platform: 'desktop',
      }),
      ApplyUpdate: async () => undefined,
      Subscribe: () => () => undefined,
    }),
    Notifications: Object.freeze({
      Show: async () => undefined,
      SetBadgeCount: async () => undefined,
      OnActionClicked: () => () => undefined,
    }),
    DeepLinks: Object.freeze({
      OpenExternal: async () => true,
      Subscribe: () => () => undefined,
    }),
    Shell: Object.freeze({
      Navigate: async () => undefined,
      TearOffDashboard: async () => undefined,
      OpenRecord: async () => undefined,
      PinDesktopWidget: async () => undefined,
      UnpinDesktopWidget: async () => undefined,
      EmitWidgetIntent: async () => undefined,
    }),
  });

  return {
    Bridge: bridge,
    StartedPkceRequests: startedPkceRequests,
    GetStoredSession: () => storedSession,
    SetStoredSession: (session: DesktopBridgeAuthSession | null) => {
      storedSession = session;
    },
    EmitSessionChanged: (event: DesktopBridgeAuthSessionChangedEvent) => {
      sessionChangedListener?.(event);
    },
  };
}

function createSampleSession(overrides: Partial<DesktopBridgeAuthSession> = {}): DesktopBridgeAuthSession {
  return {
    AccessToken: 'eyJhbGciOiJSUzI1NiJ9.payload.sig',
    RefreshToken: 'refresh-token-123',
    IdToken: 'id-token-456',
    ExpiresAtEpochMs: Date.now() + 10 * 60 * 1000,
    TokenType: 'Bearer',
    Scope: 'openid profile email',
    Provider: 'entra',
    ServerUrl: 'https://api.northstar.example/graphql',
    UserId: 'user-42',
    Email: 'alex@northstar.example',
    IssuedAtEpochMs: Date.now(),
    ...overrides,
  };
}

describe('ResolveDesktopAuthStrategy', () => {
  it('exposes the documented readonly set of OIDC/PKCE provider types', () => {
    expect(Array.from(DESKTOP_KEYCHAIN_PKCE_PROVIDER_TYPES).sort()).toEqual([
      'auth0',
      'entra',
      'msal',
      'oidc',
      'okta',
    ]);
  });

  it('always returns browser when not running in Electron regardless of provider type', () => {
    expect(ResolveDesktopAuthStrategy('auth0', false)).toBe('browser');
    expect(ResolveDesktopAuthStrategy('msal', false)).toBe('browser');
    expect(ResolveDesktopAuthStrategy('entra', false)).toBe('browser');
    expect(ResolveDesktopAuthStrategy('okta', false)).toBe('browser');
    expect(ResolveDesktopAuthStrategy('oidc', false)).toBe('browser');
    expect(ResolveDesktopAuthStrategy('magic-link', false)).toBe('browser');
    expect(ResolveDesktopAuthStrategy('workos', false)).toBe('browser');
    expect(ResolveDesktopAuthStrategy(null, false)).toBe('browser');
    expect(ResolveDesktopAuthStrategy(undefined, false)).toBe('browser');
  });

  it('classifies OIDC/PKCE providers as keychain-pkce in Electron with case and whitespace normalization', () => {
    expect(ResolveDesktopAuthStrategy('auth0', true)).toBe('keychain-pkce');
    expect(ResolveDesktopAuthStrategy('msal', true)).toBe('keychain-pkce');
    expect(ResolveDesktopAuthStrategy('entra', true)).toBe('keychain-pkce');
    expect(ResolveDesktopAuthStrategy('okta', true)).toBe('keychain-pkce');
    expect(ResolveDesktopAuthStrategy('oidc', true)).toBe('keychain-pkce');
    expect(ResolveDesktopAuthStrategy('  MSAL  ', true)).toBe('keychain-pkce');
    expect(ResolveDesktopAuthStrategy('Auth0', true)).toBe('keychain-pkce');
    expect(ResolveDesktopAuthStrategy('EnTrA', true)).toBe('keychain-pkce');
  });

  it('classifies non-OIDC and unspecified providers as session-partition in Electron', () => {
    expect(ResolveDesktopAuthStrategy('magic-link', true)).toBe('session-partition');
    expect(ResolveDesktopAuthStrategy('workos', true)).toBe('session-partition');
    expect(ResolveDesktopAuthStrategy('cognito', true)).toBe('session-partition');
    expect(ResolveDesktopAuthStrategy('saml', true)).toBe('session-partition');
    expect(ResolveDesktopAuthStrategy('local-dev', true)).toBe('session-partition');
    expect(ResolveDesktopAuthStrategy('', true)).toBe('session-partition');
    expect(ResolveDesktopAuthStrategy('   ', true)).toBe('session-partition');
    expect(ResolveDesktopAuthStrategy(null, true)).toBe('session-partition');
    expect(ResolveDesktopAuthStrategy(undefined, true)).toBe('session-partition');
  });
});

describe('DesktopKeychainAuthService', () => {
  let localStorageSpy: { setItem: ReturnType<typeof vi.fn>; getItem: ReturnType<typeof vi.fn>; removeItem: ReturnType<typeof vi.fn> };
  let sessionStorageSpy: { setItem: ReturnType<typeof vi.fn>; getItem: ReturnType<typeof vi.fn>; removeItem: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    (globalThis as Record<string, unknown>)['window'] = {
      location: { pathname: '/', search: '', origin: 'https://app.northstar.example' },
    };
    localStorageSpy = {
      setItem: vi.fn(),
      getItem: vi.fn().mockReturnValue(null),
      removeItem: vi.fn(),
    };
    sessionStorageSpy = {
      setItem: vi.fn(),
      getItem: vi.fn().mockReturnValue(null),
      removeItem: vi.fn(),
    };
    vi.stubGlobal('localStorage', localStorageSpy);
    vi.stubGlobal('sessionStorage', sessionStorageSpy);
    injectedDesktopBridge = new DesktopBridgeService();
  });

  afterEach(() => {
    injectedDesktopBridge.ngOnDestroy();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('web browser fallback (no Electron bridge)', () => {
    it('returns browser strategy and safe no-op/null fallbacks without touching WebStorage', async () => {
      const getSessionSpy = vi.spyOn(injectedDesktopBridge, 'GetAuthSession');
      const service = new DesktopKeychainAuthService();

      expect(service.GetAuthStrategy('auth0')).toBe('browser');
      expect(service.GetAuthStrategy('workos')).toBe('browser');
      expect(service.GetAuthStrategy()).toBe('browser');

      expect(await service.HydrateSession()).toBeNull();
      expect(getSessionSpy).not.toHaveBeenCalled();

      const session = createSampleSession();
      expect(await service.PersistSession(session)).toBe(false);
      expect(await service.ClearSession()).toBe(false);
      expect(
        await service.StartOidcPkceLogin({
          ClientId: 'client-web',
          ServerUrl: 'https://api.northstar.example/graphql',
          Provider: 'auth0',
        })
      ).toBe(false);

      const events: DesktopBridgeAuthSessionChangedEvent[] = [];
      const sub = service.SessionChanged$.subscribe((evt) => events.push(evt));
      expect(events).toEqual([]);
      sub.unsubscribe();

      expect(localStorageSpy.setItem).not.toHaveBeenCalled();
      expect(localStorageSpy.getItem).not.toHaveBeenCalled();
      expect(localStorageSpy.removeItem).not.toHaveBeenCalled();
      expect(sessionStorageSpy.setItem).not.toHaveBeenCalled();
      expect(sessionStorageSpy.getItem).not.toHaveBeenCalled();
      expect(sessionStorageSpy.removeItem).not.toHaveBeenCalled();
    });
  });

  describe('IsKeychainSessionFresh', () => {
    it('accepts a fresh token outside the default skew buffer and rejects tokens inside or past skew', () => {
      const service = new DesktopKeychainAuthService();
      const nowMs = 1_700_000_000_000;

      expect(DEFAULT_TOKEN_EXPIRY_SKEW_MS).toBe(60_000);

      // Strictly beyond now + 60s skew -> fresh
      const freshSession = createSampleSession({ ExpiresAtEpochMs: nowMs + DEFAULT_TOKEN_EXPIRY_SKEW_MS + 1 });
      expect(service.IsKeychainSessionFresh(freshSession, nowMs)).toBe(true);

      // Exact boundary now + 60s skew -> not fresh (fail-closed)
      const boundarySession = createSampleSession({ ExpiresAtEpochMs: nowMs + DEFAULT_TOKEN_EXPIRY_SKEW_MS });
      expect(service.IsKeychainSessionFresh(boundarySession, nowMs)).toBe(false);

      // Inside skew window (30s left) -> not fresh with default 60s skew, fresh with 10s skew
      const insideSkewSession = createSampleSession({ ExpiresAtEpochMs: nowMs + 30_000 });
      expect(service.IsKeychainSessionFresh(insideSkewSession, nowMs)).toBe(false);
      expect(service.IsKeychainSessionFresh(insideSkewSession, nowMs, 10_000)).toBe(true);

      // Already expired -> never fresh, even with negative skew
      const expiredSession = createSampleSession({ ExpiresAtEpochMs: nowMs - 1_000 });
      expect(service.IsKeychainSessionFresh(expiredSession, nowMs)).toBe(false);
      expect(service.IsKeychainSessionFresh(expiredSession, nowMs, 0)).toBe(false);
      expect(service.IsKeychainSessionFresh(expiredSession, nowMs, -120_000)).toBe(false);
    });

    it('rejects null sessions, empty access tokens, and missing or non-finite expiry timestamps', () => {
      const service = new DesktopKeychainAuthService();
      const nowMs = 1_700_000_000_000;

      expect(service.IsKeychainSessionFresh(null, nowMs)).toBe(false);
      expect(service.IsKeychainSessionFresh(createSampleSession({ AccessToken: '' }), nowMs)).toBe(false);
      expect(service.IsKeychainSessionFresh(createSampleSession({ AccessToken: '   ' }), nowMs)).toBe(false);
      expect(service.IsKeychainSessionFresh(createSampleSession({ ExpiresAtEpochMs: 0 }), nowMs)).toBe(false);
      expect(service.IsKeychainSessionFresh(createSampleSession({ ExpiresAtEpochMs: -500 }), nowMs)).toBe(false);
      expect(service.IsKeychainSessionFresh(createSampleSession({ ExpiresAtEpochMs: Number.NaN }), nowMs)).toBe(false);
      expect(service.IsKeychainSessionFresh(createSampleSession({ ExpiresAtEpochMs: Number.POSITIVE_INFINITY }), nowMs)).toBe(false);
      expect(service.IsKeychainSessionFresh(createSampleSession({ ExpiresAtEpochMs: Number.NEGATIVE_INFINITY }), nowMs)).toBe(false);

      // Missing ExpiresAtEpochMs at runtime (malformed bridge payload)
      const malformedSession: DesktopBridgeAuthSession = createSampleSession();
      Reflect.deleteProperty(malformedSession, 'ExpiresAtEpochMs');
      expect(service.IsKeychainSessionFresh(malformedSession, nowMs)).toBe(false);

      // Non-finite nowMs or skewMs fail closed
      const validSession = createSampleSession({ ExpiresAtEpochMs: nowMs + 300_000 });
      expect(service.IsKeychainSessionFresh(validSession, Number.NaN, 0)).toBe(false);
      expect(service.IsKeychainSessionFresh(validSession, nowMs, Number.NaN)).toBe(false);
      expect(service.IsKeychainSessionFresh(validSession, nowMs, Number.NEGATIVE_INFINITY)).toBe(false);
    });
  });

  describe('Electron keychain delegation', () => {
    let harness: FakeDesktopBridgeHarness;

    beforeEach(() => {
      harness = createFakeBridgeHarness();
      Reflect.set(window, DESKTOP_BRIDGE_WINDOW_KEY, harness.Bridge);
    });

    it('classifies OIDC/PKCE vs non-OIDC providers correctly via GetAuthStrategy', () => {
      const service = new DesktopKeychainAuthService();

      expect(service.GetAuthStrategy('auth0')).toBe('keychain-pkce');
      expect(service.GetAuthStrategy('msal')).toBe('keychain-pkce');
      expect(service.GetAuthStrategy('entra')).toBe('keychain-pkce');
      expect(service.GetAuthStrategy('okta')).toBe('keychain-pkce');
      expect(service.GetAuthStrategy('oidc')).toBe('keychain-pkce');

      expect(service.GetAuthStrategy('magic-link')).toBe('session-partition');
      expect(service.GetAuthStrategy('workos')).toBe('session-partition');
      expect(service.GetAuthStrategy('cognito')).toBe('session-partition');
      expect(service.GetAuthStrategy('custom-saml')).toBe('session-partition');
      expect(service.GetAuthStrategy(null)).toBe('session-partition');
    });

    it('hydrates a fresh session and returns null when empty, expired, or within MinSkewMs', async () => {
      const service = new DesktopKeychainAuthService();

      // Empty keychain -> null
      expect(await service.HydrateSession()).toBeNull();

      // Fresh session -> hydrated
      const freshSession = createSampleSession({ ExpiresAtEpochMs: Date.now() + 5 * 60 * 1000 });
      harness.SetStoredSession(freshSession);
      expect(await service.HydrateSession()).toEqual(freshSession);

      // Respects custom MinSkewMs option
      const nearlyExpiring = createSampleSession({ ExpiresAtEpochMs: Date.now() + 90_000 });
      harness.SetStoredSession(nearlyExpiring);
      expect(await service.HydrateSession({ MinSkewMs: 30_000 })).toEqual(nearlyExpiring);
      expect(await service.HydrateSession({ MinSkewMs: 120_000 })).toBeNull();

      // Expired session -> null
      const expiredSession = createSampleSession({ ExpiresAtEpochMs: Date.now() - 5_000 });
      harness.SetStoredSession(expiredSession);
      expect(await service.HydrateSession()).toBeNull();
    });

    it('delegates PersistSession and ClearSession to DesktopBridgeService without writing to WebStorage', async () => {
      const saveSpy = vi.spyOn(injectedDesktopBridge, 'SaveAuthSession');
      const clearSpy = vi.spyOn(injectedDesktopBridge, 'ClearAuthSession');
      const service = new DesktopKeychainAuthService();

      const session = createSampleSession({ Provider: 'auth0' });
      expect(await service.PersistSession(session)).toBe(true);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(saveSpy).toHaveBeenCalledWith(session);
      expect(harness.GetStoredSession()).toEqual(session);

      expect(await service.ClearSession()).toBe(true);
      expect(clearSpy).toHaveBeenCalledTimes(1);
      expect(harness.GetStoredSession()).toBeNull();

      expect(localStorageSpy.setItem).not.toHaveBeenCalled();
      expect(localStorageSpy.removeItem).not.toHaveBeenCalled();
      expect(sessionStorageSpy.setItem).not.toHaveBeenCalled();
      expect(sessionStorageSpy.removeItem).not.toHaveBeenCalled();
    });

    it('delegates StartOidcPkceLogin and forwards SessionChanged$ events from DesktopBridgeService', async () => {
      const pkceSpy = vi.spyOn(injectedDesktopBridge, 'StartPkceLogin');
      const service = new DesktopKeychainAuthService();

      const request: DesktopBridgePkceStartRequest = {
        ClientId: 'desktop-client-id',
        ServerUrl: 'https://api.northstar.example/graphql',
        Provider: 'entra',
        Issuer: 'https://login.microsoftonline.com/tenant-123/v2.0',
        Scope: 'openid profile email offline_access',
      };

      expect(await service.StartOidcPkceLogin(request)).toBe(true);
      expect(pkceSpy).toHaveBeenCalledTimes(1);
      expect(pkceSpy).toHaveBeenCalledWith(request);
      expect(harness.StartedPkceRequests).toEqual([request]);

      const received: DesktopBridgeAuthSessionChangedEvent[] = [];
      const sub = service.SessionChanged$.subscribe((evt) => received.push(evt));
      harness.EmitSessionChanged({
        Authenticated: true,
        ServerUrl: 'https://api.northstar.example/graphql',
        Provider: 'entra',
      });
      harness.EmitSessionChanged({
        Authenticated: false,
        Error: 'cancelled',
      });
      sub.unsubscribe();

      expect(received).toEqual([
        {
          Authenticated: true,
          ServerUrl: 'https://api.northstar.example/graphql',
          Provider: 'entra',
        },
        {
          Authenticated: false,
          Error: 'cancelled',
        },
      ]);
    });
  });
});
