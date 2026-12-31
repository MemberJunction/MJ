import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { RunView, type IMetadataProvider } from '@memberjunction/core';
import {
  InboxGetNotificationOperation,
  InboxListFeedOperation,
  UserInfoEngine,
} from '@memberjunction/core-entities';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import type { InboxFeedViewCounts, InboxNotificationFeedItem } from '@memberjunction/notifications-core';
import {
  INBOX_HIDE_CONNECT_BANNER_SETTING_KEY,
  MJInboxNotificationPanelComponent,
} from './mj-inbox-notification-panel.component';

function makeNotificationItem(overrides?: Partial<InboxNotificationFeedItem['Notification']>): InboxNotificationFeedItem {
  const id = overrides?.ID ?? '11111111-1111-1111-1111-111111111111';
  const title = overrides?.Title ?? 'Approve invoice #42';
  const needsAction = overrides?.NeedsAction ?? true;
  const completedAt = overrides?.ActionCompletedAt ?? null;
  const unread = overrides?.Unread ?? true;
  const priority = overrides?.EffectivePriority ?? overrides?.Priority ?? 'High';
  return {
    Kind: 'notification',
    ID: id,
    SortTimestamp: overrides?.CreatedAt ?? '2026-12-30T10:00:00.000Z',
    IsUnread: unread,
    NeedsAction: needsAction && !completedAt,
    Bucket: needsAction && !completedAt ? 'needsYou' : 'fyi',
    Priority: priority,
    Title: title,
    Snippet: overrides?.Message ?? 'Please review and approve.',
    SourceAppName: overrides?.SourceApplicationName ?? 'Finance',
    IconClass: 'fa-solid fa-bell',
    AccentColor: null,
    CardDriverClass: overrides?.CardDriverClass ?? null,
    ActionCompletedAt: completedAt,
    Notification: {
      ID: id,
      UserID: 'user-1',
      Title: title,
      Message: overrides?.Message ?? 'Please review and approve.',
      Unread: unread,
      ReadAt: null,
      CreatedAt: overrides?.CreatedAt ?? '2026-12-30T10:00:00.000Z',
      UpdatedAt: null,
      Priority: priority,
      EffectivePriority: priority,
      NeedsAction: needsAction,
      ActionCompletedAt: completedAt,
      NotificationTypeID: 'type-1',
      NotificationTypeName: 'Approval',
      NotificationTypeIcon: 'fa-solid fa-check',
      NotificationTypeColor: null,
      CardDriverClass: overrides?.CardDriverClass ?? null,
      ResourceTypeID: null,
      ResourceTypeName: null,
      ResourceRecordID: null,
      ResourceConfiguration: null,
      SourceApplicationID: null,
      SourceApplicationName: 'Finance',
      SourceAgentID: null,
      SourceAgentName: null,
      SourceConversationDetailID: null,
      SourceInboxMessageID: null,
      ...overrides,
    },
  };
}

const SAMPLE_COUNTS: InboxFeedViewCounts = {
  Inbox: 2,
  InboxUnread: 2,
  NeedsReply: 0,
  NeedsYou: 1,
  Notifications: 2,
  NotificationsUnread: 2,
  Unread: 2,
  Starred: 0,
  Snoozed: 0,
  Archive: 0,
  Sent: 0,
  Attachments: 0,
};

function createMockProvider(): IMetadataProvider {
  return {
    CurrentUser: { ID: 'user-1', Name: 'Test User', Email: 'test@example.com' },
    GetEntityObject: vi.fn().mockResolvedValue({
      Load: vi.fn().mockResolvedValue(true),
      Save: vi.fn().mockResolvedValue(true),
      Unread: true,
      ActionCompletedAt: null,
    }),
  } as unknown as IMetadataProvider;
}

async function flushAsync(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}

