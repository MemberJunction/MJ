import { describe, expect, it, vi } from 'vitest';
import { Subject } from 'rxjs';

const deepLinkSubject = new Subject<string>();
const navigateSubject = new Subject<unknown>();
let isElectronValue = true;
const tearOffMock = vi.fn(async (_id: string) => true);
const openExternalMock = vi.fn(async (_url: string) => true);
const navigateMainMock = vi.fn(async () => true);

const mockDesktopBridge = {
  get IsElectron() {
    return isElectronValue;
  },
  Platform: 'darwin' as const,
  DeepLink$: deepLinkSubject.asObservable(),
  Navigate$: navigateSubject.asObservable(),
  TearOffDashboard: tearOffMock,
  OpenExternalUrl: openExternalMock,
  NavigateMain: navigateMainMock,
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
  ParseExplorerDesktopDeepLink,
  type ParsedExplorerDesktopDeepLink,
} from '../lib/services/desktop-shell-integration.service';

describe('DesktopShellIntegrationService', () => {
  it('parses chat, dashboard, record, app, and approval mj:// deep links while rejecting unsafe URLs', () => {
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
    expect(ParseExplorerDesktopDeepLink('https://evil.example/chat/1')).toBeNull();
    expect(ParseExplorerDesktopDeepLink('mj://record/Users/../../etc/passwd')).toBeNull();
  });

  it('forwards deep links, tear-offs, and external URLs to DesktopBridgeService', async () => {
    isElectronValue = true;
    const svc = new DesktopShellIntegrationService();
    const intents: ParsedExplorerDesktopDeepLink[] = [];
    const sub = svc.DeepLinkIntent$.subscribe((intent) => intents.push(intent));

    deepLinkSubject.next('mj://app/northstar-ops');
    deepLinkSubject.next('https://ignored.example/x');
    expect(intents).toEqual([{ Kind: 'app', AppSlug: 'northstar-ops' }]);

    expect(svc.IsDesktopHost).toBe(true);
    expect(svc.DesktopPlatform).toBe('darwin');
    expect(await svc.TearOffDashboard('dash-42')).toBe(true);
    expect(tearOffMock).toHaveBeenCalledWith('dash-42');
    expect(await svc.OpenExternalUrl('https://docs.memberjunction.org')).toBe(true);
    expect(openExternalMock).toHaveBeenCalledWith('https://docs.memberjunction.org');

    sub.unsubscribe();
    svc.ngOnDestroy();
  });
});
