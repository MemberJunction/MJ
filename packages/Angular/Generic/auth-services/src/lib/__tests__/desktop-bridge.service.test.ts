import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { firstValueFrom } from 'rxjs';

vi.mock('@angular/core', () => ({
  Injectable: () => (target: unknown) => target,
  Inject: () => () => {},
  Optional: () => () => {},
}));

vi.mock('@memberjunction/global', () => ({
  RegisterClass: () => (target: unknown) => target,
}));

vi.mock('@memberjunction/core', () => ({
  AuthProviderConfig: class {},
  Metadata: { Provider: null },
}));

vi.mock('@memberjunction/realtime-runtime', () => ({
  ReleaseRecordingShardsAtLogout: async () => ({ Delivered: 0, TimedOut: false }),
}));

import { DesktopBridgeService } from '../desktop-bridge.service';
import {
  DESKTOP_BRIDGE_WINDOW_KEY,
  DetectDesktopBridge,
  type DesktopBridgeAuthSession,
  type DesktopBridgeAuthSessionChangedEvent,
  type DesktopBridgePkceStartRequest,
  type DesktopBridgeUpdateSnapshot,
  type DesktopPreloadBridgeContract,
} from '../desktop-bridge.types';
import { MJLocalDevProvider } from '../providers/mjexplorer-local-dev-provider.service';

