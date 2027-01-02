// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Component, EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import { BaseNotificationCardComponent, MJNotificationService } from '@memberjunction/ng-notifications';
import {
  INBOX_NOTIFICATIONS_ACCOUNT_ID,
  INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID,
} from '@memberjunction/inbox-core';
import type { InboxFeedViewCounts, InboxNotificationFeedItem } from '@memberjunction/notifications-core';
import { InboxRemoteDataAdapter } from './inbox-remote-adapter';
import { InboxNotificationDetailRenderer } from './inbox-notification-detail-renderer';
import {
  INBOX_HIDE_CONNECT_BANNER_SETTING_KEY,
  InboxNotificationAdapter,
} from './inbox-notification-adapter';
import { MJInboxConnectedWorkspaceComponent } from './mj-inbox-connected-workspace.component';

function makeNotification(
  id: string,
  overrides?: Partial<InboxNotificationFeedItem>,
): InboxNotificationFeedItem {
  return {
    Kind: 'notification',
    ID: id,
    SortTimestamp: '2026-12-31T20:30:00.000Z',
    IsUnread: true,
    NeedsAction: false,
    Bucket: 'fyi',
    Priority: 'Normal',
    Title: 'Maya Lin shared Dashboard with you',
    Snippet: 'Maya Lin shared "Q4 Revenue Forecast Dashboard" with you (Can Edit).',
    SourceAppName: 'Data Explorer',
    IconClass: 'fa-solid fa-share-nodes',
    AccentColor: null,
    CardDriverClass: 'ShareNotificationCard',
    ActionCompletedAt: null,
    Notification: {
      ID: id,
      UserID: 'user-1',
      Title: 'Maya Lin shared Dashboard with you',
      Message: 'Maya Lin shared "Q4 Revenue Forecast Dashboard" with you (Can Edit).',
      Unread: true,
      ReadAt: null,
      CreatedAt: '2026-12-31T20:30:00.000Z',
      UpdatedAt: null,
      Priority: 'Normal',
      EffectivePriority: 'Normal',
      NeedsAction: false,
      ActionCompletedAt: null,
      NotificationTypeID: 'type-share',
      NotificationTypeName: 'Resource Shared',
      NotificationTypeIcon: 'fa-solid fa-share-nodes',
      NotificationTypeColor: null,
      CardDriverClass: 'ShareNotificationCard',
      ResourceTypeID: null,
      ResourceTypeName: 'Dashboards',
      ResourceRecordID: 'dash-1',
      ResourceConfiguration: JSON.stringify({
        type: 'dashboard',
        dashboardId: 'dash-1',
        grantorName: 'Maya Lin',
        resourceName: 'Q4 Revenue Forecast Dashboard',
        permissionLevel: 'Can Edit',
      }),
      SourceApplicationID: null,
      SourceApplicationName: 'Data Explorer',
      SourceAgentID: null,
      SourceAgentName: null,
      SourceConversationDetailID: null,
      SourceInboxMessageID: null,
    },
    ...overrides,
  };
}

const DEFAULT_COUNTS: InboxFeedViewCounts = {
  Inbox: 1,
  InboxUnread: 1,
  NeedsReply: 0,
  NeedsYou: 1,
  Notifications: 2,
  NotificationsUnread: 2,
  Unread: 3,
  Starred: 0,
  Snoozed: 0,
  Archive: 0,
  Sent: 0,
  Attachments: 0,
};

function createMockProvider(options?: {
  IncludeOutlookAccount?: boolean;
}): IMetadataProvider {
  const includeOutlook = options?.IncludeOutlookAccount ?? true;
  const channelTypes = includeOutlook
    ? [
        {
          ID: 'ch-outlook-1',
          Name: 'OutlookGraph',
          DisplayName: 'Microsoft Outlook',
          DriverClass: 'OutlookGraph',
          Category: 'FirstParty',
          AuthMode: 'OAuth2',
          Icon: 'fa-solid fa-envelope',
          IsActive: true,
        },
      ]
    : [];
  const accounts = includeOutlook
    ? [
        {
          ID: 'acct-outlook-1',
          ChannelTypeID: 'ch-outlook-1',
          ChannelTypeName: 'Microsoft Outlook',
          DriverClass: 'OutlookGraph',
          Category: 'FirstParty',
          DisplayLabel: 'Alex Morgan',
          AddressOrHandle: 'alex@example.com',
          AccountScope: 'Personal',
          HealthStatus: 'Healthy',
          IsActive: true,
        },
      ]
    : [];
  const routeOperation = vi.fn(async (key: string) => {
    switch (key) {
      case 'Inbox.ListChannels':
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ChannelTypesJSON: JSON.stringify(channelTypes),
            AccountsJSON: JSON.stringify(accounts),
          },
        };
      case 'Inbox.ListThreads':
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ChannelTypesJSON: JSON.stringify(channelTypes),
            AccountsJSON: JSON.stringify(accounts),
            ThreadsJSON: JSON.stringify(
              includeOutlook
                ? [
                    {
                      ID: 'thread-outlook-1',
                      AccountID: 'acct-outlook-1',
                      ChannelTypeID: 'ch-outlook-1',
                      ChannelDisplayName: 'Microsoft Outlook',
                      ChannelDriverClass: 'OutlookGraph',
                      ChannelCategory: 'FirstParty',
                      ChannelShape: 'Mail',
                      SourceChannelKind: 'Email',
                      Subject: 'Board Deck Final Signoff',
                      Snippet: 'Please review slide 12 before noon.',
                      SenderName: 'Elena Vance',
                      SenderAddress: 'elena@example.com',
                      LastMessageAt: '2026-12-31T20:10:00.000Z',
                      Status: 'Open',
                      IsRead: false,
                      IsStarred: false,
                      NeedsReply: false,
                      IsExternalAudience: false,
                      HasSentMessage: false,
                      MessageCount: 1,
                      MessagesPerHour: 1,
                      MentionsCurrentUser: false,
                      Tags: [],
                    },
                  ]
                : [],
            ),
            SummariesJSON: JSON.stringify(
              includeOutlook
                ? [
                    {
                      ThreadID: 'thread-outlook-1',
                      SenderName: 'Elena Vance',
                      SenderAddress: 'elena@example.com',
                      Participants: [],
                      HasSentMessage: false,
                      MessagesPerHour: 1,
                      MentionsCurrentUser: false,
                      Tags: [],
                    },
                  ]
                : [],
            ),
            TotalCount: includeOutlook ? 1 : 0,
            ViewCountsJSON: JSON.stringify({
              Inbox: includeOutlook ? 1 : 0,
              InboxUnread: includeOutlook ? 1 : 0,
              NeedsReply: 0,
              Starred: 0,
              Snoozed: 0,
              Archive: 0,
              Sent: 0,
              Attachments: 0,
            }),
          },
        };
      case 'Inbox.GetGovernance':
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            EffectivePolicyJSON: null,
            LockedByTierJSON: '{}',
            AppliedPolicyIDsJSON: '[]',
          },
        };
      default:
        return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    }
  });

  return {
    CurrentUser: { ID: 'user-1', Name: 'Alex Morgan', Email: 'alex@example.com' },
    RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
    RunViews: vi.fn(async (params: unknown[]) =>
      params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 })),
    ),
    RouteOperation: routeOperation,
    Entities: [],
    EntityByName: () => undefined,
  } as unknown as IMetadataProvider;
}

