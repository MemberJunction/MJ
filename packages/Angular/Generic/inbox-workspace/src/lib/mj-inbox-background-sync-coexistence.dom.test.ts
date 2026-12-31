import { ChangeDetectorRef, Injector, runInInjectionContext } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseEntity, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { MJEventType, MJGlobal } from '@memberjunction/global';
import type { InboxAccountModel } from '@memberjunction/inbox-core';
import { MJInboxConnectedWorkspaceComponent } from './mj-inbox-connected-workspace.component';
import { InboxRemoteDataAdapter } from './inbox-remote-adapter';

function makeAccount(overrides: Partial<InboxAccountModel> = {}): InboxAccountModel {
  return {
    ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    ChannelTypeID: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    ChannelTypeName: 'OutlookGraph',
    DriverClass: 'OutlookGraph',
    Category: 'FirstParty',
    DisplayLabel: 'Alice Outlook',
    AddressOrHandle: 'alice@example.com',
    AccountScope: 'Personal',
    IsActive: true,
    HealthStatus: 'Healthy',
    LastSyncedAt: '2026-12-30T10:00:00.000Z',
    LastBackgroundSyncAt: '2026-12-30T10:00:00.000Z',
    NextBackgroundSyncAt: '2026-12-30T10:05:00.000Z',
    LastSyncError: null,
    ConsecutiveSyncErrors: 0,
    BackgroundSyncIntervalMinutes: null,
    BackgroundSyncDefaultIntervalMinutes: 5,
    BackgroundSyncMinIntervalMinutes: 1,
    BackgroundSyncAllowUserOverride: true,
    BackgroundSyncJobEnabled: true,
    SyncLookbackDays: 30,
    MaxSyncLookbackDays: 90,
    ...overrides,
  } satisfies InboxAccountModel;
}

function makeHarness(accounts: InboxAccountModel[]) {
  const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() };
  const injector = Injector.create({ providers: [{ provide: ChangeDetectorRef, useValue: cdr }] });
  const comp = runInInjectionContext(injector, () => new MJInboxConnectedWorkspaceComponent());
  const provider = {
    CurrentUser: { ID: '11111111-1111-4111-8111-111111111111', Name: 'Alice' } as UserInfo,
  } as unknown as IMetadataProvider;
  comp.Provider = provider;
  comp.WorkspaceData = {
    ...comp.WorkspaceData,
    IsLoading: false,
    Accounts: accounts,
  };
  (comp as unknown as { isLoaded: boolean }).isLoaded = true;
  return { comp, cdr, provider };
}

