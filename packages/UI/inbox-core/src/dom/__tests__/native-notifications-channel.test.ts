// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  BuildNativeNotificationsChannelType,
  CreateFailClosedGovernancePolicy,
  INBOX_NOTIFICATIONS_ACCOUNT_ID,
  INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID,
  INBOX_NOTIFICATIONS_DRIVER_CLASS,
  PartitionNeedsYouThreads,
  type InboxChannelTypeModel,
  type InboxThreadModel,
  type InboxWorkspaceData,
} from '../../index.js';
import { MJInboxWorkspaceController } from '../workspace.controller.js';

function createOutlookChannel(): InboxChannelTypeModel {
  return {
    ID: 'ch-outlook-1',
    Name: 'OutlookGraph',
    DisplayName: 'Microsoft Outlook',
    DriverClass: 'OutlookGraph',
    Category: 'FirstParty',
    AuthMode: 'OAuth2',
    Icon: 'fa-solid fa-envelope',
    IsActive: true,
    Capabilities: {
      Shape: 'Mail',
      SupportsRichHtml: true,
      SupportsThreads: true,
      SupportsAttachments: true,
      ReadStateMode: 'Bidirectional',
      CachePolicy: 'EncryptedBodyCache',
      ExternalAudienceAware: true,
    },
  };
}

function createEmailThread(overrides?: Partial<InboxThreadModel>): InboxThreadModel {
  return {
    ID: 'thread-email-1',
    ItemKind: 'thread',
    AccountID: 'acct-outlook-1',
    ChannelTypeID: 'ch-outlook-1',
    ChannelDisplayName: 'Microsoft Outlook',
    ChannelDriverClass: 'OutlookGraph',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Mail',
    SourceChannelKind: 'Email',
    Subject: 'Q4 Board Deck Review',
    Snippet: 'Sharing the latest draft ahead of Tuesday.',
    SenderName: 'Elena Vance',
    SenderAddress: 'elena@example.com',
    Participants: [],
    LastActivityAt: '2026-12-31T20:00:00.000Z',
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
    EntityLinks: [],
    Messages: [],
    IsHydrated: true,
    ...overrides,
  };
}

function createNotificationItem(overrides?: Partial<InboxThreadModel>): InboxThreadModel {
  return {
    ID: 'notif-1',
    ItemKind: 'notification',
    NotificationID: 'notif-1',
    NeedsAction: true,
    ActionCompletedAt: null,
    NotificationIconClass: 'fa-solid fa-comment-dots',
    NotificationSourceAppName: 'AI',
    NotificationTypeName: 'Agent Feedback Request',
    NotificationPriority: 'High',
    AccountID: INBOX_NOTIFICATIONS_ACCOUNT_ID,
    ChannelTypeID: INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID,
    ChannelDisplayName: 'Notifications',
    ChannelDriverClass: INBOX_NOTIFICATIONS_DRIVER_CLASS,
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Ticket',
    SourceChannelKind: 'Notifications',
    Subject: 'Approve Q4 Enterprise Renewal Briefing',
    Snippet: 'Agent Manager needs your approval and release preferences.',
    SenderName: 'Agent Manager',
    SenderAddress: 'AI',
    Participants: [],
    LastActivityAt: '2026-12-31T20:45:00.000Z',
    Status: 'Open',
    IsRead: false,
    UnreadCount: 1,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 0,
    MentionsCurrentUser: false,
    Tags: ['AI'],
    TriagePriority: 'High',
    EntityLinks: [],
    Messages: [],
    IsHydrated: true,
    ...overrides,
  };
}

function createUnifiedData(overrides?: Partial<InboxWorkspaceData>): InboxWorkspaceData {
  return {
    Threads: [
      createNotificationItem(),
      createNotificationItem({
        ID: 'notif-2',
        NotificationID: 'notif-2',
        NeedsAction: false,
        NotificationIconClass: 'fa-solid fa-share-nodes',
        NotificationSourceAppName: 'Data Explorer',
        NotificationPriority: 'Normal',
        TriagePriority: null,
        Subject: 'Maya Lin shared Dashboard with you',
        Snippet: 'Maya Lin shared "Q4 Revenue Forecast Dashboard" with you.',
        SenderName: 'Data Explorer',
        LastActivityAt: '2026-12-31T20:30:00.000Z',
      }),
      createEmailThread(),
    ],
    TotalThreadCount: 3,
    ChannelTypes: [BuildNativeNotificationsChannelType(), createOutlookChannel()],
    Accounts: [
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
    ],
    Rules: [],
    Governance: {
      EffectivePolicy: CreateFailClosedGovernancePolicy(),
      LockedByTier: {},
      AppliedPolicyIDs: [],
    },
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    SlotContributions: [],
    ViewCounts: {
      Inbox: 1,
      InboxUnread: 1,
      NeedsYou: 1,
      Notifications: 2,
      NotificationsUnread: 2,
      Unread: 3,
      NeedsReply: 0,
      Starred: 0,
      Snoozed: 0,
      Archive: 0,
      Sent: 0,
      Attachments: 0,
    },
    NotificationsEnabled: true,
    ...overrides,
  };
}

