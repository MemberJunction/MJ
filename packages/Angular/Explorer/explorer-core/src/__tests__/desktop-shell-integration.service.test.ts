import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Subject } from 'rxjs';
import type {
  DesktopBridgePlatform,
  DesktopBridgeUpdateSnapshot,
  DesktopShellHandshakeResponse,
  DesktopShellMenuAction,
  DesktopShellNavigateEvent,
  DesktopWorkspaceSummary,
} from '@memberjunction/ng-auth-services';

const deepLinkSubject = new Subject<string>();
const navigateSubject = new Subject<DesktopShellNavigateEvent>();
const menuActionSubject = new Subject<DesktopShellMenuAction>();
const updateSnapshotSubject = new Subject<DesktopBridgeUpdateSnapshot>();

let isElectronValue = true;
let platformValue: DesktopBridgePlatform | null = 'darwin';

const tearOffMock = vi.fn(async (_id: string) => true);
const tearOffUrlMock = vi.fn(async (_relativePath: string, _title?: string) => true);
const openExternalMock = vi.fn(async (_url: string) => true);
const navigateMainMock = vi.fn(async () => true);
const handshakeMock = vi.fn(
  async (): Promise<DesktopShellHandshakeResponse | null> => ({
    Accepted: true,
    DesktopVersion: '6.3.0',
    Platform: 'darwin',
    WorkspaceId: 'ws-1',
    WorkspaceName: 'Northstar',
    SupportsTitleBarOverlay: true,
    SupportsTearOffUrl: true,
  })
);
const setTitleBarOverlayThemeMock = vi.fn(async () => true);
const switchWorkspaceMock = vi.fn(async (_workspaceId?: string) => true);
const manageWorkspacesMock = vi.fn(async () => true);
const listWorkspacesMock = vi.fn(
  async (): Promise<readonly DesktopWorkspaceSummary[]> => [
    { Id: 'ws-1', Name: 'Northstar', ExplorerUrl: 'https://explorer.northstar.example', IsActive: true },
  ]
);
const removeWorkspaceMock = vi.fn(async (_workspaceId: string) => true);
const applyUpdateMock = vi.fn(async () => true);
const getUpdateSnapshotMock = vi.fn(
  async (): Promise<DesktopBridgeUpdateSnapshot | null> => ({
    status: 'ready-to-apply',
    currentVersion: '6.3.0',
    targetVersion: '6.3.2',
    platform: 'desktop',
  })
);
const checkForUpdatesMock = vi.fn(
  async (): Promise<DesktopBridgeUpdateSnapshot | null> => ({
    status: 'ready-to-apply',
    currentVersion: '6.3.0',
    targetVersion: '6.3.1',
    platform: 'desktop',
  })
);

const mockDesktopBridge = {
  get IsElectron() {
    return isElectronValue;
  },
  get Platform() {
    return platformValue;
  },
  DeepLink$: deepLinkSubject.asObservable(),
  Navigate$: navigateSubject.asObservable(),
  MenuAction$: menuActionSubject.asObservable(),
  UpdateSnapshot$: updateSnapshotSubject.asObservable(),
  TearOffDashboard: tearOffMock,
  TearOffUrl: tearOffUrlMock,
  OpenExternalUrl: openExternalMock,
  NavigateMain: navigateMainMock,
  Handshake: handshakeMock,
  SetTitleBarOverlayTheme: setTitleBarOverlayThemeMock,
  SwitchWorkspace: switchWorkspaceMock,
  ManageWorkspaces: manageWorkspacesMock,
  ListWorkspaces: listWorkspacesMock,
  RemoveWorkspace: removeWorkspaceMock,
  ApplyUpdate: applyUpdateMock,
  GetUpdateSnapshot: getUpdateSnapshotMock,
  CheckForUpdates: checkForUpdatesMock,
};

vi.mock('@angular/core', () => ({
  Injectable: () => (target: unknown) => target,
  inject: () => mockDesktopBridge,
}));

vi.mock('@memberjunction/ng-auth-services', () => ({
  DesktopBridgeService: class {},
}));

