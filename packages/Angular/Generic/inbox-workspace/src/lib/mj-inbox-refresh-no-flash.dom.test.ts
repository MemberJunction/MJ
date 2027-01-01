// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseEntity, type IMetadataProvider, type RemoteOpResult } from '@memberjunction/core';
import { MJInboxAccountEntity, type MJSchedulingEventTypeEntity } from '@memberjunction/core-entities';
import { MJEventType, MJGlobal } from '@memberjunction/global';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJInboxConnectedWorkspaceComponent } from './mj-inbox-connected-workspace.component';
import { MJInboxRecordTimelineComponent } from './mj-inbox-record-timeline.component';
import { MJInboxSchedulingPanelComponent } from './mj-inbox-scheduling-panel.component';

function flushMicrotasks(ticks = 6): Promise<void> {
  let p = Promise.resolve();
  for (let i = 0; i < ticks; i++) {
    p = p.then(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  }
  return p;
}

const CH_ID = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACCT_ID = '22222222-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const THR_1_ID = '33333333-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const THR_2_ID = '44444444-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const THR_3_ID = '55555555-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MSG_1_ID = '66666666-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeRawChannelTypes() {
  return [
    {
      ID: CH_ID,
      Name: 'Outlook',
      DisplayName: 'Outlook Mail',
      DriverClass: 'OutlookGraph',
      Category: 'FirstParty',
      AuthMode: 'OAuthDelegated',
      Icon: 'fa-solid fa-envelope',
      IsActive: true,
    },
  ];
}

function makeRawAccount(overrides: Record<string, unknown> = {}) {
  return {
    ID: ACCT_ID,
    ChannelTypeID: CH_ID,
    ChannelTypeName: 'Outlook',
    DriverClass: 'OutlookGraph',
    Category: 'FirstParty',
    DisplayLabel: 'Work Outlook',
    AddressOrHandle: 'amith@example.com',
    AccountScope: 'Personal',
    HealthStatus: 'Healthy',
    IsActive: true,
    LastSyncedAt: '2026-12-30T10:00:00.000Z',
    LastBackgroundSyncAt: '2026-12-30T10:00:00.000Z',
    NextBackgroundSyncAt: '2026-12-30T10:05:00.000Z',
    BackgroundSyncJobEnabled: true,
    ...overrides,
  };
}

function makeRawThread(id: string, subject: string, lastActivityAt: string) {
  return {
    ID: id,
    AccountID: ACCT_ID,
    Subject: subject,
    Snippet: `Snippet for ${subject}`,
    SenderName: `Sender ${subject}`,
    SenderAddress: `sender-${id.slice(0, 4)}@external.org`,
    Status: 'Open',
    IsRead: false,
    IsStarred: false,
    NeedsReply: true,
    MessageCount: 1,
    LastMessageAt: lastActivityAt,
    LastActivityAt: lastActivityAt,
  };
}

function makeHydratedThreadOutput(id: string, subject: string, lastActivityAt: string) {
  return {
    Found: true,
    ThreadJSON: JSON.stringify(makeRawThread(id, subject, lastActivityAt)),
    MessagesJSON: JSON.stringify([
      {
        ID: MSG_1_ID,
        ThreadID: id,
        Direction: 'Inbound',
        MessageKind: 'Original',
        SenderName: `Sender ${subject}`,
        SenderAddress: `sender-${id.slice(0, 4)}@external.org`,
        RecipientsJSON: JSON.stringify([
          { Name: 'Amith', Address: 'amith@example.com', Role: 'To', IsExternal: false },
        ]),
        Subject: subject,
        BodyPlainText: `Plain body for ${subject}`,
        BodyHTML: `<p>Rich body for <strong>${subject}</strong></p>`,
        SentOrReceivedAt: lastActivityAt,
        IsExternalAudience: true,
        OutboxState: 'None',
      },
    ]),
    LinksJSON: '[]',
    ReanchoredLinksJSON: '[]',
    TagsJSON: '[]',
    AudienceHash: 'hmac-test',
  };
}

function createMockEventType(overrides: Partial<MJSchedulingEventTypeEntity> = {}): MJSchedulingEventTypeEntity {
  const rec: Record<string, unknown> = {
    ID: 'et-00000000-0000-0000-0000-000000000001',
    OwnerUserID: '11111111-1111-4111-8111-111111111111',
    HostPoolID: '22222222-2222-4222-8222-222222222222',
    ProfileSlug: 'amith',
    EventSlug: 'intro-call',
    Name: '30-Min Intro Call',
    Description: 'Architecture sync',
    HostMode: 'OneOnOne',
    DefaultDurationMinutes: 30,
    AllowedDurationsJSON: '[30, 45]',
    BufferBeforeMinutes: 10,
    BufferAfterMinutes: 10,
    RollingHorizonDays: 14,
    LocationMode: 'Teams',
    Status: 'Published',
    Save: vi.fn(async () => true),
    ...overrides,
  };
  return rec as unknown as MJSchedulingEventTypeEntity;
}