describe('MJInboxConnectedWorkspaceComponent open-browser background sync coexistence (H11, M11, M12, M13, L03)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('skips foreground Inbox.SyncAccount and runs zero-flash quiet refresh when all active accounts have BackgroundSyncJobEnabled=true', async () => {
    const initialAccount = makeAccount();
    const updatedAccount = makeAccount({
      LastSyncedAt: '2026-12-30T10:05:00.000Z',
      LastBackgroundSyncAt: '2026-12-30T10:05:00.000Z',
      NextBackgroundSyncAt: '2026-12-30T10:10:00.000Z',
    });

    const { comp } = makeHarness([initialAccount]);
    const syncAllSpy = vi.spyOn(comp, 'SyncAllActiveAccounts').mockResolvedValue(undefined);
    const listChannelsSpy = vi
      .spyOn(InboxRemoteDataAdapter.prototype, 'ListChannels')
      .mockResolvedValue({ ChannelTypes: [], Accounts: [updatedAccount] });
    const refreshInPlaceSpy = vi
      .spyOn(comp as unknown as { refreshWorkspaceInPlace: () => Promise<boolean> }, 'refreshWorkspaceInPlace')
      .mockResolvedValue(true);

    (comp as unknown as { onAutoSyncTick: () => void }).onAutoSyncTick();
    await vi.waitFor(() => {
      expect(listChannelsSpy).toHaveBeenCalledTimes(1);
      expect(refreshInPlaceSpy).toHaveBeenCalledTimes(1);
    });

    expect(syncAllSpy).not.toHaveBeenCalled();
    expect(comp.WorkspaceData.IsLoading).toBe(false);
    expect(comp.WorkspaceData.Accounts[0].LastBackgroundSyncAt).toBe('2026-12-30T10:05:00.000Z');
  });

  it('M11: detects admin toggling BackgroundSyncJobEnabled from true -> false even when timestamps are unchanged', async () => {
    const enabledAccount = makeAccount({ BackgroundSyncJobEnabled: true });
    const disabledAccount = makeAccount({ BackgroundSyncJobEnabled: false });

    const { comp } = makeHarness([enabledAccount]);
    vi.spyOn(InboxRemoteDataAdapter.prototype, 'ListChannels').mockResolvedValue({
      ChannelTypes: [],
      Accounts: [disabledAccount],
    });
    const refreshInPlaceSpy = vi
      .spyOn(comp as unknown as { refreshWorkspaceInPlace: () => Promise<boolean> }, 'refreshWorkspaceInPlace')
      .mockResolvedValue(true);

    (comp as unknown as { onAutoSyncTick: () => void }).onAutoSyncTick();
    await vi.waitFor(() => {
      expect(comp.WorkspaceData.Accounts[0].BackgroundSyncJobEnabled).toBe(false);
    });
    expect(refreshInPlaceSpy).toHaveBeenCalledTimes(1);
  });

  it('H11: polls ONLY uncovered accounts in foreground when a driver-scoped job covers Outlook but not Gmail', () => {
    const outlookCovered = makeAccount({ ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', BackgroundSyncJobEnabled: true });
    const gmailUncovered = makeAccount({
      ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
      DriverClass: 'GmailOAuth',
      BackgroundSyncJobEnabled: false,
    });
    const { comp } = makeHarness([outlookCovered, gmailUncovered]);
    const syncAllSpy = vi.spyOn(comp, 'SyncAllActiveAccounts').mockResolvedValue(undefined);

    (comp as unknown as { onAutoSyncTick: () => void }).onAutoSyncTick();
    expect(syncAllSpy).toHaveBeenCalledWith({
      Silent: true,
      AccountIDs: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2'],
    });
  });

  it('M12: drops stale quiet ListChannels completions when a permission revocation epoch advances mid-flight', async () => {
    const initialAccount = makeAccount();
    const staleAccount = makeAccount({ DisplayLabel: 'Stale Response After Revocation' });

    const { comp } = makeHarness([initialAccount]);
    let resolveChannels!: (v: { ChannelTypes: []; Accounts: InboxAccountModel[] }) => void;
    vi.spyOn(InboxRemoteDataAdapter.prototype, 'ListChannels').mockImplementation(
      () => new Promise((resolve) => { resolveChannels = resolve; }),
    );
    const refreshInPlaceSpy = vi
      .spyOn(comp as unknown as { refreshWorkspaceInPlace: () => Promise<boolean> }, 'refreshWorkspaceInPlace')
      .mockResolvedValue(true);

    const quietPromise = (comp as unknown as { refreshAccountsAndWorkspaceQuietly: (f: boolean) => Promise<void> }).refreshAccountsAndWorkspaceQuietly(true);
    // Permission revocation advances epoch before ListChannels resolves
    comp.InvalidatePreviewCache();
    refreshInPlaceSpy.mockClear();
    resolveChannels({ ChannelTypes: [], Accounts: [staleAccount] });
    await quietPromise;

    expect(comp.WorkspaceData.Accounts[0].DisplayLabel).toBe('Alice Outlook');
    expect(refreshInPlaceSpy).not.toHaveBeenCalled();
  });

  it('picks up server-side remote-invalidate pub/sub events with debounced zero-flash quiet refresh', async () => {
    vi.useFakeTimers();
    const account = makeAccount();
    const { comp } = makeHarness([account]);
    const listChannelsSpy = vi
      .spyOn(InboxRemoteDataAdapter.prototype, 'ListChannels')
      .mockResolvedValue({ ChannelTypes: [], Accounts: [account] });
    const refreshInPlaceSpy = vi
      .spyOn(comp as unknown as { refreshWorkspaceInPlace: () => Promise<boolean> }, 'refreshWorkspaceInPlace')
      .mockResolvedValue(true);
    const syncAllSpy = vi.spyOn(comp, 'SyncAllActiveAccounts').mockResolvedValue(undefined);

    (comp as unknown as { subscribeToSpaceGrantRevokedEvents: () => void }).subscribeToSpaceGrantRevokedEvents();
    MJGlobal.Instance.RaiseEvent({
      component: comp,
      event: MJEventType.ComponentEvent,
      eventCode: BaseEntity.BaseEventCode,
      args: {
        type: 'remote-invalidate',
        baseEntity: { EntityInfo: { Name: 'MJ: Inbox Threads' } },
      },
    });

    expect(listChannelsSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500);
    expect(listChannelsSpy).toHaveBeenCalledTimes(1);
    expect(refreshInPlaceSpy).toHaveBeenCalledTimes(1);
    expect(syncAllSpy).not.toHaveBeenCalled();
    expect(comp.WorkspaceData.IsLoading).toBe(false);

    comp.ngOnDestroy();
  });

  it('R2-M15 & R3-H09: excludes Slack, ReauthRequired, and future-cooled Throttled/Disconnected accounts, resumes expired Throttled accounts, and forwards Automatic: true on silent polls', async () => {
    const futureIso = new Date(Date.now() + 300_000).toISOString();
    const pastIso = new Date(Date.now() - 300_000).toISOString();

    const slackUncovered = makeAccount({
      ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
      DriverClass: 'Slack',
      BackgroundSyncJobEnabled: false,
    });
    const reauthUncovered = makeAccount({
      ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4',
      DriverClass: 'GmailOAuth',
      HealthStatus: 'ReauthRequired',
      BackgroundSyncJobEnabled: false,
    });
    const throttledFuture = makeAccount({
      ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5',
      DriverClass: 'OutlookGraph',
      HealthStatus: 'Throttled',
      NextBackgroundSyncAt: futureIso,
      BackgroundSyncJobEnabled: false,
    });
    const throttledExpired = makeAccount({
      ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa7',
      DriverClass: 'GmailOAuth',
      HealthStatus: 'Throttled',
      NextBackgroundSyncAt: pastIso,
      BackgroundSyncJobEnabled: false,
    });
    const disconnectedFuture = makeAccount({
      ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa8',
      DriverClass: 'OutlookGraph',
      HealthStatus: 'Disconnected',
      NextBackgroundSyncAt: futureIso,
      BackgroundSyncJobEnabled: false,
    });
    const healthyUncovered = makeAccount({
      ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6',
      DriverClass: 'TeamsDelegatedChat',
      HealthStatus: 'Healthy',
      BackgroundSyncJobEnabled: false,
    });

    const { comp } = makeHarness([
      slackUncovered,
      reauthUncovered,
      throttledFuture,
      throttledExpired,
      disconnectedFuture,
      healthyUncovered,
    ]);
    const syncAllSpy = vi.spyOn(comp, 'SyncAllActiveAccounts').mockResolvedValue(undefined);

    (comp as unknown as { onAutoSyncTick: () => void }).onAutoSyncTick();
    expect(syncAllSpy).toHaveBeenCalledWith({
      Silent: true,
      AccountIDs: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa7', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6'],
    });

    // Verify SyncAllActiveAccounts forwards Automatic: true ONLY when Silent: true
    syncAllSpy.mockRestore();
    const adapterSyncSpy = vi
      .spyOn(InboxRemoteDataAdapter.prototype, 'SyncAccount')
      .mockResolvedValue({ AccountID: healthyUncovered.ID, Success: true, SyncedThreads: 0, SyncedMessages: 0 });
    vi.spyOn(InboxRemoteDataAdapter.prototype, 'ListChannels').mockResolvedValue({
      ChannelTypes: [],
      Accounts: [healthyUncovered],
    });
    vi.spyOn(
      comp as unknown as { refreshWorkspaceInPlace: () => Promise<boolean> },
      'refreshWorkspaceInPlace',
    ).mockResolvedValue(true);

    await comp.SyncAllActiveAccounts({ Silent: true, AccountIDs: [healthyUncovered.ID] });
    expect(adapterSyncSpy).toHaveBeenCalledWith(healthyUncovered.ID, false, true);

    adapterSyncSpy.mockClear();
    await comp.SyncAllActiveAccounts({ Silent: false, AccountIDs: [healthyUncovered.ID] });
    expect(adapterSyncSpy).toHaveBeenCalledWith(healthyUncovered.ID, false, false);
  });

  it('R2-M10: refreshes coverage inside SyncAllActiveAccounts so enabling background sync stops future browser foreground polling without tab reload, and keeps probing empty workspaces', async () => {
    const uncoveredBefore = makeAccount({ BackgroundSyncJobEnabled: false });
    const coveredAfter = makeAccount({ BackgroundSyncJobEnabled: true });

    const { comp } = makeHarness([uncoveredBefore]);
    vi.spyOn(InboxRemoteDataAdapter.prototype, 'SyncAccount').mockResolvedValue({
      AccountID: uncoveredBefore.ID,
      Success: true,
      SyncedThreads: 0,
      SyncedMessages: 0,
    });
    vi.spyOn(InboxRemoteDataAdapter.prototype, 'ListChannels').mockResolvedValue({
      ChannelTypes: [],
      Accounts: [coveredAfter],
    });
    vi.spyOn(comp as unknown as { refreshWorkspaceInPlace: () => Promise<boolean> }, 'refreshWorkspaceInPlace').mockResolvedValue(true);

    await comp.SyncAllActiveAccounts({ Silent: true });
    expect(comp.WorkspaceData.Accounts[0].BackgroundSyncJobEnabled).toBe(true);

    const syncAllSpy = vi.spyOn(comp, 'SyncAllActiveAccounts');
    (comp as unknown as { onAutoSyncTick: () => void }).onAutoSyncTick();
    expect(syncAllSpy).not.toHaveBeenCalled();

    const emptyHarness = makeHarness([]);
    const emptyListSpy = vi
      .spyOn(InboxRemoteDataAdapter.prototype, 'ListChannels')
      .mockResolvedValue({ ChannelTypes: [], Accounts: [] });
    emptyListSpy.mockClear();
    (emptyHarness.comp as unknown as { onAutoSyncTick: () => void }).onAutoSyncTick();
    await vi.waitFor(() => {
      expect(emptyListSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('R2-M11: coalesces MJ: Inbox Accounts remote-invalidate into one thread reload, and rejects stale provider completions', async () => {
    vi.useFakeTimers();
    const account = makeAccount();
    const { comp } = makeHarness([account]);
    const listChannelsSpy = vi
      .spyOn(InboxRemoteDataAdapter.prototype, 'ListChannels')
      .mockResolvedValue({ ChannelTypes: [], Accounts: [account] });
    const refreshInPlaceSpy = vi
      .spyOn(comp as unknown as { refreshWorkspaceInPlace: () => Promise<boolean> }, 'refreshWorkspaceInPlace')
      .mockResolvedValue(true);

    (comp as unknown as { subscribeToSpaceGrantRevokedEvents: () => void }).subscribeToSpaceGrantRevokedEvents();
    MJGlobal.Instance.RaiseEvent({
      component: comp,
      event: MJEventType.ComponentEvent,
      eventCode: BaseEntity.BaseEventCode,
      args: {
        type: 'remote-invalidate',
        baseEntity: { EntityInfo: { Name: 'MJ: Inbox Accounts' } },
      },
    });
    expect(refreshInPlaceSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(listChannelsSpy).toHaveBeenCalledTimes(1);
    expect(refreshInPlaceSpy).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
    let resolveStale!: (v: { ChannelTypes: []; Accounts: InboxAccountModel[] }) => void;
    listChannelsSpy.mockImplementationOnce(() => new Promise((r) => { resolveStale = r; }));
    const stalePromise = (comp as unknown as { refreshAccountsAndWorkspaceQuietly: (f: boolean) => Promise<void> }).refreshAccountsAndWorkspaceQuietly(true);
    comp.Provider = { CurrentUser: { ID: '11111111-1111-4111-8111-111111111111', Name: 'Alice' } as UserInfo } as unknown as IMetadataProvider;
    resolveStale({ ChannelTypes: [], Accounts: [makeAccount({ DisplayLabel: 'Wrong Provider Account' })] });
    await stalePromise;
    expect(comp.WorkspaceData.Accounts[0].DisplayLabel).toBe('Alice Outlook');

    comp.ngOnDestroy();
  });

  it('R3-M13: drains pending quiet refresh after splitter drag completes, retries failed forced quiet refreshes, fingerprints presentation fields, and forwards selected-thread rehydration', async () => {
    vi.useFakeTimers();
    try {
      const account = makeAccount({ DisplayLabel: 'Original Label', DriverClass: 'OutlookGraph' });
      const { comp } = makeHarness([account]);
      let dragging = true;
      (comp as unknown as { workspaceComp: { IsDraggingSplitter: () => boolean } }).workspaceComp = {
        IsDraggingSplitter: () => dragging,
      };
      (comp as unknown as { activeSelectedThreadID: string | null }).activeSelectedThreadID = 'thr-selected-1';

      const listChannelsSpy = vi
        .spyOn(InboxRemoteDataAdapter.prototype, 'ListChannels')
        .mockRejectedValueOnce(new Error('Transient channel refresh error'))
        .mockResolvedValue({
          ChannelTypes: [],
          Accounts: [makeAccount({ DisplayLabel: 'Renamed Label', DriverClass: 'OutlookGraph' })],
        });
      const refreshInPlaceSpy = vi
        .spyOn(
          comp as unknown as {
            refreshWorkspaceInPlace: (quiet: boolean, forceRehydrateSelected?: boolean) => Promise<boolean>;
          },
          'refreshWorkspaceInPlace',
        )
        .mockResolvedValue(true);

      // 1. Fingerprint detects DisplayLabel and DriverClass changes
      const fpFn = (
        comp as unknown as { computeAccountsSyncFingerprint: (a: InboxAccountModel[]) => string }
      ).computeAccountsSyncFingerprint.bind(comp);
      expect(fpFn([makeAccount({ DisplayLabel: 'A' })])).not.toBe(fpFn([makeAccount({ DisplayLabel: 'B' })]));
      expect(fpFn([makeAccount({ DriverClass: 'OutlookGraph' })])).not.toBe(
        fpFn([makeAccount({ DriverClass: 'GmailOAuth' })]),
      );

      // 2. Event during drag queues pending refresh + drag-drain timer (even with auto-sync off)
      (comp as unknown as { scheduleQuietBackgroundRefresh: () => void }).scheduleQuietBackgroundRefresh();
      expect(listChannelsSpy).not.toHaveBeenCalled();

      // Still dragging after first poll -> does not fire yet
      await vi.advanceTimersByTimeAsync(300);
      expect(listChannelsSpy).not.toHaveBeenCalled();

      // Release drag -> drains pending forced refresh -> first ListChannels fails -> schedules bounded retry!
      dragging = false;
      await vi.advanceTimersByTimeAsync(300);
      expect(listChannelsSpy).toHaveBeenCalledTimes(1);
      expect(refreshInPlaceSpy).not.toHaveBeenCalled();

      // Advance past retry delay (1500ms) -> retry succeeds, updates DisplayLabel, and forwards forceRehydrateSelected=true!
      await vi.advanceTimersByTimeAsync(1600);
      expect(listChannelsSpy).toHaveBeenCalledTimes(2);
      expect(comp.WorkspaceData.Accounts[0].DisplayLabel).toBe('Renamed Label');
      expect(refreshInPlaceSpy).toHaveBeenCalledWith(true, true);

      comp.ngOnDestroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('R4-M08: retries forced quiet refresh when inner refreshWorkspaceInPlace returns false (thread-list failure) and resets retry counter only after full success', async () => {
    vi.useFakeTimers();
    try {
      const account = makeAccount({ DisplayLabel: 'Alice Outlook', DriverClass: 'OutlookGraph' });
      const { comp } = makeHarness([account]);

      const listChannelsSpy = vi.spyOn(InboxRemoteDataAdapter.prototype, 'ListChannels').mockResolvedValue({
        ChannelTypes: [],
        Accounts: [makeAccount({ DisplayLabel: 'Alice Outlook', DriverClass: 'OutlookGraph' })],
      });
      const refreshInPlaceSpy = vi
        .spyOn(
          comp as unknown as {
            refreshWorkspaceInPlace: (quiet: boolean, forceRehydrateSelected?: boolean) => Promise<boolean>;
          },
          'refreshWorkspaceInPlace',
        )
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);

      await (comp as unknown as { refreshAccountsAndWorkspaceQuietly: (f: boolean) => Promise<void> }).refreshAccountsAndWorkspaceQuietly(true);
      expect(listChannelsSpy).toHaveBeenCalledTimes(1);
      expect(refreshInPlaceSpy).toHaveBeenCalledTimes(1);
      expect((comp as unknown as { quietRefreshRetryCount: number }).quietRefreshRetryCount).toBe(1);

      await vi.advanceTimersByTimeAsync(1600);
      expect(listChannelsSpy).toHaveBeenCalledTimes(2);
      expect(refreshInPlaceSpy).toHaveBeenCalledTimes(2);
      expect((comp as unknown as { quietRefreshRetryCount: number }).quietRefreshRetryCount).toBe(0);

      comp.ngOnDestroy();
    } finally {
      vi.useRealTimers();
    }
  });
});