async function flushAsync(): Promise<void> {
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  await Promise.resolve();
}

describe('MJInboxConnectedWorkspaceComponent — Native Notifications inside 3-Pane Unified Inbox', () => {
  const needsYouNotif = makeNotification('notif-agent-1', {
    NeedsAction: true,
    Bucket: 'needsYou',
    Priority: 'High',
    Title: 'Approve Q4 Enterprise Renewal Briefing',
    Snippet: 'Agent Manager needs your approval and release preferences.',
    SourceAppName: 'AI',
    IconClass: 'fa-solid fa-comment-dots',
    CardDriverClass: 'AgentRequestNotificationCard',
    Notification: {
      ...makeNotification('notif-agent-1').Notification,
      Title: 'Approve Q4 Enterprise Renewal Briefing',
      Message: 'Agent Manager needs your approval and release preferences.',
      Priority: 'High',
      EffectivePriority: 'High',
      NeedsAction: true,
      NotificationTypeName: 'Agent Feedback Request',
      NotificationTypeIcon: 'fa-solid fa-comment-dots',
      CardDriverClass: 'AgentRequestNotificationCard',
      SourceApplicationName: 'AI',
      SourceAgentName: 'Agent Manager',
      ResourceRecordID: 'req-1',
      ResourceConfiguration: JSON.stringify({ requestId: 'req-1' }),
    },
  });
  const shareNotif = makeNotification('notif-share-1');

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(MJNotificationService, 'RefreshUserNotifications').mockResolvedValue();
    vi.spyOn(InboxNotificationAdapter.prototype, 'ListUnifiedFeed').mockResolvedValue({
      Items: [shareNotif],
      TotalCount: 1,
      HasMore: false,
      NextCursor: null,
      NeedsYouItems: [needsYouNotif],
      NeedsYouTotal: 1,
      NeedsYouHasMore: false,
      NeedsYouNextCursor: null,
      ViewCounts: { ...DEFAULT_COUNTS },
    });
    vi.spyOn(InboxNotificationAdapter.prototype, 'LoadAgentRequestForNotification').mockImplementation(
      async (rec) =>
        rec.CardDriverClass === 'AgentRequestNotificationCard'
          ? {
              RequestID: 'req-1',
              AgentName: 'Agent Manager',
              RequestText: 'Approve the Q4 renewal briefing?',
              Status: 'Requested',
              IsOpen: true,
              ExpiresAt: null,
              ResponseByName: null,
              RespondedAt: null,
              ResponseSummary: null,
              HasApprovalActions: true,
              AllowReassign: false,
              Questions: [],
              FallbackConversationID: null,
            }
          : null,
    );
    vi.spyOn(InboxNotificationAdapter.prototype, 'MarkNotificationRead').mockResolvedValue(true);
    TestBed.resetTestingModule();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders ONE standard 3-pane Unified Inbox with Left Rail Notifications channel alongside Outlook, unified list with pinned NEEDS YOU, and L1 Notification Card + Agent Request Form in the right reading pane', async () => {
    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = createMockProvider({ IncludeOutlookAccount: true });
    fixture.detectChanges();
    await fixture.componentInstance.Refresh();
    await flushAsync();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    // Standard 3-pane shell is ALWAYS rendered (never replaced by a custom 2-pane panel!)
    expect(el.querySelector('[data-testid="inbox-workspace-root"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="inbox-channel-notifications"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="inbox-channel-ch-outlook-1"]')).not.toBeNull();

    // Middle list has pinned NEEDS YOU section + BOTH notifications and Outlook email side-by-side
    expect(el.querySelector('[data-testid="inbox-needs-you-section"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="inbox-thread-row-notif-agent-1"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="inbox-thread-row-notif-share-1"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="inbox-thread-row-thread-outlook-1"]')).not.toBeNull();

    // Selecting the Agent Request notification mounts L1 MJNotificationCardController + MJAgentRequestFormController inside the standard right reading pane
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-notif-agent-1"]')!.click();
    await flushAsync();
    fixture.detectChanges();

    const detailHost = el.querySelector<HTMLElement>('[data-testid="inbox-notification-detail-host"]');
    expect(detailHost?.hidden).toBe(false);
    expect(detailHost?.querySelector('[data-testid="inbox-notification-reader-header"]')).not.toBeNull();
    expect(detailHost?.querySelector('[data-testid="inbox-notif-action-read"]')).not.toBeNull();
    expect(detailHost?.querySelector('[data-testid="inbox-notif-action-done"]')).not.toBeNull();
    expect(detailHost?.querySelector('.mj-notif-card')?.textContent).toContain(
      'Approve Q4 Enterprise Renewal Briefing',
    );
    expect(detailHost?.querySelector('.mj-notif-agent-form')).not.toBeNull();
    expect(detailHost?.querySelector('[data-decision="Approved"]')).not.toBeNull();

    // Preferences toolbar button inside the reading pane emits NotificationPreferencesRequested
    const prefsSpy = vi.fn();
    fixture.componentInstance.NotificationPreferencesRequested.subscribe(prefsSpy);
    detailHost?.querySelector<HTMLButtonElement>('[data-testid="inbox-notif-action-prefs"]')?.click();
    expect(prefsSpy).toHaveBeenCalledTimes(1);

    // Selecting Share notification renders Share card + emits NavigateIntent on Open Dashboard click
    const navSpy = vi.fn();
    fixture.componentInstance.NotificationNavigateRequested.subscribe(navSpy);
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-notif-share-1"]')!.click();
    await flushAsync();
    fixture.detectChanges();

    const openBtn = detailHost?.querySelector<HTMLButtonElement>('[data-action-key="open-target"]');
    expect(openBtn).not.toBeNull();
    openBtn!.click();
    expect(navSpy).toHaveBeenCalledWith(expect.objectContaining({ Kind: 'dashboard', DashboardID: 'dash-1' }));

    fixture.destroy();
  });

  it('keeps the full 3-pane shell with Left Rail Notifications channel and subtle UserInfoEngine-persisted Connect banner when 0 external accounts are connected', async () => {
    const getSettingSpy = vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    const setSettingSpy = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => {});

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = createMockProvider({ IncludeOutlookAccount: false });
    fixture.detectChanges();
    await fixture.componentInstance.Refresh();
    await flushAsync();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="inbox-onboarding-empty"]')).toBeNull();
    expect(el.querySelector('[data-testid="inbox-channel-notifications"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="inbox-connect-accounts-banner"]')).not.toBeNull();
    expect(
      el.querySelector('[data-testid="inbox-banner-connect-btn"]')?.getAttribute('data-mj-tour-anchor'),
    ).toBe('comm.inbox-connect-accounts');
    expect(getSettingSpy).toHaveBeenCalledWith(INBOX_HIDE_CONNECT_BANNER_SETTING_KEY, expect.anything());

    el.querySelector<HTMLButtonElement>('[data-testid="inbox-banner-dismiss-btn"]')!.click();
    fixture.detectChanges();
    expect(setSettingSpy).toHaveBeenCalledWith(
      INBOX_HIDE_CONNECT_BANNER_SETTING_KEY,
      'true',
      expect.anything(),
    );
    expect(el.querySelector('[data-testid="inbox-connect-accounts-banner"]')).toBeNull();

    fixture.destroy();
  });

  it('renders fail-closed unavailable card inside the standard reading pane for missing/forbidden ?notification deep links', async () => {
    vi.spyOn(InboxNotificationAdapter.prototype, 'GetOwnedNotification').mockResolvedValue({
      Found: false,
      Reason: 'not_found_or_forbidden',
      Item: null,
      ResolvedBanner: null,
    });

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = createMockProvider({ IncludeOutlookAccount: true });
    fixture.componentInstance.InitialNotificationID = '99999999-9999-9999-9999-999999999999';
    fixture.detectChanges();
    await fixture.componentInstance.Refresh();
    await flushAsync();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="notif-deeplink-unavailable"]')).not.toBeNull();
    fixture.destroy();
  });

  it('H1: quiet background refresh on Notifications channel preserves rail entry, never queries Inbox.ListThreads with mj-native-notifications, and never calls Inbox.GetThread on a notification', async () => {
    const provider = createMockProvider({ IncludeOutlookAccount: true });
    const routeSpy = (provider as unknown as { RouteOperation: ReturnType<typeof vi.fn> }).RouteOperation;

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = provider;
    fixture.detectChanges();
    await fixture.componentInstance.Refresh();
    await flushAsync();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    // Switch to native Notifications channel and select a notification
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-channel-notifications"]')!.click();
    await flushAsync();
    fixture.detectChanges();
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-notif-agent-1"]')!.click();
    await flushAsync();
    fixture.detectChanges();

    routeSpy.mockClear();

    // Trigger quiet background refresh (private method invoked on remote-invalidate / auto-sync)
    await (
      fixture.componentInstance as unknown as {
        refreshAccountsAndWorkspaceQuietly: (force: boolean) => Promise<void>;
      }
    ).refreshAccountsAndWorkspaceQuietly(true);
    await flushAsync();
    fixture.detectChanges();

    // Notifications rail entry is preserved
    expect(el.querySelector('[data-testid="inbox-channel-notifications"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="inbox-thread-row-notif-agent-1"]')).not.toBeNull();

    // Neither Inbox.ListThreads nor Inbox.GetThread was invoked for the native Notifications channel/item
    const listThreadsCalls = routeSpy.mock.calls.filter(([k]) => k === 'Inbox.ListThreads');
    const getThreadCalls = routeSpy.mock.calls.filter(([k]) => k === 'Inbox.GetThread');
    expect(listThreadsCalls).toHaveLength(0);
    expect(getThreadCalls).toHaveLength(0);

    fixture.destroy();
  });

  it('H2: discards stale ?notification deep-link completion when user switches to an Outlook thread before resolution', async () => {
    const deferred: {
      resolve: ((val: {
        Found: boolean;
        Reason: null;
        Item: InboxNotificationFeedItem;
        ResolvedBanner: null;
      }) => void) | null;
    } = { resolve: null };
    vi.spyOn(InboxNotificationAdapter.prototype, 'GetOwnedNotification').mockImplementation(
      () =>
        new Promise((resolve) => {
          deferred.resolve = resolve;
        }),
    );

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = createMockProvider({ IncludeOutlookAccount: true });
    fixture.detectChanges();
    await fixture.componentInstance.Refresh();
    await flushAsync();
    fixture.detectChanges();

    // Start slow deep-link load
    fixture.componentInstance.InitialNotificationID = 'notif-slow-99';
    await Promise.resolve();

    // User clicks Outlook thread before deep link resolves
    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-outlook-1"]')!.click();
    await flushAsync();
    fixture.detectChanges();

    // Now resolve the stale deep-link promise
    deferred.resolve?.({
      Found: true,
      Reason: null,
      Item: makeNotification('notif-slow-99', { Title: 'Stale Deep Link Item' }),
      ResolvedBanner: null,
    });
    await flushAsync();
    fixture.detectChanges();

    expect(fixture.componentInstance.ActiveNotificationID).toBeNull();
    const detailHost = el.querySelector<HTMLElement>('[data-testid="inbox-notification-detail-host"]');
    expect(detailHost?.hidden).toBe(true);

    fixture.destroy();
  });

  it('H3: respects AutoMarkReadMode="manual" so clicking or deep-linking an unread notification does not mark it read', async () => {
    const markReadSpy = vi
      .spyOn(InboxNotificationAdapter.prototype, 'MarkNotificationRead')
      .mockResolvedValue(true);

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = createMockProvider({ IncludeOutlookAccount: true });
    fixture.componentInstance.LayoutPrefs = {
      ...fixture.componentInstance.LayoutPrefs,
      AutoMarkReadMode: 'manual',
    };
    fixture.detectChanges();
    await fixture.componentInstance.Refresh();
    await flushAsync();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-notif-share-1"]')!.click();
    await flushAsync();
    fixture.detectChanges();

    expect(markReadSpy).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('M4: preserves unsent Agent Request form input across re-renders and avoids duplicate LoadAgentRequest fetches', async () => {
    const loadAgentReqSpy = vi.spyOn(
      InboxNotificationAdapter.prototype,
      'LoadAgentRequestForNotification',
    );
    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = createMockProvider({ IncludeOutlookAccount: true });
    fixture.detectChanges();
    await fixture.componentInstance.Refresh();
    await flushAsync();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-notif-agent-1"]')!.click();
    await flushAsync();
    fixture.detectChanges();

    const callsAfterFirstSelect = loadAgentReqSpy.mock.calls.length;
    expect(callsAfterFirstSelect).toBe(1);

    const noteInput = el.querySelector<HTMLTextAreaElement>('.mj-notif-agent-form textarea');
    if (noteInput) {
      noteInput.value = 'Draft feedback note before approval';
      noteInput.dispatchEvent(new Event('input', { bubbles: true }));
    }

    // Re-click the already-selected notification row -> must NOT duplicate fetch or wipe draft
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-notif-agent-1"]')!.click();
    await flushAsync();
    fixture.detectChanges();

    expect(loadAgentReqSpy.mock.calls.length).toBe(callsAfterFirstSelect);
    if (noteInput) {
      const currentInput = el.querySelector<HTMLTextAreaElement>('.mj-notif-agent-form textarea');
      expect(currentInput?.value).toBe('Draft feedback note before approval');
    }

    fixture.destroy();
  });

  it('C2-M1: preserves an older deep-linked notification across background feed refreshes when absent from the returned page', async () => {
    const olderDeepLinked = makeNotification('notif-old-deeplink-1', {
      Title: 'Older Deep-Linked Approval',
      SortTimestamp: '2026-01-01T10:00:00.000Z',
    });
    vi.spyOn(InboxNotificationAdapter.prototype, 'GetOwnedNotification').mockResolvedValue({
      Found: true,
      Reason: null,
      Item: olderDeepLinked,
      ResolvedBanner: null,
    });

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = createMockProvider({ IncludeOutlookAccount: true });
    fixture.componentInstance.InitialNotificationID = 'notif-old-deeplink-1';
    fixture.detectChanges();
    await fixture.componentInstance.Refresh();
    await flushAsync();
    fixture.detectChanges();

    expect(fixture.componentInstance.ActiveNotificationID).toBe('notif-old-deeplink-1');

    // Background refresh returns only the newer feed page without notif-old-deeplink-1
    await (
      fixture.componentInstance as unknown as {
        refreshAccountsAndWorkspaceQuietly: (force: boolean) => Promise<void>;
      }
    ).refreshAccountsAndWorkspaceQuietly(true);
    await flushAsync();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(fixture.componentInstance.ActiveNotificationID).toBe('notif-old-deeplink-1');
    expect(el.querySelector('[data-testid="inbox-thread-row-notif-old-deeplink-1"]')).not.toBeNull();

    fixture.destroy();
  });

  it('C2-M2: does not overwrite item B detail state when item A Agent Request submission settles after switching to B', async () => {
    const deferredSubmit: { resolve: ((v: { Success: boolean }) => void) | null } = { resolve: null };
    vi.spyOn(InboxNotificationAdapter.prototype, 'SubmitAgentRequestResponse').mockImplementation(
      () =>
        new Promise((resolve) => {
          deferredSubmit.resolve = resolve;
        }),
    );
    vi.spyOn(InboxNotificationAdapter.prototype, 'MarkNotificationDone').mockResolvedValue(true);

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = createMockProvider({ IncludeOutlookAccount: true });
    fixture.detectChanges();
    await fixture.componentInstance.Refresh();
    await flushAsync();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    // Select Agent Request A and start submitting Approve
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-notif-agent-1"]')!.click();
    await flushAsync();
    fixture.detectChanges();

    const approveBtn = el.querySelector<HTMLButtonElement>('[data-decision="Approved"]');
    expect(approveBtn).not.toBeNull();
    approveBtn!.click();
    await Promise.resolve();

    // User switches to Share notification B while submit is in flight
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-notif-share-1"]')!.click();
    await flushAsync();
    fixture.detectChanges();

    // Now resolve A's submission
    deferredSubmit.resolve?.({ Success: true });
    await flushAsync();
    fixture.detectChanges();

    // Reading pane must still show Share notification B — NOT Agent Request A's form!
    const detailHost = el.querySelector<HTMLElement>('[data-testid="inbox-notification-detail-host"]');
    expect(detailHost?.textContent).toContain('Maya Lin shared Dashboard with you');
    expect(detailHost?.querySelector('.mj-notif-agent-form')).toBeNull();

    fixture.destroy();
  });

  it('renders colored icon badge in middle row & right-pane header and fires unified Open jump button from header', async () => {
    const coloredShare = makeNotification('notif-share-1', {
      AccentColor: '#2563EB',
      IconClass: 'fa-share-nodes',
      Notification: {
        ...makeNotification('notif-share-1').Notification,
        NotificationTypeColor: '#2563EB',
        NotificationTypeIcon: 'fa-share-nodes',
      },
    });
    vi.spyOn(InboxNotificationAdapter.prototype, 'ListUnifiedFeed').mockResolvedValue({
      Items: [coloredShare],
      TotalCount: 1,
      HasMore: false,
      NextCursor: null,
      NeedsYouItems: [needsYouNotif],
      NeedsYouTotal: 1,
      NeedsYouHasMore: false,
      NeedsYouNextCursor: null,
      ViewCounts: { ...DEFAULT_COUNTS },
    });

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = createMockProvider({ IncludeOutlookAccount: true });
    fixture.detectChanges();
    await fixture.componentInstance.Refresh();
    await flushAsync();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    const navSpy = vi.fn();
    fixture.componentInstance.NotificationNavigateRequested.subscribe(navSpy);

    // Middle-column notification row carries sanitized type color and normalized FA Free icon
    const rowAvatar = el.querySelector<HTMLElement>(
      '[data-testid="inbox-thread-row-notif-share-1"] [data-testid="inbox-notification-avatar"]',
    );
    expect(rowAvatar).not.toBeNull();
    expect(rowAvatar?.dataset['hasTypeColor']).toBe('true');
    expect(rowAvatar?.style.getPropertyValue('--mj-notif-type-color')).toBe('#2563EB');
    expect(rowAvatar?.querySelector('i')?.className).toBe('fa-solid fa-share-nodes');

    // Select Share notification -> top-left right-pane header badge + unified Open button appear
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-notif-share-1"]')!.click();
    await flushAsync();
    fixture.detectChanges();

    const detailHost = el.querySelector<HTMLElement>('[data-testid="inbox-notification-detail-host"]');
    const headerBadge = detailHost?.querySelector<HTMLElement>('[data-testid="inbox-notification-header-badge"]');
    expect(headerBadge).not.toBeNull();
    expect(headerBadge?.dataset['hasTypeColor']).toBe('true');
    expect(headerBadge?.style.getPropertyValue('--mj-notif-type-color')).toBe('#2563EB');
    expect(headerBadge?.querySelector('i')?.className).toBe('fa-solid fa-share-nodes');

    const headerOpenBtn = detailHost?.querySelector<HTMLButtonElement>('[data-testid="inbox-notif-action-open"]');
    expect(headerOpenBtn).not.toBeNull();
    expect(headerOpenBtn?.textContent).toContain('Open Dashboard');
    headerOpenBtn!.click();
    expect(navSpy).toHaveBeenCalledWith(expect.objectContaining({ Kind: 'dashboard', DashboardID: 'dash-1' }));

    fixture.destroy();
  });

  it('supports custom card GetPrimaryNavigationTarget (including throw-safety, false suppression, async updates, and external host hint)', () => {
    @Component({ selector: 'mj-test-custom-notif-card', standalone: true, template: '<div>custom</div>' })
    class TestCustomCard extends BaseNotificationCardComponent {
      public Mode: 'throw' | 'suppress' | 'external' = 'throw';
      public override GetPrimaryNavigationTarget() {
        if (this.Mode === 'throw') {
          throw new Error('custom card boom');
        }
        if (this.Mode === 'suppress') {
          return false as const;
        }
        return {
          Intent: { Kind: 'external' as const, Url: 'https://docs.example.com/guide' },
          Label: 'Open Link',
          IconClass: 'fa-solid fa-arrow-up-right-from-square',
        };
      }
    }

    const driverKey = 'TestOpusCustomNotifCard';
    MJGlobal.Instance.ClassFactory.Register(BaseNotificationCardComponent, TestCustomCard, driverKey);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const envInjector = TestBed.inject(EnvironmentInjector);
    const renderer = new InboxNotificationDetailRenderer(envInjector, null);
    const navSpy = vi.fn();
    const callbacks = {
      OnCardAction: vi.fn(),
      OnAgentRequestSubmit: vi.fn(),
      OnNavigateIntent: navSpy,
      OnMarkReadChange: vi.fn(),
      OnMarkDone: vi.fn(),
      OnActionCompleted: vi.fn(),
      OnClearDeepLink: vi.fn(),
    };
    const item = makeNotification('notif-custom-1', {
      CardDriverClass: driverKey,
      Notification: {
        ...makeNotification('notif-custom-1').Notification,
        CardDriverClass: driverKey,
      },
    });

    // 1. Throwing GetPrimaryNavigationTarget fails safe to L0 resolver without breaking header
    renderer.Render(
      container,
      { Item: item, ResolvedBanner: null, AgentRequestForm: null, IsBusy: false, DeepLinkUnavailable: false },
      callbacks,
    );
    expect(container.querySelector('[data-testid="inbox-notif-action-read"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="inbox-notif-action-open"]')?.textContent).toContain(
      'Open Dashboard',
    );

    // 2. Async PrimaryNavigationTargetChange(false) suppresses the Open button
    const mounted = (renderer as unknown as { customCardRef: { instance: TestCustomCard } }).customCardRef.instance;
    mounted.PrimaryNavigationTargetChange.emit(false);
    expect(container.querySelector('[data-testid="inbox-notif-action-open"]')).toBeNull();

    // 3. Async external HTTPS target shows destination host in title & aria-label
    mounted.PrimaryNavigationTargetChange.emit({
      Intent: { Kind: 'external', Url: 'https://docs.example.com/guide' },
      Label: 'Open Link',
      IconClass: 'fa-solid fa-arrow-up-right-from-square',
    });
    const extBtn = container.querySelector<HTMLButtonElement>('[data-testid="inbox-notif-action-open"]');
    expect(extBtn).not.toBeNull();
    expect(extBtn?.title).toBe('Open external link to docs.example.com');
    expect(extBtn?.getAttribute('aria-label')).toBe('Open external link to docs.example.com');

    renderer.Destroy();
    container.remove();
  });

  it('shows all Notifications when clicking Notifications while a built-in standard MJ: User View (Inbox) is active AND Outlook + Teams accounts are connected', async () => {
    const stdInboxViewId = '11111111-1111-4111-8111-111111111101';
    const customVipViewId = '11111111-1111-4111-8111-111111111102';
    const outlookChannelId = 'ch-outlook-1';
    const teamsChannelId = 'ch-teams-1';

    const channelTypes = [
      {
        ID: outlookChannelId,
        Name: 'OutlookGraph',
        DisplayName: 'Microsoft Outlook',
        DriverClass: 'OutlookGraph',
        Category: 'FirstParty',
        AuthMode: 'OAuth2',
        Icon: 'fa-solid fa-envelope',
        IsActive: true,
      },
      {
        ID: teamsChannelId,
        Name: 'TeamsDelegated',
        DisplayName: 'Microsoft Teams',
        DriverClass: 'TeamsDelegated',
        Category: 'FirstParty',
        AuthMode: 'OAuth2',
        Icon: 'fa-brands fa-microsoft',
        IsActive: true,
      },
    ];
    const accounts = [
      {
        ID: 'acct-outlook-1',
        ChannelTypeID: outlookChannelId,
        ChannelTypeName: 'Microsoft Outlook',
        DriverClass: 'OutlookGraph',
        Category: 'FirstParty',
        DisplayLabel: 'Alex Morgan — Outlook',
        AddressOrHandle: 'alex@example.com',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
      {
        ID: 'acct-teams-1',
        ChannelTypeID: teamsChannelId,
        ChannelTypeName: 'Microsoft Teams',
        DriverClass: 'TeamsDelegated',
        Category: 'FirstParty',
        DisplayLabel: 'Alex Morgan — Teams',
        AddressOrHandle: 'alex@example.com',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
    ];
    const outlookThreadRow = {
      ID: 'thread-outlook-1',
      AccountID: 'acct-outlook-1',
      Subject: 'Board Deck Final Signoff',
      Snippet: 'Please review slide 12 before noon.',
      LastMessageAt: '2026-12-31T20:10:00.000Z',
      Status: 'Open',
      IsRead: false,
      IsStarred: false,
      NeedsReply: false,
      IsExternalAudience: false,
      MessageCount: 1,
    };
    const outlookSummary = {
      ThreadID: 'thread-outlook-1',
      SenderName: 'Elena Vance',
      SenderAddress: 'elena@example.com',
      Participants: [],
      HasSentMessage: false,
      MessagesPerHour: 1,
      MentionsCurrentUser: false,
      Tags: [],
    };
    const userViews = [
      {
        ID: stdInboxViewId,
        Name: 'Inbox',
        Description: 'Built-in standard Inbox view',
        IsShared: true,
        IsDefault: true,
        IsStandard: true,
        StandardViewKey: 'inbox',
        IsCustom: false,
        SmartFilterEnabled: false,
        SmartFilterPrompt: null,
        WhereClause: "Status = 'Open'",
      },
      {
        ID: customVipViewId,
        Name: 'VIP Clients',
        Description: 'Custom user view',
        IsShared: false,
        IsDefault: false,
        IsStandard: false,
        StandardViewKey: null,
        IsCustom: true,
        SmartFilterEnabled: false,
        SmartFilterPrompt: null,
        WhereClause: "Subject LIKE '%Board%'",
      },
    ];

    const routeOperation = vi.fn(async (key: string) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify(channelTypes),
              AccountsJSON: JSON.stringify(accounts),
            },
          };
        case 'Inbox.ListThreads':
        case 'Inbox.ListThreadsByUserView':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([outlookThreadRow]),
              ThreadSummariesJSON: JSON.stringify([outlookSummary]),
              TotalCount: 1,
              ViewCountsJSON: JSON.stringify({
                Inbox: 1,
                InboxUnread: 1,
                NeedsReply: 0,
                Starred: 0,
                Snoozed: 0,
                Archive: 0,
                Sent: 0,
                Attachments: 0,
              }),
            },
          };
        case 'Inbox.ListUserViews':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { ViewsJSON: JSON.stringify(userViews) },
          };
        case 'Inbox.GetGovernance':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              EffectivePolicyJSON: null,
              LockedByTierJSON: '{}',
              AppliedPolicyIDsJSON: '[]',
            },
          };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: {} };
      }
    });

    const provider = {
      CurrentUser: { ID: 'user-1', Name: 'Alex Morgan', Email: 'alex@example.com' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) =>
        params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 })),
      ),
      RouteOperation: routeOperation,
      Entities: [],
      EntityByName: () => undefined,
    } as unknown as IMetadataProvider;

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = provider;
    fixture.detectChanges();
    await fixture.componentInstance.Refresh();
    await flushAsync();
    fixture.detectChanges();

    const comp = fixture.componentInstance;
    const el = fixture.nativeElement as HTMLElement;

    // 1. Click the standard built-in Inbox view (sets activeUserViewID = stdInboxViewId, IsCustom = false)
    const inboxViewBtn = el.querySelector<HTMLButtonElement>('[data-testid="inbox-view-inbox"]');
    expect(inboxViewBtn).not.toBeNull();
    inboxViewBtn!.click();
    await flushAsync();
    fixture.detectChanges();

    // Standard built-in Inbox view MUST STILL merge notifications alongside Outlook threads!
    expect(comp.WorkspaceData.Threads.some((t) => t.ID === 'notif-agent-1')).toBe(true);
    expect(comp.WorkspaceData.Threads.some((t) => t.ID === 'notif-share-1')).toBe(true);
    expect(comp.WorkspaceData.Threads.some((t) => t.ID === 'thread-outlook-1')).toBe(true);
    expect(comp.WorkspaceData.TotalThreadCount).toBe(3);

    // 2. Verify mergeNotificationThreadsForScope + computeEffectiveTotalCount directly when
    //    Notifications channel OR INBOX_NOTIFICATIONS_ACCOUNT_ID is active while a standard userViewID is set
    const internal = comp as unknown as {
      activeUserViewID: string | null;
      mergeNotificationThreadsForScope: (
        threads: ReadonlyArray<unknown>,
        view: string,
        channelID: string | null,
        userViewID: string | null,
        accountID: string | null,
      ) => Array<{ ID: string }>;
      computeEffectiveTotalCount: (
        base: number,
        view: string,
        channelID: string | null,
        userViewID: string | null,
        accountID: string | null,
      ) => number;
    };
    const notifChannelScoped = internal.mergeNotificationThreadsForScope(
      [],
      'inbox',
      INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID,
      stdInboxViewId,
      null,
    );
    expect(notifChannelScoped.map((t) => t.ID)).toEqual(['notif-agent-1', 'notif-share-1']);
    expect(
      internal.computeEffectiveTotalCount(0, 'inbox', INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID, stdInboxViewId, null),
    ).toBe(2);

    const notifAccountScoped = internal.mergeNotificationThreadsForScope(
      [],
      'inbox',
      null,
      stdInboxViewId,
      INBOX_NOTIFICATIONS_ACCOUNT_ID,
    );
    expect(notifAccountScoped.map((t) => t.ID)).toEqual(['notif-agent-1', 'notif-share-1']);
    expect(
      internal.computeEffectiveTotalCount(0, 'inbox', null, stdInboxViewId, INBOX_NOTIFICATIONS_ACCOUNT_ID),
    ).toBe(2);

    // 3. Click Notifications channel in the left rail (with Outlook + Teams connected!) -> MUST show all notifications, never "All caught up"!
    const notifChannelBtn = el.querySelector<HTMLButtonElement>('[data-testid="inbox-channel-notifications"]');
    expect(notifChannelBtn).not.toBeNull();
    notifChannelBtn!.click();
    await flushAsync();
    fixture.detectChanges();

    expect(comp.WorkspaceData.Threads.map((t) => t.ID)).toEqual(['notif-agent-1', 'notif-share-1']);
    expect(comp.WorkspaceData.TotalThreadCount).toBe(2);
    expect(el.textContent).not.toContain('All caught up');
    expect(el.querySelector('[data-testid="inbox-thread-row-notif-agent-1"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="inbox-thread-row-notif-share-1"]')).not.toBeNull();

    // 4. Custom MJ: User View (IsCustom = true) MUST still exclude notifications
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-views-more-toggle"]')!.click();
    const customViewBtn = el.querySelector<HTMLButtonElement>(`[data-testid="inbox-custom-view-${customVipViewId}"]`);
    expect(customViewBtn).not.toBeNull();
    customViewBtn!.click();
    await flushAsync();
    fixture.detectChanges();

    expect(comp.WorkspaceData.Threads.map((t) => t.ID)).toEqual(['thread-outlook-1']);
    expect(comp.WorkspaceData.TotalThreadCount).toBe(1);

    fixture.destroy();
  });

  it('InboxRemoteDataAdapter never emits "(Sender loading...)" for Outlook Automatic reply or empty-sender summaries', async () => {
    const routeOperation = vi.fn(async (key: string) => {
      if (key === 'Inbox.ListThreads') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ThreadsJSON: JSON.stringify([
              {
                ID: 'thr-ooo-1',
                AccountID: 'acct-outlook-1',
                Subject: 'Automatic reply: Q4 Planning Sync',
                Snippet: 'I am out of the office until Monday.',
                LastMessageAt: '2026-12-31T18:00:00.000Z',
                Status: 'Open',
                IsRead: false,
                IsStarred: false,
                NeedsReply: false,
                IsExternalAudience: true,
                MessageCount: 1,
              },
              {
                ID: 'thr-missing-2',
                AccountID: 'acct-outlook-1',
                Subject: 'Status Report',
                Snippet: 'Automated digest',
                LastMessageAt: '2026-12-31T17:00:00.000Z',
                Status: 'Open',
                IsRead: true,
                IsStarred: false,
                NeedsReply: false,
                IsExternalAudience: false,
                MessageCount: 1,
              },
            ]),
            ThreadSummariesJSON: JSON.stringify([
              {
                ThreadID: 'thr-ooo-1',
                SenderName: '',
                SenderAddress: '',
                Participants: [],
                HasSentMessage: false,
                MessagesPerHour: 1,
                MentionsCurrentUser: false,
                Tags: [],
              },
              {
                ThreadID: 'thr-missing-2',
                SenderName: '',
                SenderAddress: '',
                Participants: [],
                HasSentMessage: false,
                MessagesPerHour: 1,
                MentionsCurrentUser: false,
                Tags: [],
              },
            ]),
            TotalCount: 2,
          },
        };
      }
      if (key === 'Inbox.GetThread') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Found: true,
            ThreadJSON: JSON.stringify({
              ID: 'thr-ooo-1',
              AccountID: 'acct-outlook-1',
              Subject: 'Automatic reply: Q4 Planning Sync',
              Snippet: 'I am out of the office until Monday.',
              LastMessageAt: '2026-12-31T18:00:00.000Z',
              Status: 'Open',
              IsRead: false,
              IsStarred: false,
              NeedsReply: false,
              IsExternalAudience: true,
              MessageCount: 1,
            }),
            MessagesJSON: JSON.stringify([
              {
                ID: 'msg-ooo-1',
                ThreadID: 'thr-ooo-1',
                MessageKind: 'Message',
                Direction: 'Inbound',
                SenderName: '',
                SenderAddress: '',
                RecipientsJSON: '[]',
                Subject: 'Automatic reply: Q4 Planning Sync',
                BodyPlainText: 'I am out of the office until Monday.',
                BodyHTML: null,
                ReceivedAt: '2026-12-31T18:00:00.000Z',
                IsDraft: false,
                OutboxState: 'None',
              },
            ]),
            LinksJSON: '[]',
            TagsJSON: '[]',
          },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    });

    const provider = {
      CurrentUser: { ID: 'user-1', Name: 'Alex Morgan', Email: 'alex@example.com' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RouteOperation: routeOperation,
    } as unknown as IMetadataProvider;

    const adapter = new InboxRemoteDataAdapter(provider);
    const listed = await adapter.ListThreadsForView('inbox', null, [], []);
    expect(listed.Threads).toHaveLength(2);
    expect(listed.Threads[0].SenderName).toBe('Automatic Reply');
    expect(listed.Threads[1].SenderName).toBe('Unknown sender');
    expect(listed.Threads.every((t) => t.SenderName !== '(Sender loading...)')).toBe(true);

    const hydrated = await adapter.HydrateThread(listed.Threads[0], [], []);
    expect(hydrated.SenderName).toBe('Automatic Reply');
    expect(hydrated.SenderName).not.toBe('(Sender loading...)');

    // Never mix person A's summary name with person B's hydrated message address (Opus M4)
    routeOperation.mockResolvedValueOnce({
      Success: true,
      ResultCode: 'SUCCESS',
      Output: {
        Found: true,
        ThreadJSON: JSON.stringify({
          ID: 'thr-pair-1',
          AccountID: 'acct-outlook-1',
          Subject: 'Quarterly Sync',
          Snippet: 'See you there',
          LastMessageAt: '2026-12-31T18:00:00.000Z',
          Status: 'Open',
          IsRead: false,
          IsStarred: false,
          NeedsReply: false,
          IsExternalAudience: true,
          MessageCount: 1,
        }),
        MessagesJSON: JSON.stringify([
          {
            ID: 'msg-pair-1',
            ThreadID: 'thr-pair-1',
            MessageKind: 'Message',
            Direction: 'Inbound',
            SenderName: '',
            SenderAddress: 'bob@partner.org',
            RecipientsJSON: '[]',
            Subject: 'Quarterly Sync',
            BodyPlainText: 'See you there',
            BodyHTML: null,
            ReceivedAt: '2026-12-31T18:00:00.000Z',
            IsDraft: false,
            OutboxState: 'None',
          },
        ]),
        LinksJSON: '[]',
        TagsJSON: '[]',
      },
    });
    const hydratedPair = await adapter.HydrateThread(
      { ...listed.Threads[1], ID: 'thr-pair-1', SenderName: 'Alice Summary', SenderAddress: 'alice@partner.org' },
      [],
      [],
    );
    expect(hydratedPair.SenderAddress).toBe('bob@partner.org');
    expect(hydratedPair.SenderName).toBe('bob@partner.org');
  });

  it('switches immediately from Needs You + Outlook/Teams channel filter to Notifications when Bell navigation arrives (both channel=notifications and view=notifications)', async () => {
    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = createMockProvider({ IncludeOutlookAccount: true });
    fixture.detectChanges();
    await fixture.componentInstance.Refresh();
    await flushAsync();
    fixture.detectChanges();

    const comp = fixture.componentInstance;
    const el = fixture.nativeElement as HTMLElement;

    // 1. User filters Inbox to Needs You + an external channel (Microsoft Outlook / Teams Channels)
    comp.ApplyNavigationState({
      View: 'needsYou',
      ChannelTypeID: 'ch-outlook-1',
      AccountID: null,
    });
    await flushAsync();
    fixture.detectChanges();

    // Notifications are hidden while filtered to the external channel
    expect(el.querySelector('[data-testid="inbox-thread-row-notif-agent-1"]')).toBeNull();
    expect(el.querySelector('[data-testid="inbox-thread-row-notif-share-1"]')).toBeNull();

    // 2. Bell icon clicks deliver { View: 'inbox', ChannelTypeID: 'notifications', AccountID: null }
    comp.ApplyNavigationState({
      View: 'inbox',
      ChannelTypeID: 'notifications',
      AccountID: null,
    });
    await flushAsync();
    fixture.detectChanges();

    expect(el.querySelector('[data-testid="inbox-thread-row-notif-agent-1"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="inbox-thread-row-notif-share-1"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="inbox-thread-row-thread-outlook-1"]')).toBeNull();

    // 3. Even if an account filter was active and legacy { View: 'notifications' } is applied, it clears the conflicting channel/account and shows notifications
    comp.ApplyNavigationState({
      View: 'needsYou',
      ChannelTypeID: null,
      AccountID: 'acct-outlook-1',
    });
    await flushAsync();
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="inbox-thread-row-notif-share-1"]')).toBeNull();

    comp.ApplyNavigationState({ View: 'notifications' });
    await flushAsync();
    fixture.detectChanges();

    expect(el.querySelector('[data-testid="inbox-thread-row-notif-agent-1"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="inbox-thread-row-notif-share-1"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="inbox-thread-row-thread-outlook-1"]')).toBeNull();

    fixture.destroy();
  });

  it('prevents saved UserInfoEngine Teams/Outlook channel preferences from overwriting Notifications on cold bell navigation', async () => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) => {
      if (key === 'Inbox/UserSettings') {
        return JSON.stringify({
          Version: 1,
          Stream: {
            ActiveView: 'needsYou',
            ChannelTypeID: 'ch-outlook-1',
            ActiveUserViewID: null,
            HasAttachmentsOnly: false,
          },
        });
      }
      return undefined;
    });

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = createMockProvider({ IncludeOutlookAccount: true });
    fixture.componentInstance.InitialView = 'inbox';
    fixture.componentInstance.InitialChannelID = INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID;
    fixture.componentInstance.ExplicitQueryParams = {
      View: true,
      Channel: false,
      Thread: false,
      Scheduling: false,
    };
    fixture.detectChanges();
    await fixture.componentInstance.Refresh();
    await flushAsync();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="inbox-thread-row-notif-agent-1"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="inbox-thread-row-notif-share-1"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="inbox-thread-row-thread-outlook-1"]')).toBeNull();

    fixture.destroy();
  });

  it('honors view-only switches (snoozed, calendar) while Notifications is active by dropping the incompatible Notifications channel', async () => {
    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = createMockProvider({ IncludeOutlookAccount: true });
    fixture.detectChanges();
    await fixture.componentInstance.Refresh();
    await flushAsync();
    fixture.detectChanges();

    const comp = fixture.componentInstance;

    // Start in Notifications channel
    comp.ApplyNavigationState({
      View: 'inbox',
      ChannelTypeID: INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID,
      AccountID: null,
    });
    await flushAsync();
    fixture.detectChanges();
    expect(comp.InitialChannelID).toBe(INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID);
    expect(comp.InitialView).toBe('inbox');

    // View-only switch to 'snoozed' (as triggered by SwitchInboxView agent tool / InitialView setter)
    comp.ApplyNavigationState({ View: 'snoozed' });
    await flushAsync();
    fixture.detectChanges();
    expect(comp.InitialView).toBe('snoozed');
    expect(comp.InitialChannelID).toBeNull();

    // Return to Notifications, then view-only switch to 'calendar'
    comp.ApplyNavigationState({ ChannelTypeID: INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID });
    await flushAsync();
    expect(comp.InitialChannelID).toBe(INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID);

    comp.ApplyNavigationState({ View: 'calendar' });
    await flushAsync();
    fixture.detectChanges();
    expect(comp.InitialView).toBe('calendar');
    expect(comp.InitialChannelID).toBeNull();

    fixture.destroy();
  });

  it('auto-marks an unread notification read on detail interaction (Open Target / card action) without overriding Mark Unread or passive load', async () => {
    const markReadSpy = vi
      .spyOn(InboxNotificationAdapter.prototype, 'MarkNotificationRead')
      .mockResolvedValue(true);
    const navSpy = vi.fn();

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = createMockProvider({ IncludeOutlookAccount: true });
    fixture.componentInstance.NotificationNavigateRequested.subscribe(navSpy);
    fixture.detectChanges();
    await fixture.componentInstance.Refresh();
    await flushAsync();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    const detailHost = el.querySelector<HTMLElement>('[data-testid="inbox-notification-detail-host"]')!;
    expect(detailHost.hidden).toBe(false);

    // 1. Passive initial load of the first unread notification (notif-agent-1) MUST stay unread
    expect(markReadSpy).not.toHaveBeenCalled();
    expect(
      detailHost.querySelector('[data-testid="inbox-notif-action-read"]')?.textContent,
    ).toBe('Mark Read');

    // 2. Clicking Notification Preferences gear does NOT mark the notification read
    detailHost.querySelector<HTMLButtonElement>('[data-testid="inbox-notif-action-prefs"]')!.click();
    await flushAsync();
    fixture.detectChanges();
    expect(markReadSpy).not.toHaveBeenCalled();

    // 3. Focusing the Agent Request Form note textarea marks the unread notification read once
    const noteArea = detailHost.querySelector<HTMLTextAreaElement>('.mj-notif-agent-form textarea');
    expect(noteArea).not.toBeNull();
    noteArea!.focus();
    noteArea!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await flushAsync();
    fixture.detectChanges();
    expect(markReadSpy).toHaveBeenCalledTimes(1);
    expect(markReadSpy).toHaveBeenCalledWith('notif-agent-1', false);
    expect(
      detailHost.querySelector('[data-testid="inbox-notif-action-read"]')?.textContent,
    ).toBe('Mark Unread');

    // 4. Explicitly clicking "Mark Unread" marks it unread, is NOT overridden, AND stays sticky on subsequent interaction!
    markReadSpy.mockClear();
    detailHost.querySelector<HTMLButtonElement>('[data-testid="inbox-notif-action-read"]')!.click();
    await flushAsync();
    fixture.detectChanges();
    expect(markReadSpy).toHaveBeenCalledTimes(1);
    expect(markReadSpy).toHaveBeenCalledWith('notif-agent-1', true);
    expect(
      detailHost.querySelector('[data-testid="inbox-notif-action-read"]')?.textContent,
    ).toBe('Mark Read');

    markReadSpy.mockClear();
    const noteAfterUnread = detailHost.querySelector<HTMLTextAreaElement>('.mj-notif-agent-form textarea')!;
    noteAfterUnread.focus();
    noteAfterUnread.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await flushAsync();
    fixture.detectChanges();
    expect(markReadSpy).not.toHaveBeenCalled();

    // 5. Explicitly clicking "Mark Read" invokes MarkNotificationRead(id, false) ONCE (not doubled!)
    markReadSpy.mockClear();
    detailHost.querySelector<HTMLButtonElement>('[data-testid="inbox-notif-action-read"]')!.click();
    await flushAsync();
    fixture.detectChanges();
    expect(markReadSpy).toHaveBeenCalledTimes(1);
    expect(markReadSpy).toHaveBeenCalledWith('notif-agent-1', false);

    // 6. Select Share notification with 5s linger delay -> clicking Open Dashboard immediately marks it read once AND emits navigation!
    fixture.componentInstance.LayoutPrefs = {
      ...fixture.componentInstance.LayoutPrefs,
      AutoMarkReadMode: 'on-open',
      AutoMarkReadDelaySeconds: 5,
    };
    fixture.detectChanges();
    markReadSpy.mockClear();
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-notif-share-1"]')!.click();
    await flushAsync();
    fixture.detectChanges();
    expect(markReadSpy).not.toHaveBeenCalled();

    const openBtn = detailHost.querySelector<HTMLButtonElement>('[data-testid="inbox-notif-action-open"]')!;
    expect(openBtn).not.toBeNull();
    openBtn.click();
    await flushAsync();
    fixture.detectChanges();
    expect(navSpy).toHaveBeenCalledWith(expect.objectContaining({ Kind: 'dashboard', DashboardID: 'dash-1' }));
    expect(markReadSpy).toHaveBeenCalledTimes(1);
    expect(markReadSpy).toHaveBeenCalledWith('notif-share-1', false);

    // 7. Sticky Mark Unread on Share notification -> clicking Open Dashboard afterwards MUST NOT re-mark it read!
    markReadSpy.mockClear();
    detailHost.querySelector<HTMLButtonElement>('[data-testid="inbox-notif-action-read"]')!.click();
    await flushAsync();
    fixture.detectChanges();
    expect(markReadSpy).toHaveBeenCalledTimes(1);
    expect(markReadSpy).toHaveBeenCalledWith('notif-share-1', true);

    markReadSpy.mockClear();
    detailHost.querySelector<HTMLButtonElement>('[data-testid="inbox-notif-action-open"]')!.click();
    await flushAsync();
    fixture.detectChanges();
    expect(markReadSpy).not.toHaveBeenCalled();

    fixture.destroy();
  });

  it('deduplicates Mark Read and honors sticky Mark Unread for custom notification cards without data-skip-auto-mark-read', async () => {
    @Component({
      standalone: true,
      template: `
        <div class="custom-card-body">
          <button type="button" data-testid="custom-card-unmarked-read" (click)="emitRead(false)">
            Done Reading
          </button>
          <button type="button" data-testid="custom-card-unmarked-unread" (click)="emitRead(true)">
            Keep Unread
          </button>
          <button type="button" data-testid="custom-card-open" (click)="emitOpen()">
            Open Item
          </button>
        </div>
      `,
    })
    class UnmarkedCustomNotificationCardComponent extends BaseNotificationCardComponent {
      public emitRead(unread: boolean): void {
        if (this.Notification) {
          this.MarkReadChange.emit({ NotificationID: this.Notification.ID, Unread: unread });
        }
      }
      public emitOpen(): void {
        this.Navigate.emit({ Kind: 'dashboard', DashboardID: 'dash-custom' });
      }
    }

    const customNotif = makeNotification('notif-custom-1', {
      CardDriverClass: 'UnmarkedCustomCardDriver',
      Notification: {
        ...makeNotification('notif-custom-1').Notification,
        CardDriverClass: 'UnmarkedCustomCardDriver',
      },
    });
    vi.spyOn(InboxNotificationAdapter.prototype, 'ListUnifiedFeed').mockResolvedValue({
      NeedsYouItems: [],
      NeedsYouTotal: 0,
      NeedsYouHasMore: false,
      NeedsYouNextCursor: null,
      Items: [customNotif],
      TotalCount: 1,
      ViewCounts: { ...DEFAULT_COUNTS, Notifications: 1, NotificationsUnread: 1, NeedsYou: 0 },
      HasMore: false,
      NextCursor: null,
    });
    vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetRegistration').mockImplementation((base, key) => {
      if (base === BaseNotificationCardComponent && key === 'UnmarkedCustomCardDriver') {
        return { SubClass: UnmarkedCustomNotificationCardComponent } as ReturnType<
          typeof MJGlobal.Instance.ClassFactory.GetRegistration
        >;
      }
      return null as ReturnType<typeof MJGlobal.Instance.ClassFactory.GetRegistration>;
    });
    const markReadSpy = vi
      .spyOn(InboxNotificationAdapter.prototype, 'MarkNotificationRead')
      .mockResolvedValue(true);

    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = createMockProvider({ IncludeOutlookAccount: false });
    fixture.detectChanges();
    await fixture.componentInstance.Refresh();
    await flushAsync();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(markReadSpy).not.toHaveBeenCalled();

    // Clicking custom card's unmarked Mark Read button fires MarkNotificationRead ONCE (no duplicate from interaction listener!)
    el.querySelector<HTMLButtonElement>('[data-testid="custom-card-unmarked-read"]')!.click();
    await flushAsync();
    fixture.detectChanges();
    expect(markReadSpy).toHaveBeenCalledTimes(1);
    expect(markReadSpy).toHaveBeenCalledWith('notif-custom-1', false);

    // Clicking custom card's unmarked Mark Unread button marks it unread ONCE and stays sticky even after clicking Open Item!
    markReadSpy.mockClear();
    el.querySelector<HTMLButtonElement>('[data-testid="custom-card-unmarked-unread"]')!.click();
    await flushAsync();
    fixture.detectChanges();
    expect(markReadSpy).toHaveBeenCalledTimes(1);
    expect(markReadSpy).toHaveBeenCalledWith('notif-custom-1', true);

    markReadSpy.mockClear();
    el.querySelector<HTMLButtonElement>('[data-testid="custom-card-open"]')!.click();
    await flushAsync();
    fixture.detectChanges();
    expect(markReadSpy).not.toHaveBeenCalled();

    fixture.destroy();
  });
});