function buildMockJwt(claims: Record<string, unknown>): string {
  const header = btoa(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = btoa(JSON.stringify(claims))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `${header}.${payload}.sig`;
}

function createFakeBridge() {
  let storedSession: DesktopBridgeAuthSession | null = null;
  let deepLinkListener: ((url: string) => void) | null = null;
  let authSessionChangedListener: ((evt: { Authenticated: boolean; ServerUrl?: string; Provider?: 'auth0' | 'entra' | 'oidc'; Error?: string }) => void) | null = null;
  let navigateListener: ((payload: Record<string, string | number | boolean | null | undefined>) => void) | null = null;
  const startedPkceRequests: Array<Record<string, unknown>> = [];
  const openedExternal: string[] = [];
  const tornOffDashboards: string[] = [];

  const bridge: DesktopPreloadBridgeContract = Object.freeze({
    Platform: 'darwin',
    BridgeVersion: '1.0.0',
    AllowedChannels: Object.freeze(['mj:auth:get-session', 'mj:auth:save-session', 'mj:auth:start-pkce-login']),
    Auth: Object.freeze({
      GetSession: async () => storedSession,
      SaveSession: async (session: DesktopBridgeAuthSession) => {
        storedSession = session;
      },
      ClearSession: async () => {
        storedSession = null;
      },
      HasSession: async () => storedSession !== null,
      StartPkceLogin: async (req: DesktopBridgePkceStartRequest) => {
        startedPkceRequests.push({ ...req });
        return true;
      },
      OnSessionChanged: (listener: (event: DesktopBridgeAuthSessionChangedEvent) => void) => {
        authSessionChangedListener = listener;
        return () => {
          authSessionChangedListener = null;
        };
      },
    }),
    Updates: Object.freeze({
      GetSnapshot: async (): Promise<DesktopBridgeUpdateSnapshot> => ({ status: 'idle', currentVersion: '6.3.0-edge.5', platform: 'desktop' }),
      CheckForUpdates: async (): Promise<DesktopBridgeUpdateSnapshot> => ({ status: 'idle', currentVersion: '6.3.0-edge.5', platform: 'desktop' }),
      ApplyUpdate: async () => undefined,
      Subscribe: () => () => undefined,
    }),
    Notifications: Object.freeze({
      Show: async () => undefined,
      SetBadgeCount: async () => undefined,
      OnActionClicked: () => () => undefined,
    }),
    DeepLinks: Object.freeze({
      OpenExternal: async (url: string) => {
        openedExternal.push(url);
        return true;
      },
      Subscribe: (listener: (url: string) => void) => {
        deepLinkListener = listener;
        return () => {
          deepLinkListener = null;
        };
      },
    }),
    Shell: Object.freeze({
      Navigate: async () => undefined,
      TearOffDashboard: async (dashboardId: string) => {
        tornOffDashboards.push(dashboardId);
      },
      OpenRecord: async () => undefined,
      PinDesktopWidget: async () => undefined,
      UnpinDesktopWidget: async () => undefined,
      EmitWidgetIntent: async () => undefined,
      OnNavigate: (listener: (payload: Record<string, string | number | boolean | null | undefined>) => void) => {
        navigateListener = listener;
        return () => {
          navigateListener = null;
        };
      },
    }),
  });

  return {
    bridge,
    getStoredSession: () => storedSession,
    startedPkceRequests,
    openedExternal,
    tornOffDashboards,
    emitDeepLink: (url: string) => deepLinkListener?.(url),
    emitAuthSessionChanged: (evt: { Authenticated: boolean; ServerUrl?: string; Provider?: 'auth0' | 'entra' | 'oidc'; Error?: string }) =>
      authSessionChangedListener?.(evt),
    emitNavigate: (payload: Record<string, string | number | boolean | null | undefined>) =>
      navigateListener?.(payload),
  };
}

describe('DesktopBridgeService & MJAuthBase safeStorage delegation', () => {
  let sessionStorageMap: Map<string, string>;

  beforeEach(() => {
    sessionStorageMap = new Map();
    (globalThis as Record<string, unknown>)['window'] = {
      location: { pathname: '/', search: '', origin: 'app://mj-shell' },
    };
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => sessionStorageMap.get(key) ?? null,
      setItem: (key: string, value: string) => sessionStorageMap.set(key, value),
      removeItem: (key: string) => sessionStorageMap.delete(key),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('gracefully detects standard browser environment when window.mjDesktopBridge is absent', async () => {
    expect(DetectDesktopBridge()).toBeNull();
    const service = new DesktopBridgeService();
    expect(service.IsElectron).toBe(false);
    expect(service.Platform).toBeNull();
    expect(await service.GetAuthSession()).toBeNull();
    expect(await service.HasAuthSession()).toBe(false);
    expect(await service.TearOffDashboard('dash-1')).toBe(false);
    expect(await service.OpenExternalUrl('https://docs.memberjunction.org')).toBe(false);
    service.ngOnDestroy();
  });

  it('detects frozen window.mjDesktopBridge, delegates safeStorage auth & deep links', async () => {
    const fake = createFakeBridge();
    Reflect.set(window, DESKTOP_BRIDGE_WINDOW_KEY, fake.bridge);

    const service = new DesktopBridgeService();
    expect(service.IsElectron).toBe(true);
    expect(service.Platform).toBe('darwin');
    expect(service.BridgeVersion).toBe('1.0.0');

    const receivedUrls: string[] = [];
    const sub = service.DeepLink$.subscribe((url) => receivedUrls.push(url));
    fake.emitDeepLink('mj://dashboard/ops-main');
    expect(receivedUrls).toEqual(['mj://dashboard/ops-main']);
    sub.unsubscribe();

    expect(await service.TearOffDashboard('ops-main')).toBe(true);
    expect(fake.tornOffDashboards).toEqual(['ops-main']);
    expect(await service.OpenExternalUrl('https://memberjunction.org')).toBe(true);
    expect(fake.openedExternal).toEqual(['https://memberjunction.org']);

    // P1-2: StartPkceLogin & AuthSessionChanged$
    expect(
      await service.StartPkceLogin({
        ClientId: 'client-1',
        ServerUrl: 'https://api.northstar.example/graphql',
        Provider: 'entra',
        Issuer: 'https://login.microsoftonline.com/tenant/v2.0',
      })
    ).toBe(true);
    expect(fake.startedPkceRequests).toHaveLength(1);

    const authUpdates: Array<{ Authenticated: boolean; ServerUrl?: string }> = [];
    const authSub = service.AuthSessionChanged$.subscribe((evt) => authUpdates.push(evt));
    fake.emitAuthSessionChanged({ Authenticated: true, ServerUrl: 'https://api.northstar.example/graphql', Provider: 'entra' });
    expect(authUpdates).toEqual([{ Authenticated: true, ServerUrl: 'https://api.northstar.example/graphql', Provider: 'entra' }]);
    authSub.unsubscribe();

    const navEvents: Array<Record<string, unknown>> = [];
    const navSub = service.Navigate$.subscribe((evt) => navEvents.push({ ...evt }));
    fake.emitNavigate({
      Route: 'chat',
      VoiceSessionActive: true,
      PromptText: 'Summarize Q4 pipeline health',
      AgentId: 'agent-ops',
      AgentName: 'Northstar Ops',
    });
    expect(navEvents).toEqual([
      {
        Route: 'chat',
        ChatConversationId: undefined,
        DashboardId: undefined,
        EntityName: undefined,
        RecordKey: undefined,
        ApprovalId: undefined,
        AppSlug: undefined,
        VoiceSessionActive: true,
        PromptText: 'Summarize Q4 pipeline health',
        AgentId: 'agent-ops',
        AgentName: 'Northstar Ops',
      },
    ]);
    navSub.unsubscribe();

    service.ngOnDestroy();
  });

  it('delegates MJLocalDevProvider token storage to Electron safeStorage with zero plaintext sessionStorage writes', async () => {
    const fake = createFakeBridge();
    Reflect.set(window, DESKTOP_BRIDGE_WINDOW_KEY, fake.bridge);

    const exp = Math.floor(Date.now() / 1000) + 3600;
    const mockToken = buildMockJwt({
      sub: 'desktop-dev|u-42',
      email: 'alex.rivera@northstar-demo.example',
      name: 'Alex Rivera',
      exp,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ success: true, token: mockToken }),
      })
    );

    const provider = new MJLocalDevProvider({ graphqlUri: 'http://localhost:4000/graphql' });
    await provider.initialize();

    expect(await firstValueFrom(provider.isAuthenticated())).toBe(true);
    expect(fake.getStoredSession()?.AccessToken).toBe(mockToken);
    expect(fake.getStoredSession()?.Email).toBe('alex.rivera@northstar-demo.example');
    expect(fake.getStoredSession()?.ServerUrl).toBe('http://localhost:4000/graphql');
    expect(sessionStorageMap.size).toBe(0);

    // Clear session delegates to Electron safeStorage
    vi.stubGlobal('localStorage', { length: 0, key: () => null, removeItem: () => undefined });
    vi.stubGlobal('indexedDB', {
      deleteDatabase: () => {
        const req: { onsuccess?: () => void } = {};
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    });
    await provider.logout();
    expect(fake.getStoredSession()).toBeNull();
    expect(await firstValueFrom(provider.isAuthenticated())).toBe(false);
  });
});