describe('MJInboxNotificationPanelComponent', () => {
  let listExecuteSpy: ReturnType<typeof vi.spyOn>;
  let getExecuteSpy: ReturnType<typeof vi.spyOn>;
  let getSettingSpy: ReturnType<typeof vi.spyOn>;
  let setSettingSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();

    const needsYouItem = makeNotificationItem({
      ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      Title: 'Agent needs approval',
      NeedsAction: true,
    });
    const fyiItem = makeNotificationItem({
      ID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      Title: 'Report ready',
      NeedsAction: false,
      EffectivePriority: 'Normal',
      Priority: 'Normal',
    });

    listExecuteSpy = vi.spyOn(InboxListFeedOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: {
        ItemsJSON: JSON.stringify([fyiItem]),
        TotalCount: 1,
        HasMore: true,
        NextCursor: 'cursor-page-2',
        NeedsYouItemsJSON: JSON.stringify([needsYouItem]),
        NeedsYouTotal: 1,
        NeedsYouHasMore: false,
        NeedsYouNextCursor: null,
        ViewCountsJSON: JSON.stringify(SAMPLE_COUNTS),
      },
    });

    getExecuteSpy = vi.spyOn(InboxGetNotificationOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: {
        Found: false,
        Reason: 'not_found_or_forbidden',
      },
    });

    getSettingSpy = vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    setSettingSpy = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => {});
    vi.spyOn(MJNotificationService, 'RefreshUserNotifications').mockResolvedValue();
    vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({ Success: true, Results: [] } as never);
  });

  it('renders collapsible pinned Needs you section above chronological Just so you know items (Decision A2)', async () => {
    const fixture = TestBed.createComponent(MJInboxNotificationPanelComponent);
    fixture.componentInstance.Provider = createMockProvider();
    fixture.componentInstance.ActiveView = 'notifications';
    fixture.componentInstance.HasConnectedAccounts = false;
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const needsYouSection = host.querySelector('[data-testid="inbox-needs-you-section"]');
    const fyiSection = host.querySelector('[data-testid="inbox-fyi-section"]');
    expect(needsYouSection).not.toBeNull();
    expect(fyiSection).not.toBeNull();
    expect(needsYouSection!.textContent).toContain('Agent needs approval');
    expect(fyiSection!.textContent).toContain('Just so you know');
    expect(fyiSection!.textContent).toContain('Report ready');

    // Collapse Needs you section via toggle button
    const toggleBtn = host.querySelector('[data-testid="inbox-needs-you-toggle"]') as HTMLButtonElement;
    toggleBtn.click();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="notif-row-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"]')).toBeNull();
  });

  it('shows dismissible zero-accounts banner and persists dismissal via UserInfoEngine (not localStorage)', async () => {
    const fixture = TestBed.createComponent(MJInboxNotificationPanelComponent);
    fixture.componentInstance.Provider = createMockProvider();
    fixture.componentInstance.HasConnectedAccounts = false;
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('[data-testid="inbox-connect-accounts-banner"]')).not.toBeNull();
    expect(getSettingSpy).toHaveBeenCalledWith(INBOX_HIDE_CONNECT_BANNER_SETTING_KEY);

    const dismissBtn = host.querySelector('[data-testid="inbox-banner-dismiss-btn"]') as HTMLButtonElement;
    dismissBtn.click();
    fixture.detectChanges();

    expect(setSettingSpy).toHaveBeenCalledWith(INBOX_HIDE_CONNECT_BANNER_SETTING_KEY, 'true');
    expect(host.querySelector('[data-testid="inbox-connect-accounts-banner"]')).toBeNull();
  });

  it('shows fail-closed unavailable state for forbidden/missing ?notification=<id> deep links', async () => {
    const fixture = TestBed.createComponent(MJInboxNotificationPanelComponent);
    fixture.componentInstance.Provider = createMockProvider();
    fixture.componentInstance.SelectedNotificationID = '99999999-9999-9999-9999-999999999999';
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    expect(getExecuteSpy).toHaveBeenCalled();
    const host = fixture.nativeElement as HTMLElement;
    const unavail = host.querySelector('[data-testid="notif-deeplink-unavailable"]');
    expect(unavail).not.toBeNull();
    expect(unavail!.textContent).toContain('Notification unavailable');
  });

  it('renders resolved banner when deep-linking to an already-handled notification', async () => {
    const resolvedItem = makeNotificationItem({
      ID: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
      Title: 'Past approval',
      Unread: false,
      ActionCompletedAt: '2026-12-30T11:00:00.000Z',
    });
    getExecuteSpy.mockResolvedValueOnce({
      Success: true,
      Output: {
        Found: true,
        ItemJSON: JSON.stringify(resolvedItem),
        ResolvedBannerJSON: JSON.stringify({
          Status: 'approved',
          Label: 'Approved',
          ResolvedByName: 'Alice',
          ResolvedAt: '2026-12-30T11:00:00.000Z',
          FallbackRoute: null,
          FallbackLabel: null,
        }),
      },
    });

    const fixture = TestBed.createComponent(MJInboxNotificationPanelComponent);
    fixture.componentInstance.Provider = createMockProvider();
    fixture.componentInstance.SelectedNotificationID = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const detail = host.querySelector('[data-testid="inbox-notification-detail"]');
    expect(detail!.textContent).toContain('Approved by Alice');
  });

  it('resets pagination cursor and reloads from page 1 after MarkAllRead mutation', async () => {
    const fixture = TestBed.createComponent(MJInboxNotificationPanelComponent);
    fixture.componentInstance.Provider = createMockProvider();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(listExecuteSpy).toHaveBeenCalledTimes(1);
    await fixture.componentInstance.MarkAllRead();
    expect(listExecuteSpy).toHaveBeenCalledTimes(2);
    const secondCallInput = listExecuteSpy.mock.calls[1][0];
    expect(secondCallInput.Cursor).toBeUndefined();
    expect(secondCallInput.NeedsYouCursor).toBeUndefined();
  });

  it('ignores stale in-flight LoadMoreFyi results when ReloadFromFirstPage runs before load-more settles (Opus H3)', async () => {
    const fixture = TestBed.createComponent(MJInboxNotificationPanelComponent);
    fixture.componentInstance.Provider = createMockProvider();
    fixture.detectChanges();
    await flushAsync();
    fixture.detectChanges();

    let resolveStaleLoadMore!: (val: unknown) => void;
    const staleLoadMorePromise = new Promise((resolve) => {
      resolveStaleLoadMore = resolve;
    });

    const staleItem = makeNotificationItem({
      ID: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
      Title: 'Stale page-2 item',
      NeedsAction: false,
    });
    const freshItem = makeNotificationItem({
      ID: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',
      Title: 'Fresh page-1 item',
      NeedsAction: false,
    });

    listExecuteSpy
      .mockReturnValueOnce(staleLoadMorePromise as never)
      .mockResolvedValueOnce({
        Success: true,
        Output: {
          ItemsJSON: JSON.stringify([freshItem]),
          TotalCount: 1,
          HasMore: false,
          NextCursor: null,
          NeedsYouItemsJSON: JSON.stringify([]),
          NeedsYouTotal: 0,
          NeedsYouHasMore: false,
          NeedsYouNextCursor: null,
          ViewCountsJSON: JSON.stringify(SAMPLE_COUNTS),
        },
      });

    // Start LoadMoreFyi (in-flight), then trigger ReloadFromFirstPage (bumps loadSeq)
    const loadMoreTask = fixture.componentInstance.LoadMoreFyi();
    await fixture.componentInstance.ReloadFromFirstPage();

    // Now resolve the stale load-more response from before the reload
    resolveStaleLoadMore({
      Success: true,
      Output: {
        ItemsJSON: JSON.stringify([staleItem]),
        TotalCount: 2,
        HasMore: true,
        NextCursor: 'stale-cursor-3',
        NeedsYouItemsJSON: JSON.stringify([]),
        NeedsYouTotal: 0,
        NeedsYouHasMore: false,
        NeedsYouNextCursor: null,
        ViewCountsJSON: JSON.stringify(SAMPLE_COUNTS),
      },
    });
    await loadMoreTask;

    expect(fixture.componentInstance.FyiItems.map((i) => i.ID)).toEqual([freshItem.ID]);
    expect(fixture.componentInstance.HasMore).toBe(false);
  });
});