import {
  DesktopShellIntegrationService,
  MACOS_TITLEBAR_INSET_LEFT_PX,
  OVERLAY_TITLEBAR_INSET_RIGHT_PX,
  ParseExplorerDesktopDeepLink,
  ValidateExplorerRelativePath,
  type ParsedExplorerDesktopDeepLink,
} from '../lib/services/desktop-shell-integration.service';

describe('DesktopShellIntegrationService', () => {
  beforeEach(() => {
    isElectronValue = true;
    platformValue = 'darwin';
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('ParseExplorerDesktopDeepLink', () => {
    it('parses chat, dashboard, record, app, approval, notetaker, and open mj:// deep links', () => {
      expect(ParseExplorerDesktopDeepLink('mj://chat/conv-101')).toEqual({
        Kind: 'chat',
        ConversationId: 'conv-101',
      });
      expect(ParseExplorerDesktopDeepLink('mj://dashboard/ops-1?tearOff=true')).toEqual({
        Kind: 'dashboard',
        DashboardId: 'ops-1',
        TearOff: true,
      });
      expect(ParseExplorerDesktopDeepLink('mj://record/MJ%3A%20Users/u-9')).toEqual({
        Kind: 'record',
        EntityName: 'MJ: Users',
        RecordId: 'u-9',
      });
      expect(ParseExplorerDesktopDeepLink('mj://app/data-explorer')).toEqual({
        Kind: 'app',
        AppSlug: 'data-explorer',
      });
      expect(ParseExplorerDesktopDeepLink('mj://approval/appr-77')).toEqual({
        Kind: 'approval',
        ApprovalId: 'appr-77',
      });
      expect(ParseExplorerDesktopDeepLink('mj://notetaker/session-42')).toEqual({
        Kind: 'notetaker',
        SessionId: 'session-42',
      });
      expect(ParseExplorerDesktopDeepLink('mj://open/app/crm/accounts')).toEqual({
        Kind: 'open',
        WebPath: '/app/crm/accounts',
      });
      expect(ParseExplorerDesktopDeepLink('mj://open/resource/record/MJ%3A%20Users/u-9?mode=edit&tab=details')).toEqual({
        Kind: 'open',
        WebPath: '/resource/record/MJ%3A%20Users/u-9?mode=edit&tab=details',
      });
    });

    it('rejects OAuth callbacks, non-mj schemes, traversal, double slashes, control chars, and embedded schemes', () => {
      const rejectedUrls = [
        '',
        '   ',
        'mj://auth/callback?code=secret&state=csrf',
        'mj://auth/login',
        'https://evil.example/chat/1',
        'http://localhost:4201/app/crm',
        'javascript:alert(1)',
        'file:///etc/passwd',
        'mj://record/Users/../../etc/passwd',
        'mj://notetaker/',
        'mj://notetaker/a/b',
        'mj://open',
        'mj://open/',
        'mj://open//evil.example/phish',
        'mj://open/app//evil.example',
        'mj://open/%2f%2fevil.example',
        'mj://open/app/../admin',
        'mj://open/app/%2e%2e/admin',
        'mj://open/app/%2E%2E/admin',
        'mj://open/app\\admin',
        'mj://open/app/%5cadmin',
        'mj://open/https://evil.example',
        'mj://open/https%3A%2F%2Fevil.example',
        'mj://open/javascript:alert(1)',
        'mj://open/javascript%3Aalert(1)',
        'mj://open/app/foo\r\nbar',
        'mj://open/app/foo\x00bar',
        'mj://open/app/foo%00bar',
        'mj://open/app/foo%0d%0abar',
        'mj://open/app/crm?next=https://evil.example',
        'mj://open/app/crm?next=javascript:alert(1)',
      ];

      for (const url of rejectedUrls) {
        expect(ParseExplorerDesktopDeepLink(url), `expected rejection for ${JSON.stringify(url)}`).toBeNull();
      }
    });

    it('supports explicitly allowed custom brand schemes while always rejecting web/dangerous schemes and auth callbacks', () => {
      expect(ParseExplorerDesktopDeepLink('acmemembers://app/crm', ['acmemembers'])).toEqual({
        Kind: 'app',
        AppSlug: 'crm',
      });
      expect(ParseExplorerDesktopDeepLink('acmemembers://auth/callback?code=1&state=2', ['acmemembers'])).toBeNull();
      expect(ParseExplorerDesktopDeepLink('https://evil.example/app/crm', ['https'])).toBeNull();
      expect(ParseExplorerDesktopDeepLink('javascript://app/crm', ['javascript'])).toBeNull();
    });
  });

  describe('ValidateExplorerRelativePath', () => {
    it('accepts safe same-origin relative paths and rejects unsafe paths', () => {
      expect(ValidateExplorerRelativePath('/app/crm/accounts')).toBe('/app/crm/accounts');
      expect(ValidateExplorerRelativePath('/resource/record/MJ%3A%20Users/u-9?mode=edit')).toBe(
        '/resource/record/MJ%3A%20Users/u-9?mode=edit'
      );
      expect(ValidateExplorerRelativePath('app/crm')).toBeNull();
      expect(ValidateExplorerRelativePath('/')).toBeNull();
      expect(ValidateExplorerRelativePath('//evil.example/x')).toBeNull();
      expect(ValidateExplorerRelativePath('https://evil.example/x')).toBeNull();
      expect(ValidateExplorerRelativePath('/app/../secret')).toBeNull();
      expect(ValidateExplorerRelativePath('/javascript:alert(1)')).toBeNull();
      expect(ValidateExplorerRelativePath('/app/crm\nheader:injected')).toBeNull();
    });
  });

  describe('IsTearOffWindow', () => {
    it('returns false safely when window is undefined in Node/SSR', () => {
      const svc = new DesktopShellIntegrationService();
      expect(svc.IsTearOffWindow).toBe(false);
      svc.ngOnDestroy();
    });

    it('detects mjWindowMode=tearoff from window.location.search', () => {
      vi.stubGlobal('window', { location: { search: '?tab=1&mjWindowMode=tearoff' } });
      const tearOffSvc = new DesktopShellIntegrationService();
      expect(tearOffSvc.IsTearOffWindow).toBe(true);
      tearOffSvc.ngOnDestroy();

      vi.stubGlobal('window', { location: { search: '?mjWindowMode=main' } });
      const normalSvc = new DesktopShellIntegrationService();
      expect(normalSvc.IsTearOffWindow).toBe(false);
      normalSvc.ngOnDestroy();
    });
  });

  describe('GetTitleBarInsets', () => {
    it('returns platform-specific insets on desktop and zero insets on web', () => {
      isElectronValue = false;
      platformValue = null;
      const webSvc = new DesktopShellIntegrationService();
      expect(webSvc.GetTitleBarInsets()).toEqual({ LeftPx: 0, RightPx: 0 });
      webSvc.ngOnDestroy();

      isElectronValue = true;
      platformValue = 'darwin';
      const macSvc = new DesktopShellIntegrationService();
      expect(macSvc.GetTitleBarInsets()).toEqual({ LeftPx: MACOS_TITLEBAR_INSET_LEFT_PX, RightPx: 0 });
      expect(MACOS_TITLEBAR_INSET_LEFT_PX).toBe(84);
      macSvc.ngOnDestroy();

      platformValue = 'win32';
      const winSvc = new DesktopShellIntegrationService();
      expect(winSvc.GetTitleBarInsets()).toEqual({ LeftPx: 0, RightPx: OVERLAY_TITLEBAR_INSET_RIGHT_PX });
      expect(OVERLAY_TITLEBAR_INSET_RIGHT_PX).toBe(140);
      winSvc.ngOnDestroy();

      platformValue = 'linux';
      const linuxSvc = new DesktopShellIntegrationService();
      expect(linuxSvc.GetTitleBarInsets()).toEqual({ LeftPx: 0, RightPx: OVERLAY_TITLEBAR_INSET_RIGHT_PX });
      linuxSvc.ngOnDestroy();
    });
  });

  describe('DesktopBridge delegation and streams', () => {
    it('forwards deep links, menu actions, update snapshots, and shell/workspace/update commands', async () => {
      const svc = new DesktopShellIntegrationService();
      const intents: ParsedExplorerDesktopDeepLink[] = [];
      const menuActions: DesktopShellMenuAction[] = [];
      const updateSnapshots: DesktopBridgeUpdateSnapshot[] = [];

      const deepLinkSub = svc.DeepLinkIntent$.subscribe((intent) => intents.push(intent));
      const menuSub = svc.MenuAction$.subscribe((action) => menuActions.push(action));
      const updateSub = svc.UpdateSnapshot$.subscribe((snapshot) => updateSnapshots.push(snapshot));

      deepLinkSubject.next('mj://app/northstar-ops');
      deepLinkSubject.next('mj://notetaker/meeting-9');
      deepLinkSubject.next('mj://open/app/crm/accounts?view=all');
      deepLinkSubject.next('mj://auth/callback?code=abc&state=xyz');
      deepLinkSubject.next('https://ignored.example/x');
      expect(intents).toEqual([
        { Kind: 'app', AppSlug: 'northstar-ops' },
        { Kind: 'notetaker', SessionId: 'meeting-9' },
        { Kind: 'open', WebPath: '/app/crm/accounts?view=all' },
      ]);

      menuActionSubject.next('close-tab');
      menuActionSubject.next('tear-off-active-tab');
      expect(menuActions).toEqual(['close-tab', 'tear-off-active-tab']);

      updateSnapshotSubject.next({
        status: 'downloading',
        currentVersion: '6.3.0',
        targetVersion: '6.3.1',
        downloadProgress: 42,
      });
      expect(updateSnapshots).toHaveLength(1);
      expect(updateSnapshots[0].status).toBe('downloading');

      expect(svc.IsDesktopHost).toBe(true);
      expect(svc.DesktopPlatform).toBe('darwin');

      const handshake = await svc.Handshake({ ExplorerVersion: '6.3.0' });
      expect(handshake?.Accepted).toBe(true);
      expect(handshakeMock).toHaveBeenCalledWith({ ExplorerVersion: '6.3.0' });

      expect(await svc.TearOffDashboard('dash-42')).toBe(true);
      expect(tearOffMock).toHaveBeenCalledWith('dash-42');

      expect(await svc.TearOffUrl('/app/crm/accounts?tab=1', 'Accounts')).toBe(true);
      expect(tearOffUrlMock).toHaveBeenCalledWith('/app/crm/accounts?tab=1', 'Accounts');

      expect(await svc.TearOffUrl('https://evil.example/phish', 'Bad')).toBe(false);
      expect(await svc.TearOffUrl('/../etc/passwd', 'Bad')).toBe(false);
      expect(tearOffUrlMock).toHaveBeenCalledTimes(1);

      expect(await svc.SetTitleBarOverlayTheme({ Color: '#111827', SymbolColor: '#f9fafb', Height: 60 })).toBe(true);
      expect(setTitleBarOverlayThemeMock).toHaveBeenCalledWith({
        Color: '#111827',
        SymbolColor: '#f9fafb',
        Height: 60,
      });

      expect(await svc.SwitchWorkspace('ws-2')).toBe(true);
      expect(switchWorkspaceMock).toHaveBeenCalledWith('ws-2');

      expect(await svc.ManageWorkspaces()).toBe(true);
      expect(manageWorkspacesMock).toHaveBeenCalledTimes(1);

      const workspaces = await svc.ListWorkspaces();
      expect(workspaces).toHaveLength(1);
      expect(workspaces[0].Id).toBe('ws-1');

      expect(await svc.RemoveWorkspace('ws-2')).toBe(true);
      expect(removeWorkspaceMock).toHaveBeenCalledWith('ws-2');

      expect(await svc.ApplyUpdate()).toBe(true);
      expect(applyUpdateMock).toHaveBeenCalledTimes(1);

      const snapshot = await svc.GetUpdateSnapshot();
      expect(snapshot?.targetVersion).toBe('6.3.2');
      expect(getUpdateSnapshotMock).toHaveBeenCalledTimes(1);

      const updateCheck = await svc.CheckForUpdates();
      expect(updateCheck?.status).toBe('ready-to-apply');
      expect(checkForUpdatesMock).toHaveBeenCalledTimes(1);

      expect(await svc.OpenExternalUrl('https://docs.memberjunction.org')).toBe(true);
      expect(openExternalMock).toHaveBeenCalledWith('https://docs.memberjunction.org');

      deepLinkSub.unsubscribe();
      menuSub.unsubscribe();
      updateSub.unsubscribe();
      svc.ngOnDestroy();
    });

    it('gracefully no-ops desktop-only methods when running in a web browser', async () => {
      isElectronValue = false;
      platformValue = null;
      const svc = new DesktopShellIntegrationService();

      expect(await svc.Handshake()).toBeNull();
      expect(await svc.TearOffUrl('/app/crm')).toBe(false);
      expect(await svc.SetTitleBarOverlayTheme({ Color: '#ffffff', SymbolColor: '#000000' })).toBe(false);
      expect(await svc.SwitchWorkspace('ws-1')).toBe(false);
      expect(await svc.ManageWorkspaces()).toBe(false);
      expect(await svc.ListWorkspaces()).toEqual([]);
      expect(await svc.RemoveWorkspace('ws-1')).toBe(false);
      expect(await svc.ApplyUpdate()).toBe(false);
      expect(await svc.GetUpdateSnapshot()).toBeNull();
      expect(await svc.CheckForUpdates()).toBeNull();

      expect(handshakeMock).not.toHaveBeenCalled();
      expect(tearOffUrlMock).not.toHaveBeenCalled();
      expect(setTitleBarOverlayThemeMock).not.toHaveBeenCalled();
      expect(switchWorkspaceMock).not.toHaveBeenCalled();
      expect(manageWorkspacesMock).not.toHaveBeenCalled();
      expect(listWorkspacesMock).not.toHaveBeenCalled();
      expect(removeWorkspaceMock).not.toHaveBeenCalled();
      expect(applyUpdateMock).not.toHaveBeenCalled();
      expect(getUpdateSnapshotMock).not.toHaveBeenCalled();
      expect(checkForUpdatesMock).not.toHaveBeenCalled();

      svc.ngOnDestroy();
    });

    it('supports configuring allowed custom brand deep-link schemes on DeepLinkIntent$', () => {
      const svc = new DesktopShellIntegrationService();
      expect(svc.GetAllowedDeepLinkSchemes()).toEqual(['mj']);

      const intents: ParsedExplorerDesktopDeepLink[] = [];
      const sub = svc.DeepLinkIntent$.subscribe((intent) => intents.push(intent));

      // Before configuring custom scheme, brand scheme is ignored
      deepLinkSubject.next('acmemembers://app/crm');
      expect(intents).toEqual([]);

      // Configure brand + default schemes
      svc.ConfigureAllowedDeepLinkSchemes(['mj', 'AcmeMembers:', 'https']);
      expect(svc.GetAllowedDeepLinkSchemes()).toEqual(['mj', 'acmemembers']);

      deepLinkSubject.next('acmemembers://app/crm');
      deepLinkSubject.next('acmemembers://auth/callback?code=secret&state=csrf');
      deepLinkSubject.next('https://evil.example/app/crm');
      deepLinkSubject.next('mj://open/app/home');
      expect(intents).toEqual([
        { Kind: 'app', AppSlug: 'crm' },
        { Kind: 'open', WebPath: '/app/home' },
      ]);

      // Invalid/empty list falls back safely to ['mj']
      svc.ConfigureAllowedDeepLinkSchemes(['https', 'javascript']);
      expect(svc.GetAllowedDeepLinkSchemes()).toEqual(['mj']);

      sub.unsubscribe();
      svc.ngOnDestroy();
    });
  });
});
