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
    ChannelName: 'Outlook',
    ChannelDisplayName: 'Microsoft Outlook',
    ChannelKind: 'Email',
    DisplayLabel: 'Alice Outlook',
    ExternalAddress: 'alice@example.com',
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
    EffectiveSyncLookbackDays: 30,
    OrgMaxSyncLookbackDays: 90,
    ...overrides,
  };
}

function makeHarness(accounts: InboxAccountModel[]) {
  const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() };
  const injector = Injector.create({ providers: [{ provide: ChangeDetectorRef, useValue: cdr }] });
  const comp = runInInjectionContext(injector, () => new MJInboxConnectedWorkspaceComponent());
  const provider = {
    CurrentUser: { ID: '11111111-1111-4111-8111-111111111111', Name: 'Alice' } as UserInfo,
  } as unknown as IMetadataProvider;
  comp.Provider = provider;
  comp.IsLoading = false;
  comp.WorkspaceData = {
    ...comp.WorkspaceData,
    Accounts: accounts,
  };
  (comp as unknown as { isLoaded: boolean }).isLoaded = true;
  return { comp, cdr, provider };
}

describe('MJInboxConnectedWorkspaceComponent open-browser background sync coexistence', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('skips foreground Inbox.SyncAccount and runs zero-flash quiet refresh when BackgroundSyncJobEnabled is true', async () => {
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
      .spyOn(comp as unknown as { refreshWorkspaceInPlace: () => Promise<void> }, 'refreshWorkspaceInPlace')
      .mockResolvedValue(undefined);

    (comp as unknown as { onAutoSyncTick: () => void }).onAutoSyncTick();
    await vi.waitFor(() => {
      expect(listChannelsSpy).toHaveBeenCalledTimes(1);
      expect(refreshInPlaceSpy).toHaveBeenCalledTimes(1);
    });

    expect(syncAllSpy).not.toHaveBeenCalled();
    expect(comp.IsLoading).toBe(false);
    expect(comp.WorkspaceData.Accounts[0].LastBackgroundSyncAt).toBe('2026-12-30T10:05:00.000Z');
  });

  it('does NOT trigger a workspace reload when ListChannels sync fingerprint is unchanged', async () => {
    const account = makeAccount();
    const { comp } = makeHarness([account]);
    const syncAllSpy = vi.spyOn(comp, 'SyncAllActiveAccounts').mockResolvedValue(undefined);
    const listChannelsSpy = vi
      .spyOn(InboxRemoteDataAdapter.prototype, 'ListChannels')
      .mockResolvedValue({ ChannelTypes: [], Accounts: [account] });
    const refreshInPlaceSpy = vi
      .spyOn(comp as unknown as { refreshWorkspaceInPlace: () => Promise<void> }, 'refreshWorkspaceInPlace')
      .mockResolvedValue(undefined);

    (comp as unknown as { onAutoSyncTick: () => void }).onAutoSyncTick();
    await vi.waitFor(() => {
      expect(listChannelsSpy).toHaveBeenCalledTimes(1);
    });
    expect(syncAllSpy).not.toHaveBeenCalled();
    expect(refreshInPlaceSpy).not.toHaveBeenCalled();
    expect(comp.IsLoading).toBe(false);
  });

  it('falls back to silent foreground SyncAllActiveAccounts when BackgroundSyncJobEnabled is false', () => {
    const account = makeAccount({ BackgroundSyncJobEnabled: false });
    const { comp } = makeHarness([account]);
    const syncAllSpy = vi.spyOn(comp, 'SyncAllActiveAccounts').mockResolvedValue(undefined);

    (comp as unknown as { onAutoSyncTick: () => void }).onAutoSyncTick();
    expect(syncAllSpy).toHaveBeenCalledWith({ Silent: true });
  });

  it('picks up server-side remote-invalidate pub/sub events with debounced zero-flash quiet refresh', async () => {
    vi.useFakeTimers();
    const account = makeAccount();
    const { comp } = makeHarness([account]);
    const listChannelsSpy = vi
      .spyOn(InboxRemoteDataAdapter.prototype, 'ListChannels')
      .mockResolvedValue({ ChannelTypes: [], Accounts: [account] });
    const refreshInPlaceSpy = vi
      .spyOn(comp as unknown as { refreshWorkspaceInPlace: () => Promise<void> }, 'refreshWorkspaceInPlace')
      .mockResolvedValue(undefined);
    const syncAllSpy = vi.spyOn(comp, 'SyncAllActiveAccounts').mockResolvedValue(undefined);

    // Subscribe component to MJGlobal event bus like ngOnInit does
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

    // Debounced — should not fire immediately
    expect(listChannelsSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1500);
    expect(listChannelsSpy).toHaveBeenCalledTimes(1);
    expect(refreshInPlaceSpy).toHaveBeenCalledTimes(1);
    expect(syncAllSpy).not.toHaveBeenCalled();
    expect(comp.IsLoading).toBe(false);

    comp.ngOnDestroy();
  });
});