describe('Unified Inbox zero-flash stale-while-revalidate refresh regressions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('shows initial loading state on first empty load, then preserves DOM nodes, selected iframe, and rail during Refresh()', async () => {
    let listCallCount = 0;
    let releaseFirstList!: (res: RemoteOpResult<unknown>) => void;
    let releaseSecondList!: (res: RemoteOpResult<unknown>) => void;

    const provider = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: { ID: '11111111-1111-4111-8111-111111111111', Name: 'Amith', Email: 'amith@example.com' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
      RouteOperation: vi.fn((key: string, input?: Record<string, unknown>): Promise<RemoteOpResult<unknown>> => {
        if (key === 'Inbox.ListChannels') {
          return Promise.resolve({
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify(makeRawChannelTypes()),
              AccountsJSON: JSON.stringify([makeRawAccount()]),
            },
          });
        }
        if (key === 'Inbox.ListThreads') {
          listCallCount++;
          if (listCallCount === 1) {
            return new Promise<RemoteOpResult<unknown>>((resolve) => {
              releaseFirstList = resolve;
            });
          }
          if (listCallCount === 2) {
            return new Promise<RemoteOpResult<unknown>>((resolve) => {
              releaseSecondList = resolve;
            });
          }
          return Promise.resolve({
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                makeRawThread(THR_3_ID, 'New Thread 3', '2026-12-30T11:00:00.000Z'),
                makeRawThread(THR_1_ID, 'Thread One', '2026-12-30T10:00:00.000Z'),
                makeRawThread(THR_2_ID, 'Thread Two', '2026-12-30T09:00:00.000Z'),
              ]),
              TotalCount: 3,
            },
          });
        }
        if (key === 'Inbox.GetThread') {
          const id = String(input?.['ThreadID'] ?? THR_1_ID);
          return Promise.resolve({
            Success: true,
            ResultCode: 'SUCCESS',
            Output: makeHydratedThreadOutput(id, 'Thread One', '2026-12-30T10:00:00.000Z'),
          });
        }
        if (key === 'Inbox.GetGovernance') {
          return Promise.resolve({
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { EffectivePolicyJSON: null, LockedByTierJSON: '{}' },
          });
        }
        return Promise.resolve({ Success: true, ResultCode: 'SUCCESS', Output: {} });
      }),
    } as unknown as IMetadataProvider;

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const comp = fixture.componentInstance;
    const el = fixture.nativeElement as HTMLElement;

    try {
      await flushMicrotasks();
      fixture.detectChanges();

      // 1. Initial empty load MUST report IsLoading = true (not IsRefreshing)
      expect(comp.WorkspaceData.IsLoading).toBe(true);
      expect(comp.WorkspaceData.IsRefreshing).toBe(false);

      releaseFirstList({
        Success: true,
        ResultCode: 'SUCCESS',
        Output: {
          ThreadsJSON: JSON.stringify([
            makeRawThread(THR_1_ID, 'Thread One', '2026-12-30T10:00:00.000Z'),
            makeRawThread(THR_2_ID, 'Thread Two', '2026-12-30T09:00:00.000Z'),
          ]),
          TotalCount: 2,
        },
      });
      await flushMicrotasks();
      fixture.detectChanges();

      expect(comp.WorkspaceData.IsLoading).toBe(false);
      expect(comp.WorkspaceData.IsRefreshing).toBe(false);

      const railBefore = el.querySelector('aside.mj-inbox-rail');
      const syncBtnBefore = el.querySelector<HTMLButtonElement>('[data-testid="inbox-sync-all-btn"]');
      const row1Before = el.querySelector<HTMLButtonElement>(`[data-testid="inbox-thread-row-${THR_1_ID}"]`);
      const row2Before = el.querySelector<HTMLButtonElement>(`[data-testid="inbox-thread-row-${THR_2_ID}"]`);
      const iframeBefore = el.querySelector<HTMLIFrameElement>('iframe.mj-inbox-sandbox-frame');
      expect(railBefore).toBeTruthy();
      expect(syncBtnBefore).toBeTruthy();
      expect(row1Before).toBeTruthy();
      expect(row2Before).toBeTruthy();
      expect(iframeBefore).toBeTruthy();

      // 2. Trigger Refresh() while data & selected message are already displayed
      const refreshPromise = comp.Refresh();
      await flushMicrotasks();
      fixture.detectChanges();

      // Stale-while-revalidate: IsLoading stays FALSE, IsRefreshing is TRUE, ZERO skeleton/spinner flash!
      expect(comp.WorkspaceData.IsLoading).toBe(false);
      expect(comp.WorkspaceData.IsRefreshing).toBe(true);
      expect(el.querySelector('aside.mj-inbox-rail')).toBe(railBefore);
      expect(el.querySelector('[data-testid="inbox-sync-all-btn"]')).toBe(syncBtnBefore);
      expect(syncBtnBefore?.querySelector('i.fa-spin')).toBeTruthy();
      expect(el.querySelector(`[data-testid="inbox-thread-row-${THR_1_ID}"]`)).toBe(row1Before);
      expect(el.querySelector(`[data-testid="inbox-thread-row-${THR_2_ID}"]`)).toBe(row2Before);
      expect(el.querySelector('iframe.mj-inbox-sandbox-frame')).toBe(iframeBefore);
      expect(el.querySelector('[data-testid="inbox-onboarding-empty"]')).toBeNull();

      // 3. Complete Refresh() with an additional newly synced thread
      releaseSecondList({
        Success: true,
        ResultCode: 'SUCCESS',
        Output: {
          ThreadsJSON: JSON.stringify([
            makeRawThread(THR_3_ID, 'New Thread 3', '2026-12-30T11:00:00.000Z'),
            makeRawThread(THR_1_ID, 'Thread One', '2026-12-30T10:00:00.000Z'),
            makeRawThread(THR_2_ID, 'Thread Two', '2026-12-30T09:00:00.000Z'),
          ]),
          TotalCount: 3,
        },
      });
      await refreshPromise;
      await flushMicrotasks();
      fixture.detectChanges();

      expect(comp.WorkspaceData.IsLoading).toBe(false);
      expect(comp.WorkspaceData.IsRefreshing).toBe(false);
      expect(el.querySelector('[data-testid="inbox-sync-all-btn"] i.fa-spin')).toBeNull();
      expect(el.querySelector(`[data-testid="inbox-thread-row-${THR_3_ID}"]`)).toBeTruthy();
      expect(el.querySelector(`[data-testid="inbox-thread-row-${THR_1_ID}"]`)).toBe(row1Before);
      expect(el.querySelector(`[data-testid="inbox-thread-row-${THR_2_ID}"]`)).toBe(row2Before);
      expect(el.querySelector('iframe.mj-inbox-sandbox-frame')).toBe(iframeBefore);
    } finally {
      fixture.destroy();
    }
  });

  it('applies MJ: Inbox Accounts remote-invalidate silently without scrubbing rendered threads, while still failing closed on deactivation/deletion', async () => {
    vi.useFakeTimers();
    let currentAccount = makeRawAccount();

    const provider = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: { ID: '11111111-1111-4111-8111-111111111111', Name: 'Amith', Email: 'amith@example.com' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
      RouteOperation: vi.fn(async (key: string): Promise<RemoteOpResult<unknown>> => {
        if (key === 'Inbox.ListChannels') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify(makeRawChannelTypes()),
              AccountsJSON: JSON.stringify([currentAccount]),
            },
          };
        }
        if (key === 'Inbox.ListThreads') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                makeRawThread(THR_1_ID, 'Important Proposal', '2026-12-30T10:00:00.000Z'),
              ]),
              TotalCount: 1,
            },
          };
        }
        if (key === 'Inbox.GetThread') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: makeHydratedThreadOutput(THR_1_ID, 'Important Proposal', '2026-12-30T10:00:00.000Z'),
          };
        }
        if (key === 'Inbox.GetGovernance') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { EffectivePolicyJSON: null, LockedByTierJSON: '{}' },
          };
        }
        return { Success: true, ResultCode: 'SUCCESS', Output: {} };
      }),
    } as unknown as IMetadataProvider;

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const comp = fixture.componentInstance;
    const el = fixture.nativeElement as HTMLElement;

    try {
      await vi.advanceTimersByTimeAsync(50);
      fixture.detectChanges();

      const row1Before = el.querySelector(`[data-testid="inbox-thread-row-${THR_1_ID}"]`);
      const iframeBefore = el.querySelector('iframe.mj-inbox-sandbox-frame');
      expect(row1Before?.textContent).toContain('Important Proposal');
      expect(iframeBefore).toBeTruthy();

      // 1. Background sync updates LastBackgroundSyncAt and fires remote-invalidate on MJ: Inbox Accounts
      currentAccount = makeRawAccount({
        LastSyncedAt: '2026-12-30T10:05:00.000Z',
        LastBackgroundSyncAt: '2026-12-30T10:05:00.000Z',
        NextBackgroundSyncAt: '2026-12-30T10:10:00.000Z',
      });
      MJGlobal.Instance.RaiseEvent({
        component: {},
        event: MJEventType.ComponentEvent,
        eventCode: BaseEntity.BaseEventCode,
        args: {
          type: 'remote-invalidate',
          baseEntity: { EntityInfo: { Name: 'MJ: Inbox Accounts' } },
        },
      });
      fixture.detectChanges();

      // MUST NOT scrub threads to blank during the 800ms debounce window!
      expect(comp.WorkspaceData.Threads[0]?.Subject).toBe('Important Proposal');
      expect(comp.WorkspaceData.Threads[0]?.Messages.length).toBe(1);
      expect(el.querySelector(`[data-testid="inbox-thread-row-${THR_1_ID}"]`)).toBe(row1Before);
      expect(el.querySelector('iframe.mj-inbox-sandbox-frame')).toBe(iframeBefore);

      // Advance past debounce -> silent refresh applies updated timestamp with ZERO DOM flash!
      await vi.advanceTimersByTimeAsync(1000);
      fixture.detectChanges();
      expect(comp.WorkspaceData.Accounts[0]?.LastBackgroundSyncAt).toBe('2026-12-30T10:05:00.000Z');
      expect(comp.WorkspaceData.IsLoading).toBe(false);
      expect(el.querySelector(`[data-testid="inbox-thread-row-${THR_1_ID}"]`)).toBe(row1Before);
      expect(el.querySelector('iframe.mj-inbox-sandbox-frame')).toBe(iframeBefore);

      // 2. Real account deactivation returned by ListChannels MUST still trigger fail-closed InvalidatePreviewCache() and scrub!
      const invalidateSpy = vi.spyOn(comp, 'InvalidatePreviewCache');
      currentAccount = makeRawAccount({ IsActive: false });
      MJGlobal.Instance.RaiseEvent({
        component: {},
        event: MJEventType.ComponentEvent,
        eventCode: BaseEntity.BaseEventCode,
        args: {
          type: 'remote-invalidate',
          baseEntity: { EntityInfo: { Name: 'MJ: Inbox Accounts' } },
        },
      });
      await vi.advanceTimersByTimeAsync(1000);
      expect(invalidateSpy).toHaveBeenCalledTimes(1);
      expect(comp.WorkspaceData.Accounts[0]?.IsActive).toBe(false);

      // 3. Local save deactivating an MJ: Inbox Accounts record MUST trigger immediate fail-closed InvalidatePreviewCache()
      invalidateSpy.mockClear();
      const deactivatedAccountEntity = Object.defineProperties(
        Object.create(MJInboxAccountEntity.prototype) as MJInboxAccountEntity,
        {
          EntityInfo: { value: { Name: 'MJ: Inbox Accounts' } },
          ID: { value: '99999999-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
          IsActive: { value: false },
        },
      );
      MJGlobal.Instance.RaiseEvent({
        component: {},
        event: MJEventType.ComponentEvent,
        eventCode: BaseEntity.BaseEventCode,
        args: {
          type: 'save',
          baseEntity: deactivatedAccountEntity,
        },
      });
      expect(invalidateSpy).toHaveBeenCalledTimes(1);

      // 4. Account deletion MUST trigger immediate fail-closed InvalidatePreviewCache()
      invalidateSpy.mockClear();
      MJGlobal.Instance.RaiseEvent({
        component: {},
        event: MJEventType.ComponentEvent,
        eventCode: BaseEntity.BaseEventCode,
        args: {
          type: 'delete',
          baseEntity: { EntityInfo: { Name: 'MJ: Inbox Accounts' } },
        },
      });
      expect(invalidateSpy).toHaveBeenCalledTimes(1);
    } finally {
      fixture.destroy();
    }
  });

  it('prevents duplicate trailing refresh after SyncAllActiveAccounts when SyncAccount triggers remote-invalidate pushes', async () => {
    let listChannelsCalls = 0;
    let listThreadsCalls = 0;

    const provider = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: { ID: '11111111-1111-4111-8111-111111111111', Name: 'Amith', Email: 'amith@example.com' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
      RouteOperation: vi.fn(async (key: string): Promise<RemoteOpResult<unknown>> => {
        if (key === 'Inbox.ListChannels') {
          listChannelsCalls++;
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify(makeRawChannelTypes()),
              AccountsJSON: JSON.stringify([makeRawAccount({ BackgroundSyncJobEnabled: false })]),
            },
          };
        }
        if (key === 'Inbox.ListThreads') {
          listThreadsCalls++;
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                makeRawThread(THR_1_ID, 'Steady Thread', '2026-12-30T10:00:00.000Z'),
              ]),
              TotalCount: 1,
            },
          };
        }
        if (key === 'Inbox.GetThread') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: makeHydratedThreadOutput(THR_1_ID, 'Steady Thread', '2026-12-30T10:00:00.000Z'),
          };
        }
        if (key === 'Inbox.SyncAccount') {
          // Simulate server-side pubsub invalidation emitted during our own SyncAccount call
          MJGlobal.Instance.RaiseEvent({
            component: {},
            event: MJEventType.ComponentEvent,
            eventCode: BaseEntity.BaseEventCode,
            args: {
              type: 'remote-invalidate',
              baseEntity: { EntityInfo: { Name: 'MJ: Inbox Accounts' } },
            },
          });
          MJGlobal.Instance.RaiseEvent({
            component: {},
            event: MJEventType.ComponentEvent,
            eventCode: BaseEntity.BaseEventCode,
            args: {
              type: 'remote-invalidate',
              baseEntity: { EntityInfo: { Name: 'MJ: Inbox Threads' } },
            },
          });
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { Success: true, AccountID: ACCT_ID, SyncedThreads: 0, SyncedMessages: 0 },
          };
        }
        if (key === 'Inbox.GetGovernance') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { EffectivePolicyJSON: null, LockedByTierJSON: '{}' },
          };
        }
        return { Success: true, ResultCode: 'SUCCESS', Output: {} };
      }),
    } as unknown as IMetadataProvider;

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const el = fixture.nativeElement as HTMLElement;

    try {
      await flushMicrotasks();
      fixture.detectChanges();

      const railBefore = el.querySelector('aside.mj-inbox-rail');
      const syncBtnBefore = el.querySelector<HTMLButtonElement>('[data-testid="inbox-sync-all-btn"]')!;
      const row1Before = el.querySelector(`[data-testid="inbox-thread-row-${THR_1_ID}"]`);
      const iframeBefore = el.querySelector('iframe.mj-inbox-sandbox-frame');

      const channelsBefore = listChannelsCalls;
      const threadsBefore = listThreadsCalls;

      syncBtnBefore.click();
      await flushMicrotasks(10);
      fixture.detectChanges();

      // Left rail, sync button, row, and iframe MUST keep exact DOM identity with zero duplicate refresh!
      expect(el.querySelector('aside.mj-inbox-rail')).toBe(railBefore);
      expect(el.querySelector('[data-testid="inbox-sync-all-btn"]')).toBe(syncBtnBefore);
      expect(el.querySelector(`[data-testid="inbox-thread-row-${THR_1_ID}"]`)).toBe(row1Before);
      expect(el.querySelector('iframe.mj-inbox-sandbox-frame')).toBe(iframeBefore);
      expect(listChannelsCalls - channelsBefore).toBe(1);
      expect(listThreadsCalls - threadsBefore).toBe(1);
    } finally {
      fixture.destroy();
    }
  });

  it('keeps Scheduling panel availability and booking links rendered during manual refresh while still showing initial empty skeletons', async () => {
    let availCall = 0;
    let releaseAvail1!: (res: RemoteOpResult<unknown>) => void;
    let releaseAvail2!: (res: RemoteOpResult<unknown>) => void;
    let bookingCall = 0;
    let releaseBooking1!: (res: { Success: boolean; Results: MJSchedulingEventTypeEntity[]; TotalRowCount: number }) => void;
    let releaseBooking2!: (res: { Success: boolean; Results: MJSchedulingEventTypeEntity[]; TotalRowCount: number }) => void;

    const liveAvailabilityPayload: RemoteOpResult<unknown> = {
      Success: true,
      ResultCode: 'SUCCESS',
      Output: {
        Success: true,
        DateIso: '2026-12-30',
        TimeZone: 'America/Chicago',
        Perspective: 'Owner',
        Accounts: [
          {
            ID: 'cal-acct-1',
            ProviderKey: 'MicrosoftGraph',
            AccountIdentifier: 'amith@example.com',
            CalendarID: 'primary',
            DisplayName: 'Work Calendar',
            IncludeInFreeBusy: true,
            AvailabilityScope: 'Both',
            ConflictCheckOnly: false,
            IsDefaultWriteTarget: true,
            BlockTentative: true,
            ShadowSyncEnabled: false,
          },
        ],
        BusyBlocks: [],
        RecommendedSlots: [
          {
            StartIso: '2026-12-30T15:00:00.000Z',
            EndIso: '2026-12-30T15:30:00.000Z',
            Score: 95,
            Label: '9:00 AM - 9:30 AM',
            Reasons: ['All calendars clear'],
          },
        ],
      },
    };

    const provider = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: { ID: '11111111-1111-4111-8111-111111111111', Name: 'Amith', Email: 'amith@example.com' },
      RunView: vi.fn((params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Scheduling Event Types') {
          bookingCall++;
          if (bookingCall === 1) {
            return new Promise((resolve) => {
              releaseBooking1 = resolve;
            });
          }
          return new Promise((resolve) => {
            releaseBooking2 = resolve;
          });
        }
        return Promise.resolve({ Success: true, Results: [], TotalRowCount: 0 });
      }),
      RouteOperation: vi.fn((key: string): Promise<RemoteOpResult<unknown>> => {
        if (key === 'Inbox.GetUnifiedAvailability') {
          availCall++;
          if (availCall === 1) {
            return new Promise((resolve) => {
              releaseAvail1 = resolve;
            });
          }
          return new Promise((resolve) => {
            releaseAvail2 = resolve;
          });
        }
        return Promise.resolve({
          Success: true,
          ResultCode: 'SUCCESS',
          Output: { ChannelTypesJSON: '[]', AccountsJSON: '[]', ConnectedAccountsJSON: '[]' },
        });
      }),
    } as unknown as IMetadataProvider;

    const fixture = RenderComponentFixture(MJInboxSchedulingPanelComponent, {
      imports: [MJInboxSchedulingPanelComponent],
      inputs: { Provider: provider },
    });
    const el = fixture.nativeElement as HTMLElement;

    try {
      // 1. Initial availability load shows skeleton
      expect(el.querySelector('[data-testid="sched-availability-skeleton"]')).toBeTruthy();

      releaseAvail1(liveAvailabilityPayload);
      await flushMicrotasks();
      fixture.detectChanges();

      expect(el.querySelector('[data-testid="sched-availability-skeleton"]')).toBeNull();
      const dispatchBarBefore = el.querySelector('[data-testid="sched-dispatch-inputs"]');
      const teamHost = el.querySelector<HTMLElement>('[data-scheduling-host="team"]')!;
      expect(dispatchBarBefore).toBeTruthy();
      expect(teamHost.hidden).toBe(false);

      // 2. Refresh availability while already loaded -> NO skeleton flash, existing scheduler stays visible, icon spins!
      const refreshAvailBtn = el.querySelector<HTMLButtonElement>('[data-testid="sched-refresh-availability-btn"]')!;
      refreshAvailBtn.click();
      fixture.detectChanges();

      expect(el.querySelector('[data-testid="sched-availability-skeleton"]')).toBeNull();
      expect(el.querySelector('[data-testid="sched-dispatch-inputs"]')).toBe(dispatchBarBefore);
      expect(teamHost.hidden).toBe(false);
      expect(refreshAvailBtn.querySelector('i.fa-spin')).toBeTruthy();

      releaseAvail2(liveAvailabilityPayload);
      await flushMicrotasks();
      fixture.detectChanges();
      expect(refreshAvailBtn.querySelector('i.fa-spin')).toBeNull();

      // 3. Changing date (different availability scope) MUST show skeleton so stale slots from another date are not clickable
      const nextDayBtn = el.querySelector<HTMLButtonElement>('button[aria-label="Next day"]')!;
      nextDayBtn.click();
      fixture.detectChanges();
      expect(el.querySelector('[data-testid="sched-availability-skeleton"]')).toBeTruthy();

      // 4. Switch to Booking Links -> initial empty load shows skeleton
      el.querySelector<HTMLButtonElement>('[data-testid="sched-subtab-booking"]')!.click();
      fixture.detectChanges();
      expect(el.querySelector('[data-testid="sched-booking-skeleton"]')).toBeTruthy();

      const link = createMockEventType();
      releaseBooking1({ Success: true, Results: [link], TotalRowCount: 1 });
      await flushMicrotasks();
      fixture.detectChanges();

      expect(el.querySelector('[data-testid="sched-booking-skeleton"]')).toBeNull();
      const linkCardBefore = el.querySelector('[data-testid="sched-booking-link-card"]');
      expect(linkCardBefore).toBeTruthy();

      // 4. Refresh Booking Links while cards are displayed -> NO skeleton flash, card preserved, icon spins!
      const refreshLinksBtn = el.querySelector<HTMLButtonElement>('[data-testid="sched-refresh-booking-links-btn"]')!;
      refreshLinksBtn.click();
      fixture.detectChanges();

      expect(el.querySelector('[data-testid="sched-booking-skeleton"]')).toBeNull();
      expect(el.querySelector('[data-testid="sched-booking-link-card"]')).toBe(linkCardBefore);
      expect(refreshLinksBtn.querySelector('i.fa-spin')).toBeTruthy();

      releaseBooking2({ Success: true, Results: [link], TotalRowCount: 1 });
      await flushMicrotasks();
      fixture.detectChanges();
      expect(refreshLinksBtn.querySelector('i.fa-spin')).toBeNull();
      expect(el.querySelector('[data-testid="sched-booking-link-card"]')).toBe(linkCardBefore);
    } finally {
      fixture.destroy();
    }
  });

  it('keeps MJInboxRecordTimelineComponent snapshots intact on same-target refresh while still clearing immediately on target switch', async () => {
    let call = 0;
    const resolvers: Array<(res: RemoteOpResult<unknown>) => void> = [];
    const provider = {
      Entities: [{ ID: 'ent-members', Name: 'Members' }],
      EntityByName: (name: string) => (name === 'Members' ? { ID: 'ent-members', Name: 'Members' } : undefined),
      CurrentUser: { ID: '11111111-1111-4111-8111-111111111111', Name: 'Amith', Email: 'amith@example.com' },
      RouteOperation: vi.fn(() => {
        call++;
        return new Promise<RemoteOpResult<unknown>>((resolve) => {
          resolvers.push(resolve);
        });
      }),
    } as unknown as IMetadataProvider;

    const fixture = RenderComponentFixture(MJInboxRecordTimelineComponent, {
      imports: [MJInboxRecordTimelineComponent],
      inputs: { Provider: provider, EntityName: 'Members', RecordID: 'rec-1' },
    });
    const comp = fixture.componentInstance;
    const el = fixture.nativeElement as HTMLElement;

    try {
      await flushMicrotasks();
      fixture.detectChanges();
      expect(call).toBe(1);
      expect(el.querySelector('[data-testid="inbox-timeline-loading"]')).toBeTruthy();

      resolvers[0]!({
        Success: true,
        ResultCode: 'SUCCESS',
        Output: {
          Allowed: true,
          SnapshotsJSON: JSON.stringify([
            {
              LinkID: 'snap-1',
              TargetEntityID: 'ent-members',
              TargetRecordID: 'rec-1',
              AccessibleThreadID: THR_1_ID,
              SinkRecordID: 'sink-snap-1',
              SinkDriverClass: 'CoreInboxSnapshot',
              SinkDisplayName: 'CRM Timeline',
              RedactedSnapshotText: 'Redacted summary #1',
              PreflightWarningsJSON: '[]',
              PromotedAt: '2026-12-30T10:00:00.000Z',
              RedactionCount: 1,
            },
          ]),
        },
      });
      await flushMicrotasks();
      fixture.detectChanges();

      const snapElBefore = el.querySelector('[data-testid="inbox-timeline-item-snap-1"]');
      expect(snapElBefore).toBeTruthy();
      expect(el.querySelector('[data-testid="inbox-timeline-loading"]')).toBeNull();

      // Same-target refresh MUST keep existing snapshot in DOM without flashing loading placeholder
      const refreshPromise = comp.LoadSnapshots();
      fixture.detectChanges();
      expect(comp.IsLoading).toBe(false);
      expect(comp.IsRefreshing).toBe(true);
      expect(el.querySelector('[data-testid="inbox-timeline-loading"]')).toBeNull();
      expect(el.querySelector('[data-testid="inbox-timeline-item-snap-1"]')).toBe(snapElBefore);

      resolvers[1]!({
        Success: true,
        ResultCode: 'SUCCESS',
        Output: {
          Allowed: true,
          SnapshotsJSON: JSON.stringify([
            {
              LinkID: 'snap-1',
              TargetEntityID: 'ent-members',
              TargetRecordID: 'rec-1',
              AccessibleThreadID: THR_1_ID,
              SinkRecordID: 'sink-snap-1',
              SinkDriverClass: 'CoreInboxSnapshot',
              SinkDisplayName: 'CRM Timeline',
              RedactedSnapshotText: 'Redacted summary #1',
              PreflightWarningsJSON: '[]',
              PromotedAt: '2026-12-30T10:00:00.000Z',
              RedactionCount: 1,
            },
          ]),
        },
      });
      await refreshPromise;
      await flushMicrotasks();
      fixture.detectChanges();

      expect(comp.IsRefreshing).toBe(false);
      expect(el.querySelector('[data-testid="inbox-timeline-item-snap-1"]')).toBe(snapElBefore);

      // Switching to a different record MUST immediately clear stale snapshots and show loading
      comp.RecordID = 'rec-2';
      fixture.detectChanges();
      expect(comp.IsLoading).toBe(true);
      expect(el.querySelector('[data-testid="inbox-timeline-item-snap-1"]')).toBeNull();
      expect(el.querySelector('[data-testid="inbox-timeline-loading"]')).toBeTruthy();
    } finally {
      fixture.destroy();
    }
  });

  it('H1 & M1 & M3: never strands IsRefreshing on superseded refresh failure, strips non-selected thread bodies on manual Refresh(), and carries queued force-replace across SyncAllActiveAccounts', async () => {
    let listCall = 0;
    let failNextList = false;
    let serverThreads = [
      makeRawThread(THR_1_ID, 'Selected Thread', '2026-12-30T10:00:00.000Z'),
      makeRawThread(THR_2_ID, 'Other Thread', '2026-12-30T09:00:00.000Z'),
    ];
    let releaseManualRefreshList!: (res: RemoteOpResult<unknown>) => void;
    let holdManualRefresh = false;

    const provider = {
      Entities: [],
      EntityByName: () => undefined,
      CurrentUser: { ID: '11111111-1111-4111-8111-111111111111', Name: 'Amith', Email: 'amith@example.com' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
      RouteOperation: vi.fn((key: string, input?: Record<string, unknown>): Promise<RemoteOpResult<unknown>> => {
        if (key === 'Inbox.ListChannels') {
          return Promise.resolve({
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify(makeRawChannelTypes()),
              AccountsJSON: JSON.stringify([makeRawAccount({ BackgroundSyncJobEnabled: false })]),
            },
          });
        }
        if (key === 'Inbox.ListThreads') {
          listCall++;
          if (failNextList) {
            failNextList = false;
            return Promise.reject(new Error('Transient list failure'));
          }
          if (holdManualRefresh) {
            holdManualRefresh = false;
            return new Promise<RemoteOpResult<unknown>>((resolve) => {
              releaseManualRefreshList = resolve;
            });
          }
          return Promise.resolve({
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify(serverThreads),
              TotalCount: serverThreads.length,
            },
          });
        }
        if (key === 'Inbox.GetThread') {
          const id = String(input?.['ThreadID'] ?? THR_1_ID);
          const raw = serverThreads.find((t) => t.ID === id) ?? serverThreads[0]!;
          return Promise.resolve({
            Success: true,
            ResultCode: 'SUCCESS',
            Output: makeHydratedThreadOutput(raw.ID, raw.Subject, raw.LastActivityAt),
          });
        }
        if (key === 'Inbox.SyncAccount') {
          // Concurrent remote thread deletion + invalidation push during SyncAccount
          serverThreads = [makeRawThread(THR_1_ID, 'Selected Thread', '2026-12-30T10:00:00.000Z')];
          MJGlobal.Instance.RaiseEvent({
            component: {},
            event: MJEventType.ComponentEvent,
            eventCode: BaseEntity.BaseEventCode,
            args: {
              type: 'remote-invalidate',
              baseEntity: { EntityInfo: { Name: 'MJ: Inbox Threads' } },
            },
          });
          return Promise.resolve({
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { Success: true, AccountID: ACCT_ID, SyncedThreads: 0, SyncedMessages: 0 },
          });
        }
        if (key === 'Inbox.GetGovernance') {
          return Promise.resolve({
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { EffectivePolicyJSON: null, LockedByTierJSON: '{}' },
          });
        }
        return Promise.resolve({ Success: true, ResultCode: 'SUCCESS', Output: {} });
      }),
    } as unknown as IMetadataProvider;

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    const comp = fixture.componentInstance;
    const el = fixture.nativeElement as HTMLElement;

    try {
      await flushMicrotasks();
      fixture.detectChanges();
      expect(listCall).toBe(1);

      // Hydrate thread 2 briefly by seeding Messages on it, then keep thread 1 selected
      comp.WorkspaceData = {
        ...comp.WorkspaceData,
        Threads: comp.WorkspaceData.Threads.map((t) =>
          t.ID === THR_2_ID
            ? {
                ...t,
                IsHydrated: true,
                Messages: [
                  {
                    ID: 'cached-msg-2',
                    ThreadID: THR_2_ID,
                    MessageKind: 'Original',
                    Direction: 'Inbound',
                    SenderName: 'Other',
                    SenderAddress: 'other@external.org',
                    Recipients: [],
                    Subject: 'Other Thread',
                    BodyPlainText: 'Cached body 2',
                    SentOrReceivedAt: '2026-12-30T09:00:00.000Z',
                    IsExternalAudience: true,
                  },
                ],
              }
            : t,
        ),
      };
      fixture.detectChanges();

      // M1: Manual Refresh() strips cached hydration from non-selected thread 2 while keeping selected thread 1 intact
      await comp.Refresh();
      await flushMicrotasks();
      fixture.detectChanges();
      const refreshedThread2 = comp.WorkspaceData.Threads.find((t) => t.ID === THR_2_ID);
      expect(refreshedThread2?.IsHydrated).toBe(false);
      expect(refreshedThread2?.Messages).toEqual([]);
      const refreshedThread1 = comp.WorkspaceData.Threads.find((t) => t.ID === THR_1_ID);
      expect(refreshedThread1?.IsHydrated).toBe(true);
      expect(refreshedThread1?.Messages.length).toBe(1);

      // H1: Hold manual Refresh(), supersede with failing in-place refresh -> IsRefreshing MUST clear and sync button stays enabled!
      holdManualRefresh = true;
      const heldRefresh = comp.Refresh();
      await flushMicrotasks();
      fixture.detectChanges();
      expect(comp.WorkspaceData.IsRefreshing).toBe(true);

      failNextList = true;
      await (comp as unknown as { refreshWorkspaceInPlace: (replace?: boolean) => Promise<boolean> }).refreshWorkspaceInPlace(true);
      releaseManualRefreshList({
        Success: true,
        ResultCode: 'SUCCESS',
        Output: { ThreadsJSON: JSON.stringify(serverThreads), TotalCount: serverThreads.length },
      });
      await heldRefresh;
      await flushMicrotasks();
      fixture.detectChanges();

      expect(comp.WorkspaceData.IsRefreshing).toBe(false);
      const syncBtn = el.querySelector<HTMLButtonElement>('[data-testid="inbox-sync-all-btn"]')!;
      expect(syncBtn.disabled).toBe(false);
      expect(syncBtn.querySelector('i.fa-spin')).toBeNull();

      // M3: SyncAllActiveAccounts carries queuedForce from concurrent MJ: Inbox Threads push and evicts removed thread 2!
      await comp.SyncAllActiveAccounts({ Silent: false });
      await flushMicrotasks();
      fixture.detectChanges();
      expect(comp.WorkspaceData.Threads.map((t) => t.ID)).toEqual([THR_1_ID]);
    } finally {
      fixture.destroy();
    }
  });
});
