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
  type DesktopCompanionSummaryPayload,
  type DesktopConnectWorkspaceResult,
  type DesktopMiniBarStatePatch,
  type DesktopPreloadBridgeContract,
  type DesktopShellHandshakeInfo,
  type DesktopShellHandshakeResponse,
  type DesktopShellMenuAction,
  type DesktopTitleBarOverlayTheme,
  type DesktopWorkspaceSummary,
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
    expect(await service.ConnectWorkspace('https://explorer.northstar.example')).toEqual({
      Success: false,
      Error: 'Desktop bridge is not available in this environment.',
    });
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
    fake.emitNavigate({
      Route: 'explorer',
      WebPath: '/app/crm/accounts?view=all',
    });
    expect(navEvents).toEqual([
      {
        Route: 'chat',
        WebPath: undefined,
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
      {
        Route: 'explorer',
        WebPath: '/app/crm/accounts?view=all',
        ChatConversationId: undefined,
        DashboardId: undefined,
        EntityName: undefined,
        RecordKey: undefined,
        ApprovalId: undefined,
        AppSlug: undefined,
        VoiceSessionActive: undefined,
        PromptText: undefined,
        AgentId: undefined,
        AgentName: undefined,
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

  it('remains backwards-compatible with older Electron hosts lacking Phase 1-4 optional Shell and Companion methods', async () => {
    const legacy = createFakeBridge();
    Reflect.set(window, DESKTOP_BRIDGE_WINDOW_KEY, legacy.bridge);

    expect(DetectDesktopBridge()).toBe(legacy.bridge);
    const service = new DesktopBridgeService();
    expect(service.IsElectron).toBe(true);
    expect(await service.Handshake({ ExplorerVersion: '6.3.0' })).toBeNull();
    expect(await service.TearOffUrl('/app/home', 'Home')).toBe(false);
    expect(await service.SetTitleBarOverlayTheme({ Color: '#ffffff', SymbolColor: '#111111' })).toBe(false);
    expect(await service.SwitchWorkspace('ws-1')).toBe(false);
    expect(await service.ManageWorkspaces()).toBe(false);
    expect(await service.ListWorkspaces()).toEqual([]);
    expect(await service.RemoveWorkspace('ws-1')).toBe(false);
    expect(await service.ConnectWorkspace('https://app.northstar.example')).toEqual({
      Success: false,
      Error: 'Connecting workspaces is not supported by this version of MemberJunction Desktop.',
    });
    expect(await service.UpdateCompanionSummary({ Theme: 'dark', UnreadNotificationCount: 2 })).toBe(false);
    expect(await service.UpdateMiniBarState({ Active: true, MicrophoneEnabled: true })).toBe(false);

    const actions: DesktopShellMenuAction[] = [];
    const sub = service.MenuAction$.subscribe((a) => actions.push(a));
    expect(actions).toEqual([]);
    sub.unsubscribe();
    service.ngOnDestroy();
  });

  it('delegates unified Phase 1-4 Shell, Workspace, Companion, and MenuAction$ methods cleanly', async () => {
    const legacy = createFakeBridge();
    const listeners: { menuAction: ((action: DesktopShellMenuAction) => void) | null } = { menuAction: null };
    const handshakeCalls: Array<DesktopShellHandshakeInfo | undefined> = [];
    const tearOffCalls: Array<{ path: string; title?: string }> = [];
    const themeCalls: DesktopTitleBarOverlayTheme[] = [];
    const switchCalls: Array<string | undefined> = [];
    const removedIds: string[] = [];
    const connectedUrls: string[] = [];
    const companionSummaries: DesktopCompanionSummaryPayload[] = [];
    const miniBarPatches: DesktopMiniBarStatePatch[] = [];
    let manageCalls = 0;

    const unifiedBridge: DesktopPreloadBridgeContract = Object.freeze({
      ...legacy.bridge,
      Shell: Object.freeze({
        ...legacy.bridge.Shell,
        Handshake: async (info?: DesktopShellHandshakeInfo): Promise<DesktopShellHandshakeResponse> => {
          handshakeCalls.push(info);
          return {
            Accepted: true,
            DesktopVersion: '6.3.0-edge.6',
            Platform: 'darwin',
            WorkspaceId: 'ws-prod',
            WorkspaceName: 'Northstar',
            ExplorerUrl: 'https://app.northstar.example',
            SupportsTitleBarOverlay: false,
            SupportsTearOffUrl: true,
            TitleBarOverlayEnabled: false,
            HandshakeAt: '2026-12-22T04:00:00.000Z',
          };
        },
        TearOffUrl: async (relativePath: string, title?: string) => {
          tearOffCalls.push({ path: relativePath, title });
          return true;
        },
        SetTitleBarOverlayTheme: async (theme: DesktopTitleBarOverlayTheme) => {
          themeCalls.push(theme);
          return true;
        },
        SwitchWorkspace: async (workspaceId?: string) => {
          switchCalls.push(workspaceId);
          return true;
        },
        ManageWorkspaces: async () => {
          manageCalls += 1;
          return true;
        },
        ListWorkspaces: async (): Promise<readonly DesktopWorkspaceSummary[]> => [
          { Id: 'ws-prod', Name: 'Northstar', ExplorerUrl: 'https://app.northstar.example', IsActive: true },
          { Id: '', Name: 'Invalid', ExplorerUrl: 'https://broken.example' },
        ],
        RemoveWorkspace: async (workspaceId: string) => {
          removedIds.push(workspaceId);
          return true;
        },
        ConnectWorkspace: async (url: string): Promise<DesktopConnectWorkspaceResult> => {
          connectedUrls.push(url);
          if (url === 'https://error.example') {
            throw new Error('Server unreachable');
          }
          return {
            Success: true,
            Workspace: {
              Id: 'ws-new',
              Name: 'Connected Workspace',
              ExplorerUrl: url,
              IsActive: true,
            },
          };
        },
        OnMenuAction: (listener: (action: DesktopShellMenuAction) => void) => {
          listeners.menuAction = listener;
          return () => {
            listeners.menuAction = null;
          };
        },
      }),
      Companion: Object.freeze({
        UpdateSummary: async (payload: DesktopCompanionSummaryPayload) => {
          companionSummaries.push(payload);
          return { Ok: true };
        },
        UpdateMiniBarState: async (patch: DesktopMiniBarStatePatch) => {
          miniBarPatches.push(patch);
          return { Ok: true };
        },
      }),
    });

    Reflect.set(window, DESKTOP_BRIDGE_WINDOW_KEY, unifiedBridge);
    const service = new DesktopBridgeService();

    const handshake = await service.Handshake({ ExplorerVersion: '6.3.0', UserAgent: 'MJExplorer' });
    expect(handshake).toEqual({
      Accepted: true,
      DesktopVersion: '6.3.0-edge.6',
      Platform: 'darwin',
      WorkspaceId: 'ws-prod',
      WorkspaceName: 'Northstar',
      ExplorerUrl: 'https://app.northstar.example',
      SupportsTitleBarOverlay: false,
      SupportsTearOffUrl: true,
      TitleBarOverlayEnabled: false,
      HandshakeAt: '2026-12-22T04:00:00.000Z',
    });
    expect(handshakeCalls).toEqual([{ ExplorerVersion: '6.3.0', UserAgent: 'MJExplorer' }]);

    expect(await service.TearOffUrl('  /resource/record/Users/42  ', 'User 42')).toBe(true);
    expect(await service.TearOffUrl('   ')).toBe(false);
    expect(tearOffCalls).toEqual([{ path: '/resource/record/Users/42', title: 'User 42' }]);

    expect(await service.SetTitleBarOverlayTheme({ Color: '#0f172a', SymbolColor: '#f8fafc', Height: 60 })).toBe(true);
    expect(themeCalls).toEqual([{ Color: '#0f172a', SymbolColor: '#f8fafc', Height: 60 }]);

    expect(await service.SwitchWorkspace(' ws-prod ')).toBe(true);
    expect(await service.SwitchWorkspace()).toBe(true);
    expect(switchCalls).toEqual(['ws-prod', undefined]);

    expect(await service.ManageWorkspaces()).toBe(true);
    expect(manageCalls).toBe(1);

    expect(await service.ListWorkspaces()).toEqual([
      { Id: 'ws-prod', Name: 'Northstar', ExplorerUrl: 'https://app.northstar.example', IsActive: true },
    ]);

    expect(await service.RemoveWorkspace('   ')).toBe(false);
    expect(await service.RemoveWorkspace(' ws-prod ')).toBe(true);
    expect(removedIds).toEqual(['ws-prod']);

    expect(await service.ConnectWorkspace('   ')).toEqual({
      Success: false,
      Error: 'Workspace URL is required.',
    });
    expect(await service.ConnectWorkspace('  https://app.new.example  ')).toEqual({
      Success: true,
      Workspace: {
        Id: 'ws-new',
        Name: 'Connected Workspace',
        ExplorerUrl: 'https://app.new.example',
        IsActive: true,
      },
    });
    expect(await service.ConnectWorkspace('https://error.example')).toEqual({
      Success: false,
      Error: 'Server unreachable',
    });
    expect(connectedUrls).toEqual(['https://app.new.example', 'https://error.example']);

    expect(
      await service.UpdateCompanionSummary({
        ConnectionStatus: 'connected',
        Theme: 'dark',
        UserName: 'Alex Rivera',
        UnreadNotificationCount: 4,
      })
    ).toBe(true);
    expect(companionSummaries).toHaveLength(1);

    expect(await service.UpdateMiniBarState({ Active: true, MicrophoneEnabled: false, AudioLevel: 0.4 })).toBe(true);
    expect(miniBarPatches).toEqual([{ Active: true, MicrophoneEnabled: false, AudioLevel: 0.4 }]);

    const receivedMenuActions: DesktopShellMenuAction[] = [];
    const sub = service.MenuAction$.subscribe((a) => receivedMenuActions.push(a));
    listeners.menuAction?.('omnibar');
    listeners.menuAction?.('tear-off-active-tab');
    listeners.menuAction?.('invalid-action' as DesktopShellMenuAction);
    expect(receivedMenuActions).toEqual(['omnibar', 'tear-off-active-tab']);

    service.ngOnDestroy();
    expect(listeners.menuAction).toBeNull();
    sub.unsubscribe();
  });
});
