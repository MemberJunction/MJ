import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Subject } from 'rxjs';
import type {
  DesktopCompanionAgentSummary,
  DesktopCompanionRecentItem,
  DesktopCompanionSummaryPayload,
  DesktopMiniBarStatePatch,
} from '@memberjunction/ng-auth-services';

let isElectronValue = true;
const updateCompanionSummaryMock = vi.fn(async (_payload: DesktopCompanionSummaryPayload) => true);
const updateMiniBarStateMock = vi.fn(async (_patch: DesktopMiniBarStatePatch) => true);

const mockDesktopBridge = {
  get IsElectron() {
    return isElectronValue;
  },
  UpdateCompanionSummary: updateCompanionSummaryMock,
  UpdateMiniBarState: updateMiniBarStateMock,
};

vi.mock('@angular/core', () => ({
  Injectable: () => (target: unknown) => target,
  inject: () => mockDesktopBridge,
}));

vi.mock('@memberjunction/ng-auth-services', () => ({
  DesktopBridgeService: class {},
}));

import {
  DEFAULT_COMPANION_SUMMARY_DEBOUNCE_MS,
  DesktopCompanionSyncService,
  type DesktopCompanionUserInfo,
} from '../lib/services/desktop-companion-sync.service';

describe('DesktopCompanionSyncService', () => {
  beforeEach(() => {
    isElectronValue = true;
    vi.clearAllMocks();
    updateCompanionSummaryMock.mockResolvedValue(true);
    updateMiniBarStateMock.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('web browser zero-cost no-op behavior', () => {
    it('does not invoke IPC or subscribe to any streams when IsElectron is false', async () => {
      isElectronValue = false;
      const svc = new DesktopCompanionSyncService();

      expect(svc.IsDesktopHost).toBe(false);
      expect(await svc.SyncTheme(true)).toBe(false);
      expect(await svc.SyncUser('Alice', 'Northstar')).toBe(false);
      expect(await svc.SyncAgents([{ Id: 'a-1', Name: 'Skip' }])).toBe(false);
      expect(await svc.SyncRecentThreads([{ Id: 't-1', Kind: 'thread', Title: 'Q4 Plan' }])).toBe(false);
      expect(await svc.SyncRecentNotifications([{ Id: 'n-1', Kind: 'notification', Title: 'Ping' }])).toBe(false);
      expect(await svc.SyncUnreadNotifications(4)).toBe(false);
      expect(await svc.SyncSummary({ Theme: 'dark' })).toBe(false);
      expect(await svc.SyncCallState({ Active: true, MicrophoneEnabled: true })).toBe(false);

      const theme$ = new Subject<boolean>();
      const unread$ = new Subject<number>();
      const callState$ = new Subject<DesktopMiniBarStatePatch>();

      svc.StartAutoSync({
        IsDarkTheme$: theme$,
        UnreadNotifications$: unread$,
        CallState$: callState$,
      });

      expect(svc.IsAutoSyncActive).toBe(false);
      expect(theme$.observed).toBe(false);
      expect(unread$.observed).toBe(false);
      expect(callState$.observed).toBe(false);
      expect(updateCompanionSummaryMock).not.toHaveBeenCalled();
      expect(updateMiniBarStateMock).not.toHaveBeenCalled();

      svc.ngOnDestroy();
    });
  });

  describe('direct sync methods in Electron', () => {
    it('pushes strongly-typed theme, user, agents, threads, notifications, unread counts, and call state', async () => {
      const svc = new DesktopCompanionSyncService();
      expect(svc.IsDesktopHost).toBe(true);

      expect(await svc.SyncTheme(true)).toBe(true);
      expect(updateCompanionSummaryMock).toHaveBeenLastCalledWith({ Theme: 'dark' });

      expect(await svc.SyncTheme(false)).toBe(true);
      expect(updateCompanionSummaryMock).toHaveBeenLastCalledWith({ Theme: 'light' });

      expect(
        await svc.SyncUser('  Alice Carter  ', ' Northstar ', {
          ServerUrl: 'https://api.northstar.example',
          BrandLogos: { lightMarkURL: 'https://cdn.northstar.example/light.svg' },
        })
      ).toBe(true);
      expect(updateCompanionSummaryMock).toHaveBeenLastCalledWith({
        ConnectionStatus: 'connected',
        UserName: 'Alice Carter',
        BrandDisplayName: 'Northstar',
        ServerUrl: 'https://api.northstar.example',
        BrandLogos: { lightMarkURL: 'https://cdn.northstar.example/light.svg' },
      });

      expect(await svc.SyncUser(null)).toBe(true);
      expect(updateCompanionSummaryMock).toHaveBeenLastCalledWith({
        ConnectionStatus: 'disconnected',
        UserName: '',
      });

      expect(
        await svc.SyncAgents([
          { Id: ' agent-1 ', Name: ' Sage ' },
          { Id: '', Name: 'Invalid Blank Id' },
          { Id: 'agent-2', Name: '   ' },
        ])
      ).toBe(true);
      expect(updateCompanionSummaryMock).toHaveBeenLastCalledWith({
        AvailableAgents: [{ Id: 'agent-1', Name: 'Sage' }],
      });

      const thread: DesktopCompanionRecentItem = {
        Id: 'conv-1',
        Kind: 'thread',
        Title: 'Pipeline Review',
        ConversationId: 'conv-1',
      };
      expect(await svc.SyncRecentThreads([thread])).toBe(true);
      expect(updateCompanionSummaryMock).toHaveBeenLastCalledWith({ RecentThreads: [thread] });

      const notif: DesktopCompanionRecentItem = {
        Id: 'notif-1',
        Kind: 'notification',
        Title: 'Approval Needed',
      };
      expect(await svc.SyncRecentNotifications([notif])).toBe(true);
      expect(updateCompanionSummaryMock).toHaveBeenLastCalledWith({ RecentNotifications: [notif] });

      expect(await svc.SyncUnreadNotifications(7.8)).toBe(true);
      expect(updateCompanionSummaryMock).toHaveBeenLastCalledWith({ UnreadNotificationCount: 7 });

      expect(await svc.SyncUnreadNotifications(-3)).toBe(true);
      expect(updateCompanionSummaryMock).toHaveBeenLastCalledWith({ UnreadNotificationCount: 0 });

      expect(await svc.SyncUnreadNotifications(Number.NaN)).toBe(true);
      expect(updateCompanionSummaryMock).toHaveBeenLastCalledWith({ UnreadNotificationCount: 0 });

      expect(
        await svc.SyncCallState({
          Active: true,
          Status: 'connected',
          MicrophoneEnabled: true,
          CameraEnabled: false,
        })
      ).toBe(true);
      expect(updateMiniBarStateMock).toHaveBeenCalledWith({
        Active: true,
        Status: 'connected',
        MicrophoneEnabled: true,
        CameraEnabled: false,
      });

      svc.ngOnDestroy();
    });

    it('returns false gracefully when bridge IPC rejects', async () => {
      updateCompanionSummaryMock.mockRejectedValueOnce(new Error('IPC closed'));
      updateMiniBarStateMock.mockRejectedValueOnce(new Error('IPC closed'));
      const svc = new DesktopCompanionSyncService();

      expect(await svc.SyncTheme(true)).toBe(false);
      expect(await svc.SyncCallState({ Active: false })).toBe(false);

      svc.ngOnDestroy();
    });
  });

  describe('StartAutoSync / Stop / ngOnDestroy', () => {
    it('coalesces bursty summary emissions into one merged IPC push while forwarding call state immediately', () => {
      vi.useFakeTimers();
      const svc = new DesktopCompanionSyncService();

      const theme$ = new Subject<boolean>();
      const user$ = new Subject<DesktopCompanionUserInfo>();
      const agents$ = new Subject<readonly DesktopCompanionAgentSummary[]>();
      const threads$ = new Subject<readonly DesktopCompanionRecentItem[]>();
      const notifications$ = new Subject<readonly DesktopCompanionRecentItem[]>();
      const unread$ = new Subject<number>();
      const callState$ = new Subject<DesktopMiniBarStatePatch>();

      svc.StartAutoSync({
        IsDarkTheme$: theme$,
        User$: user$,
        Agents$: agents$,
        RecentThreads$: threads$,
        RecentNotifications$: notifications$,
        UnreadNotifications$: unread$,
        CallState$: callState$,
      });

      expect(svc.IsAutoSyncActive).toBe(true);

      theme$.next(true);
      user$.next({ DisplayName: 'Jordan', BrandName: 'Acme' });
      agents$.next([{ Id: 'a-1', Name: 'Skip' }]);
      threads$.next([{ Id: 't-1', Kind: 'thread', Title: 'Forecast' }]);
      notifications$.next([{ Id: 'n-1', Kind: 'notification', Title: 'New message' }]);
      unread$.next(5);

      // Call state pushes immediately without waiting for summary debounce
      callState$.next({ Active: true, Status: 'connected', MicrophoneEnabled: false });
      expect(updateMiniBarStateMock).toHaveBeenCalledTimes(1);
      expect(updateMiniBarStateMock).toHaveBeenCalledWith({
        Active: true,
        Status: 'connected',
        MicrophoneEnabled: false,
      });

      // Summary has not flushed yet before debounce window elapses
      expect(updateCompanionSummaryMock).not.toHaveBeenCalled();

      vi.advanceTimersByTime(DEFAULT_COMPANION_SUMMARY_DEBOUNCE_MS);

      expect(updateCompanionSummaryMock).toHaveBeenCalledTimes(1);
      expect(updateCompanionSummaryMock).toHaveBeenCalledWith({
        Theme: 'dark',
        ConnectionStatus: 'connected',
        UserName: 'Jordan',
        BrandDisplayName: 'Acme',
        AvailableAgents: [{ Id: 'a-1', Name: 'Skip' }],
        RecentThreads: [{ Id: 't-1', Kind: 'thread', Title: 'Forecast' }],
        RecentNotifications: [{ Id: 'n-1', Kind: 'notification', Title: 'New message' }],
        UnreadNotificationCount: 5,
      });

      svc.Stop();
      expect(svc.IsAutoSyncActive).toBe(false);
      expect(theme$.observed).toBe(false);
      expect(user$.observed).toBe(false);
      expect(agents$.observed).toBe(false);
      expect(threads$.observed).toBe(false);
      expect(notifications$.observed).toBe(false);
      expect(unread$.observed).toBe(false);
      expect(callState$.observed).toBe(false);
    });

    it('cancels pending debounced summary flushes when Stop or ngOnDestroy is called', () => {
      vi.useFakeTimers();
      const svc = new DesktopCompanionSyncService();
      const theme$ = new Subject<boolean>();

      svc.StartAutoSync({ IsDarkTheme$: theme$, SummaryDebounceMs: 150 });
      theme$.next(true);
      expect(updateCompanionSummaryMock).not.toHaveBeenCalled();

      // Stopping before debounce fires must cancel the pending flush completely
      svc.ngOnDestroy();
      vi.advanceTimersByTime(500);

      expect(updateCompanionSummaryMock).not.toHaveBeenCalled();
      expect(theme$.observed).toBe(false);
    });

    it('replaces existing auto-sync subscriptions cleanly when StartAutoSync is called again', () => {
      const svc = new DesktopCompanionSyncService();
      const firstTheme$ = new Subject<boolean>();
      const secondTheme$ = new Subject<boolean>();

      svc.StartAutoSync({ IsDarkTheme$: firstTheme$, SummaryDebounceMs: 0 });
      expect(firstTheme$.observed).toBe(true);

      svc.StartAutoSync({ IsDarkTheme$: secondTheme$, SummaryDebounceMs: 0 });
      expect(firstTheme$.observed).toBe(false);
      expect(secondTheme$.observed).toBe(true);

      secondTheme$.next(true);
      expect(updateCompanionSummaryMock).toHaveBeenCalledTimes(1);
      expect(updateCompanionSummaryMock).toHaveBeenCalledWith({ Theme: 'dark' });

      svc.ngOnDestroy();
    });
  });
});