describe('Native Notifications Channel inside 3-Pane Unified Inbox (L0/L1)', () => {
  let host: HTMLElement;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    host.remove();
  });

  it('partitions open NeedsAction items priority-first above chronological items without disturbing NeedsReply email order', () => {
    const { NeedsYou, Chronological } = PartitionNeedsYouThreads([
      createNotificationItem({ ID: 'n-fyi', NeedsAction: false, NotificationPriority: 'Normal', TriagePriority: null }),
      createNotificationItem({ ID: 'n-normal', NeedsAction: true, NotificationPriority: 'Normal', TriagePriority: null }),
      createNotificationItem({ ID: 'n-high', NeedsAction: true, NotificationPriority: 'High', TriagePriority: 'High' }),
      createEmailThread({ ID: 't-reply', NeedsReply: true }),
    ]);
    expect(NeedsYou.map((x) => x.ID)).toEqual(['n-high', 'n-normal']);
    expect(Chronological.map((x) => x.ID)).toEqual(['n-fyi', 't-reply']);
  });

  it('renders Notifications as a native channel alongside Outlook with unread badge, pinned Needs You section, and right-pane detail delegation', () => {
    const renderNotifSpy = vi.fn((container: HTMLElement, item: InboxThreadModel | null) => {
      container.textContent = item ? `NOTIF:${item.Subject}` : '';
    });
    const markAllSpy = vi.fn();

    const ctrl = new MJInboxWorkspaceController({
      Data: createUnifiedData(),
      Callbacks: {
        OnRenderNotificationDetail: renderNotifSpy,
        OnMarkAllNotificationsRead: markAllSpy,
      },
    });
    ctrl.Mount(host);

    // Left rail has BOTH Notifications channel (with bell SVG + unread count badge) AND Outlook channel
    const notifChannelBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-channel-notifications"]');
    const outlookChannelBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-channel-ch-outlook-1"]');
    expect(notifChannelBtn).not.toBeNull();
    expect(outlookChannelBtn).not.toBeNull();
    expect(notifChannelBtn?.querySelector('[data-vendor="notifications"]')).not.toBeNull();
    expect(
      host.querySelector('[data-testid="inbox-channel-notifications-unread-badge"]')?.textContent,
    ).toBe('2');

    // Middle list has pinned NEEDS YOU section + unified rows for BOTH notifications and Outlook email
    const needsYouSection = host.querySelector('[data-testid="inbox-needs-you-section"]');
    expect(needsYouSection).not.toBeNull();
    expect(needsYouSection?.textContent).toContain('Needs you (1)');
    expect(host.querySelector('[data-testid="inbox-thread-row-notif-1"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-thread-row-notif-2"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-thread-row-thread-email-1"]')).not.toBeNull();

    // Selecting the notification renders inside standard right-pane notification detail host (hiding composer)
    const detailHost = host.querySelector<HTMLElement>('[data-testid="inbox-notification-detail-host"]');
    expect(detailHost?.hidden).toBe(false);
    expect(detailHost?.textContent).toContain('NOTIF:Approve Q4 Enterprise Renewal Briefing');
    expect(host.querySelector<HTMLElement>('.mj-inbox-reply-dock')?.hidden).toBe(true);

    // Clicking the Outlook thread restores standard thread detail & hides notification detail host
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-thread-email-1"]')!.click();
    expect(detailHost?.hidden).toBe(true);
    expect(host.querySelector<HTMLElement>('.mj-inbox-reply-dock')?.hidden).toBe(false);

    // Clicking Notifications channel filters middle list strictly to notifications and surfaces Mark all read
    notifChannelBtn!.click();
    expect(host.querySelector('[data-testid="inbox-thread-row-thread-email-1"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-thread-row-notif-1"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-thread-row-notif-2"]')).not.toBeNull();

    const markAllBtn = host.querySelector<HTMLButtonElement>(
      '[data-testid="inbox-mark-all-notifications-read-btn"]',
    );
    expect(markAllBtn).not.toBeNull();
    markAllBtn!.click();
    expect(markAllSpy).toHaveBeenCalledTimes(1);

    // Collapsing Needs You hides rows inside section cleanly
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-needs-you-toggle"]')!.click();
    expect(host.querySelector('[data-testid="inbox-thread-row-notif-1"]')).toBeNull();

    ctrl.Destroy();
  });

  it('always renders the 3-pane workspace with Left Rail and subtle dismissible Connect Account banner when 0 external accounts are connected', () => {
    const connectSpy = vi.fn();
    const tourSpy = vi.fn();
    const dismissSpy = vi.fn();

    const ctrl = new MJInboxWorkspaceController({
      Data: createUnifiedData({
        Accounts: [],
        ChannelTypes: [BuildNativeNotificationsChannelType()],
        Threads: [createNotificationItem()],
        ShowConnectAccountsBanner: true,
      }),
      Callbacks: {
        OnConnectAccountRequested: connectSpy,
        OnStartConnectTourRequested: tourSpy,
        OnDismissConnectBanner: dismissSpy,
      },
    });
    ctrl.Mount(host);

    // Full 3-pane workspace renders (NO full-page onboarding wall!)
    expect(host.querySelector('[data-testid="inbox-onboarding-empty"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-channel-notifications"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="inbox-thread-list"]')).not.toBeNull();

    // Subtle banner sits cleanly above workspace with tour anchor + actions
    const banner = host.querySelector('[data-testid="inbox-connect-accounts-banner"]');
    expect(banner).not.toBeNull();
    const connectBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-banner-connect-btn"]');
    expect(connectBtn?.getAttribute('data-mj-tour-anchor')).toBe('comm.inbox-connect-accounts');
    connectBtn!.click();
    expect(connectSpy).toHaveBeenCalledTimes(1);

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-banner-tour-btn"]')!.click();
    expect(tourSpy).toHaveBeenCalledTimes(1);

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-banner-dismiss-btn"]')!.click();
    expect(dismissSpy).toHaveBeenCalledTimes(1);

    ctrl.Destroy();
  });

  it('maps ApplyNavigationState({ View: "notifications" }) cleanly onto the native Notifications channel filter', () => {
    const ctrl = new MJInboxWorkspaceController({
      Data: createUnifiedData(),
    });
    ctrl.Mount(host);

    ctrl.ApplyNavigationState({ View: 'notifications' });
    expect(ctrl.GetStreamState().ActiveView).toBe('inbox');
    expect(ctrl.GetStreamState().ChannelTypeID).toBe(INBOX_NOTIFICATIONS_CHANNEL_TYPE_ID);
    expect(host.querySelector('[data-testid="inbox-thread-row-thread-email-1"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-thread-row-notif-1"]')).not.toBeNull();

    ctrl.Destroy();
  });

  it('steps keyboard j/k selection in visual pinned-Needs-You-first order without mutating notifications on Archive', () => {
    const onActionSpy = vi.fn(async () => true);
    const ctrl = new MJInboxWorkspaceController({
      Data: createUnifiedData({
        Threads: [
          createEmailThread({ ID: 'thread-newer', LastActivityAt: '2026-12-31T21:00:00.000Z' }),
          createNotificationItem({
            ID: 'notif-pinned',
            NotificationID: 'notif-pinned',
            NeedsAction: true,
            LastActivityAt: '2026-12-31T19:00:00.000Z',
          }),
        ],
      }),
      Callbacks: {
        OnThreadAction: onActionSpy,
      },
    });
    ctrl.Mount(host);

    // Default selection picks the topmost pinned Needs You item even when an email is newer
    expect(ctrl.GetStreamState().SelectedThreadID).toBe('notif-pinned');

    // Archive shortcut ('e') on a notification is a safe no-op and shows toast feedback
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }));
    expect(onActionSpy).not.toHaveBeenCalled();
    expect(host.querySelector('.mj-inbox-toast')?.textContent).toContain('Notifications');

    // Pressing 'j' advances to the next visual row (the chronological email below)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    expect(ctrl.GetStreamState().SelectedThreadID).toBe('thread-newer');

    ctrl.Destroy();
  });

  it('excludes collapsed Needs You rows from j/k keyboard stepping and respects AutoMarkReadMode for notifications', async () => {
    const onActionSpy = vi.fn(async () => true);
    const ctrl = new MJInboxWorkspaceController({
      LayoutPrefs: { AutoMarkReadMode: 'manual' },
      Data: createUnifiedData({
        Threads: [
          createNotificationItem({
            ID: 'notif-pinned-1',
            NotificationID: 'notif-pinned-1',
            NeedsAction: true,
            IsRead: false,
            LastActivityAt: '2026-12-31T20:45:00.000Z',
          }),
          createNotificationItem({
            ID: 'notif-fyi-1',
            NotificationID: 'notif-fyi-1',
            NeedsAction: false,
            IsRead: false,
            LastActivityAt: '2026-12-31T20:30:00.000Z',
          }),
          createEmailThread({
            ID: 'thread-email-1',
            LastActivityAt: '2026-12-31T20:15:00.000Z',
          }),
        ],
      }),
      Callbacks: {
        OnThreadAction: onActionSpy,
      },
    });
    ctrl.Mount(host);

    // Clicking an unread notification under AutoMarkReadMode: 'manual' does NOT auto-mark read
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-notif-fyi-1"]')!.click();
    expect(onActionSpy).not.toHaveBeenCalled();

    // Collapse the Needs You section -> pressing 'k' from the first chronological row does NOT jump into collapsed hidden rows
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-needs-you-toggle"]')!.click();
    expect(host.querySelector('[data-testid="inbox-thread-row-notif-pinned-1"]')).toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));
    expect(ctrl.GetStreamState().SelectedThreadID).toBe('notif-fyi-1');

    // Pressing 'j' moves cleanly to the next visible chronological thread
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
    expect(ctrl.GetStreamState().SelectedThreadID).toBe('thread-email-1');

    // Switching AutoMarkReadMode to 'on-open' (0s delay) triggers MarkRead via OnThreadAction when clicking unread notification
    ctrl.UpdateLayoutPrefs({ AutoMarkReadMode: 'on-open', AutoMarkReadDelaySeconds: 0 });
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-thread-row-notif-fyi-1"]')!.click();
    await Promise.resolve();
    expect(onActionSpy).toHaveBeenCalledWith('notif-fyi-1', 'MarkRead');

    ctrl.Destroy();
  });

  it('colors notification row avatars from NotificationColor, normalizes bare/Pro FA icons, and never replaces the selected row icon with a focus-within checkbox', () => {
    const ctrl = new MJInboxWorkspaceController({
      Data: createUnifiedData({
        Threads: [
          createNotificationItem({
            ID: 'notif-colored',
            NotificationID: 'notif-colored',
            NotificationIconClass: 'fa-robot',
            NotificationColor: '#16A34A',
          }),
          createNotificationItem({
            ID: 'notif-pro-icon',
            NotificationID: 'notif-pro-icon',
            NeedsAction: false,
            NotificationIconClass: 'fa-light fa-shield-halved',
            NotificationColor: 'not-a-hex; color: red',
          }),
        ],
      }),
    });
    ctrl.Mount(host);

    const coloredAvatar = host.querySelector<HTMLElement>(
      '[data-testid="inbox-thread-row-notif-colored"] [data-testid="inbox-notification-avatar"]',
    );
    expect(coloredAvatar).not.toBeNull();
    expect(coloredAvatar?.dataset['hasTypeColor']).toBe('true');
    expect(coloredAvatar?.style.getPropertyValue('--mj-notif-type-color')).toBe('#16A34A');
    expect(coloredAvatar?.querySelector('i')?.className).toBe('fa-solid fa-robot');

    const invalidColorAvatar = host.querySelector<HTMLElement>(
      '[data-testid="inbox-thread-row-notif-pro-icon"] [data-testid="inbox-notification-avatar"]',
    );
    expect(invalidColorAvatar).not.toBeNull();
    expect(invalidColorAvatar?.dataset['hasTypeColor']).toBeUndefined();
    expect(invalidColorAvatar?.style.getPropertyValue('--mj-notif-type-color')).toBe('');
    expect(invalidColorAvatar?.querySelector('i')?.className).toBe('fa-solid fa-shield-halved');

    // Regression guard: selected/focused rows must NOT trigger bulk-selection checkbox overlay,
    // while explicit avatar hover and keyboard :focus-visible remain accessible (WCAG 2.4.7).
    const cssPath = path.resolve(__dirname, '../../../styles/inbox-widgets.css');
    const cssText = fs.readFileSync(cssPath, 'utf8');
    expect(cssText).not.toContain('.mj-inbox-thread-row:focus-within .mj-inbox-thread-checkbox');
    expect(cssText).toContain('.mj-inbox-thread-avatar-slot:hover .mj-inbox-thread-checkbox');
    expect(cssText).toContain('.mj-inbox-thread-checkbox:focus-visible');

    ctrl.Destroy();
  });
});
