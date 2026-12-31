// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  ApplyLayoutPrefsToInboxUserSettings,
  CreateFailClosedGovernancePolicy,
  DEFAULT_INBOX_USER_SETTINGS,
  INBOX_USER_SETTINGS_KEY,
  InboxUserSettingsToLayoutPrefs,
  NormalizeInboxLayoutPrefs,
  ParseInboxUserSettings,
  SerializeInboxUserSettings,
  type CalendarEventModel,
  type CalendarSourceSummary,
  type InboxWorkspaceData,
  type InboxWorkspaceLayoutPrefs,
} from '../index.js';
import { MJInboxWorkspaceController } from '../dom/index.js';

function createFixtureData(overrides: Partial<InboxWorkspaceData> = {}): InboxWorkspaceData {
  return {
    ChannelTypes: [
      {
        ID: 'ch-outlook',
        Name: 'Outlook',
        DisplayName: 'Outlook Mail',
        DriverClass: 'OutlookGraph',
        Category: 'FirstParty',
        AuthMode: 'OAuthDelegated',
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
      },
      {
        ID: 'ch-teams',
        Name: 'Teams',
        DisplayName: 'Teams Chat',
        DriverClass: 'TeamsDelegatedChat',
        Category: 'FirstParty',
        AuthMode: 'OAuthDelegated',
        Icon: 'fa-solid fa-comments',
        IsActive: true,
        Capabilities: {
          Shape: 'Conversation',
          ConversationModel: 'chat-stream',
          SupportsRichHtml: false,
          SupportsThreads: true,
          SupportsAttachments: true,
          ReadStateMode: 'Bidirectional',
          CachePolicy: 'EncryptedBodyCache',
          ExternalAudienceAware: true,
        },
      },
    ],
    Accounts: [
      {
        ID: 'acct-1',
        ChannelTypeID: 'ch-outlook',
        ChannelTypeName: 'Outlook',
        DriverClass: 'OutlookGraph',
        Category: 'FirstParty',
        DisplayLabel: 'Work Outlook',
        AddressOrHandle: 'me@acme.internal',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
      {
        ID: 'acct-2',
        ChannelTypeID: 'ch-teams',
        ChannelTypeName: 'Teams',
        DriverClass: 'TeamsDelegatedChat',
        Category: 'FirstParty',
        DisplayLabel: 'Work Teams',
        AddressOrHandle: 'me@acme.internal',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
    ],
    Threads: [
      {
        ID: 'thread-unread-att',
        AccountID: 'acct-1',
        ChannelTypeID: 'ch-outlook',
        ChannelDisplayName: 'Outlook Mail',
        ChannelDriverClass: 'OutlookGraph',
        ChannelCategory: 'FirstParty',
        ChannelShape: 'Mail',
        Subject: 'Q4 Budget Deck',
        Snippet: 'Attached budget workbook.',
        SenderName: 'Alex Rivera',
        SenderAddress: 'alex@acme.internal',
        Participants: [{ Name: 'Alex Rivera', Address: 'alex@acme.internal', Role: 'From', IsExternal: false }],
        LastActivityAt: '2026-12-25T11:00:00.000Z',
        Status: 'Open',
        IsRead: false,
        IsStarred: true,
        NeedsReply: true,
        IsExternalAudience: false,
        HasSentMessage: false,
        MessageCount: 1,
        MessagesPerHour: 1,
        MentionsCurrentUser: false,
        AttachmentCount: 1,
        Tags: [],
        PromotionState: 'None',
        EntityLinks: [],
        Messages: [
          {
            ID: 'msg-1',
            ThreadID: 'thread-unread-att',
            MessageKind: 'Original',
            Direction: 'Inbound',
            SenderName: 'Alex Rivera',
            SenderAddress: 'alex@acme.internal',
            Recipients: [{ Name: 'Me', Address: 'me@acme.internal', Role: 'To', IsExternal: false }],
            Subject: 'Q4 Budget Deck',
            BodyPlainText: 'Attached budget workbook.',
            SentOrReceivedAt: '2026-12-25T11:00:00.000Z',
            IsExternalAudience: false,
            Attachments: [{ ID: 'att-1', FileName: 'budget.xlsx', ContentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', SizeBytes: 4096 }],
          },
        ],
      },
      {
        ID: 'thread-read-noatt',
        AccountID: 'acct-2',
        ChannelTypeID: 'ch-teams',
        ChannelDisplayName: 'Teams Chat',
        ChannelDriverClass: 'TeamsDelegatedChat',
        ChannelCategory: 'FirstParty',
        ChannelShape: 'Conversation',
        Subject: 'Quick hello',
        Snippet: 'See you at standup.',
        SenderName: 'Jordan Lee',
        SenderAddress: 'jordan@acme.internal',
        Participants: [{ Name: 'Jordan Lee', Address: 'jordan@acme.internal', Role: 'From', IsExternal: false }],
        LastActivityAt: '2026-12-25T09:00:00.000Z',
        Status: 'Open',
        IsRead: true,
        IsStarred: false,
        NeedsReply: false,
        IsExternalAudience: false,
        HasSentMessage: false,
        MessageCount: 1,
        MessagesPerHour: 1,
        MentionsCurrentUser: false,
        AttachmentCount: 0,
        Tags: [],
        PromotionState: 'None',
        EntityLinks: [],
        Messages: [
          {
            ID: 'msg-2',
            ThreadID: 'thread-read-noatt',
            MessageKind: 'Original',
            Direction: 'Inbound',
            SenderName: 'Jordan Lee',
            SenderAddress: 'jordan@acme.internal',
            Recipients: [{ Name: 'Me', Address: 'me@acme.internal', Role: 'To', IsExternal: false }],
            Subject: 'Quick hello',
            BodyPlainText: 'See you at standup.',
            SentOrReceivedAt: '2026-12-25T09:00:00.000Z',
            IsExternalAudience: false,
          },
        ],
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
    IsLoading: false,
    ...overrides,
  };
}

function createCalendarSources(): CalendarSourceSummary[] {
  return [
    {
      SourceID: 'cal-work',
      AccountID: 'acct-1',
      CalendarID: 'cal-work',
      Provider: 'OutlookGraph',
      DisplayName: 'Work Calendar',
      Color: '#2563eb',
      IsPrimary: true,
      CanEdit: true,
      Visible: true,
      HealthStatus: 'Healthy',
      Capabilities: {
        SupportsCalendarRead: true,
        SupportsCalendarWrite: true,
        SupportsFreeBusy: true,
        SupportsRsvp: true,
        SupportsOnlineMeetings: true,
      },
    },
    {
      SourceID: 'cal-personal',
      AccountID: 'acct-1',
      CalendarID: 'cal-personal',
      Provider: 'OutlookGraph',
      DisplayName: 'Personal Calendar',
      Color: '#16a34a',
      IsPrimary: false,
      CanEdit: true,
      Visible: true,
      HealthStatus: 'Healthy',
      Capabilities: {
        SupportsCalendarRead: true,
        SupportsCalendarWrite: true,
        SupportsFreeBusy: true,
        SupportsRsvp: true,
        SupportsOnlineMeetings: false,
      },
    },
  ];
}

function createCalendarEvents(): CalendarEventModel[] {
  return [
    {
      ID: 'evt-1',
      SourceID: 'cal-work',
      AccountID: 'acct-1',
      CalendarID: 'cal-work',
      ExternalEventID: 'ext-1',
      Provider: 'OutlookGraph',
      Subject: 'Sprint Planning',
      StartIso: '2026-10-15T15:00:00.000Z',
      EndIso: '2026-10-15T16:00:00.000Z',
      IsAllDay: false,
      IsCancelled: false,
      ResponseStatus: 'Accepted',
      Attendees: [],
      CanEdit: true,
      SourceColor: '#2563eb',
      SourceDisplayName: 'Work Calendar',
    },
    {
      ID: 'evt-2',
      SourceID: 'cal-personal',
      AccountID: 'acct-1',
      CalendarID: 'cal-personal',
      ExternalEventID: 'ext-2',
      Provider: 'OutlookGraph',
      Subject: 'Dentist Appointment',
      StartIso: '2026-10-15T17:00:00.000Z',
      EndIso: '2026-10-15T18:00:00.000Z',
      IsAllDay: false,
      IsCancelled: false,
      ResponseStatus: 'Accepted',
      Attendees: [],
      CanEdit: true,
      SourceColor: '#16a34a',
      SourceDisplayName: 'Personal Calendar',
    },
  ];
}

describe('InboxUserSettings complete schema & round-trip persistence', () => {
  it('round-trips every Layout, Stream, Calendar, Sending, Sync, Triage, Reading, and Privacy field losslessly', () => {
    expect(INBOX_USER_SETTINGS_KEY).toBe('Inbox/UserSettings');
    const base = ParseInboxUserSettings(null);
    expect(base).toEqual(DEFAULT_INBOX_USER_SETTINGS);

    const projected = InboxUserSettingsToLayoutPrefs(base);
    const mutated: InboxWorkspaceLayoutPrefs = NormalizeInboxLayoutPrefs({
      ...projected,
      NavMode: 'slim',
      NavWidth: 220,
      ListWidth: 360,
      ListCollapsed: true,
      InspectorCollapsed: true,
      InspectorWidth: 340,
      PreviewPaneWidth: 620,
      Density: 'compact',
      ThreadViewMode: 'timeline',
      HtmlEmailCanvasMode: 'light-paper',
      ReadingPaneWidth: 'focused',
      BumpOnOwnReply: 'always',
      UnreadOnly: true,
      HasAttachmentsOnly: true,
      ActiveView: 'starred',
      ActiveUserViewID: 'view-custom-42',
      ChannelTypeID: 'ch-outlook',
      ShowMyDayRail: true,
      CalendarViewMode: 'month',
      HiddenCalendarSourceIDs: ['cal-personal', 'CAL-PERSONAL', '  cal-team  '],
      SchedulingOpen: true,
      SchedulingSubView: 'booking',
      RequireExternalConfirmation: true,
      UndoSendDelaySeconds: 15,
      DefaultEmailReplyMode: 'reply-all',
      AlwaysShowEmailComposer: true,
      AutoSyncIntervalSeconds: 0,
      SyncTagsToSourceDefault: false,
      WriteCorrelationIdToSourceDefault: false,
      MirrorSnoozeToFolder: true,
      AutoMarkReadMode: 'manual',
      AutoMarkReadDelaySeconds: 5,
      TrustedImageSenders: ['partner@example.org'],
    });

    const applied = ApplyLayoutPrefsToInboxUserSettings(base, mutated);
    const serialized = SerializeInboxUserSettings(applied);
    const parsed = ParseInboxUserSettings(serialized);

    expect(parsed.Layout).toMatchObject({
      RailMode: 'slim',
      RailWidthPx: 220,
      ListWidthPx: 360,
      ListCollapsed: true,
      InspectorOpen: false,
      InspectorWidthPx: 340,
      PreviewPaneWidthPx: 620,
      ThreadViewStyle: 'timeline',
      Density: 'compact',
      EmailBackground: 'light',
      ReadingPaneWidth: 'focused',
      BumpOnOwnReply: 'always',
      ShowMyDayRail: true,
      CalendarViewMode: 'month',
    });
    expect(parsed.Stream).toEqual({
      UnreadOnly: true,
      HasAttachmentsOnly: true,
      ActiveView: 'starred',
      ActiveUserViewID: 'view-custom-42',
      ChannelTypeID: 'ch-outlook',
    });
    expect(parsed.Calendar).toEqual({
      ViewMode: 'month',
      ShowMyDayRail: true,
      HiddenCalendarSourceIDs: ['cal-personal', 'cal-team'],
      SchedulingOpen: true,
      SchedulingSubView: 'booking',
    });

    const reProjected = InboxUserSettingsToLayoutPrefs(parsed);
    expect(reProjected).toEqual(mutated);
  });

  it('recovers cleanly from corrupt JSON, malformed enums, and keeps Layout/Calendar ViewMode + ShowMyDayRail in lockstep', () => {
    expect(ParseInboxUserSettings('{not-valid-json')).toEqual(DEFAULT_INBOX_USER_SETTINGS);
    expect(ParseInboxUserSettings('[]')).toEqual(DEFAULT_INBOX_USER_SETTINGS);

    const sanitized = ParseInboxUserSettings(
      JSON.stringify({
        Layout: {
          RailMode: 'bogus',
          Density: 'ultra-dense',
          ListCollapsed: 'yes',
          ShowMyDayRail: true,
          CalendarViewMode: 'day',
        },
        Stream: {
          UnreadOnly: 'true',
          HasAttachmentsOnly: true,
          ActiveView: 'invalid-view',
          ActiveUserViewID: '   ',
          ChannelTypeID: 123,
        },
        Calendar: {
          ViewMode: 'invalid-mode',
          HiddenCalendarSourceIDs: ['cal-1', null, 42, '   ', 'CAL-1', 'cal-2'],
          SchedulingOpen: true,
          SchedulingSubView: 'invalid-subview',
        },
      }),
    );

    expect(sanitized.Layout.RailMode).toBe('full');
    expect(sanitized.Layout.Density).toBe('comfortable');
    expect(sanitized.Layout.ListCollapsed).toBe(false);
    // Legacy Layout values populate Calendar when Calendar values are absent/invalid
    expect(sanitized.Layout.ShowMyDayRail).toBe(true);
    expect(sanitized.Calendar.ShowMyDayRail).toBe(true);
    expect(sanitized.Layout.CalendarViewMode).toBe('day');
    expect(sanitized.Calendar.ViewMode).toBe('day');
    expect(sanitized.Stream).toEqual({
      UnreadOnly: false,
      HasAttachmentsOnly: true,
      ActiveView: 'inbox',
      ActiveUserViewID: null,
      ChannelTypeID: null,
    });
    expect(sanitized.Calendar.HiddenCalendarSourceIDs).toEqual(['cal-1', 'cal-2']);
    expect(sanitized.Calendar.SchedulingOpen).toBe(true);
    expect(sanitized.Calendar.SchedulingSubView).toBe('team');
  });

  it('migrates legacy Reading and Privacy fields during Inbox/LayoutState fallback (M7)', () => {
    const migrated = ParseInboxUserSettings(
      null,
      JSON.stringify({
        autoMarkReadMode: 'manual',
        autoMarkReadDelaySeconds: 8,
        trustedImageSenders: ['Sender@Example.org', 'sender@example.org'],
      }),
    );
    expect(migrated.Reading).toEqual({
      AutoMarkReadMode: 'manual',
      AutoMarkReadDelaySeconds: 8,
    });
    expect(migrated.Privacy).toEqual({
      TrustedImageSenders: ['sender@example.org'],
    });
  });
});

describe('MJInboxWorkspaceController preference emission, hydration, and deep-link precedence', () => {
  it('emits OnLayoutChange on every UI toggle and restores exact DOM state on recreate without save loops', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    let savedPrefs: InboxWorkspaceLayoutPrefs = NormalizeInboxLayoutPrefs(null);
    const onLayoutChange = vi.fn((next: InboxWorkspaceLayoutPrefs) => {
      savedPrefs = next;
    });

    const first = new MJInboxWorkspaceController({
      Data: createFixtureData(),
      CalendarSources: createCalendarSources(),
      CalendarEvents: createCalendarEvents(),
      CalendarNow: new Date('2026-10-15T12:00:00Z'),
      Callbacks: {
        OnLayoutChange: onLayoutChange,
        OnLoadCalendarEvents: async () => ({
          Success: true,
          Sources: createCalendarSources(),
          Events: createCalendarEvents(),
        }),
      },
    });
    try {
      first.Mount(host);
      expect(onLayoutChange).not.toHaveBeenCalled();

      // Toggle UnreadOnly, HasAttachmentsOnly, Density (Compact), My Day, Slim Rail, List Collapse
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-unread-toggle"]')!.click();
      expect(savedPrefs.UnreadOnly).toBe(true);

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-attachments-toggle"]')!.click();
      expect(savedPrefs.HasAttachmentsOnly).toBe(true);

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-density-toggle"]')!.click();
      expect(savedPrefs.Density).toBe('compact');

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-my-day-toggle-btn"]')!.click();
      expect(savedPrefs.ShowMyDayRail).toBe(true);

      // Channel filter pill
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-channel-ch-outlook"]')!.click();
      expect(savedPrefs.ChannelTypeID).toBe('ch-outlook');

      // Left rail mode (slim)
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-slim-nav-btn"]')!.click();
      expect(savedPrefs.NavMode).toBe('slim');

      // Switch to Calendar, change CalendarViewMode to month, hide cal-personal source
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-calendar-btn"]')!.click();
      expect(savedPrefs.ActiveView).toBe('calendar');

      host.querySelector<HTMLButtonElement>('[data-testid="cal-view-month-btn"]')!.click();
      expect(savedPrefs.CalendarViewMode).toBe('month');

      const personalCheckbox = host.querySelector<HTMLInputElement>(
        '[data-testid="cal-source-toggle-cal-personal"], input[type="checkbox"][data-source-id="cal-personal"]',
      );
      if (personalCheckbox) {
        personalCheckbox.click();
        expect(savedPrefs.HiddenCalendarSourceIDs).toContain('cal-personal');
      } else {
        // Fallback: locate checkbox inside source label row
        const checkboxes = Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
        const secondCb = checkboxes.find((cb) => cb.closest('label')?.textContent?.includes('Personal Calendar'));
        expect(secondCb).toBeTruthy();
        secondCb!.click();
        expect(savedPrefs.HiddenCalendarSourceIDs).toContain('cal-personal');
      }
    } finally {
      first.Destroy();
    }

    // Recreate controller from persisted JSON (simulating full page reload)
    const persistedJson = SerializeInboxUserSettings(
      ApplyLayoutPrefsToInboxUserSettings(ParseInboxUserSettings(null), savedPrefs),
    );
    const reloadedPrefs = InboxUserSettingsToLayoutPrefs(ParseInboxUserSettings(persistedJson));
    const onReloadLayoutChange = vi.fn();

    const second = new MJInboxWorkspaceController({
      Data: createFixtureData({
        InitialView: 'inbox',
        InitialChannelID: reloadedPrefs.ChannelTypeID,
      }),
      LayoutPrefs: reloadedPrefs,
      CalendarSources: createCalendarSources(),
      CalendarEvents: createCalendarEvents(),
      CalendarNow: new Date('2026-10-15T12:00:00Z'),
      Callbacks: {
        OnLayoutChange: onReloadLayoutChange,
        OnLoadCalendarEvents: async () => ({
          Success: true,
          Sources: createCalendarSources(),
          Events: createCalendarEvents(),
        }),
      },
    });
    try {
      second.Mount(host);
      // Zero save loop on mount or programmatic UpdateLayoutPrefs!
      expect(onReloadLayoutChange).not.toHaveBeenCalled();

      expect(host.querySelector('[data-testid="inbox-unread-toggle"]')?.getAttribute('aria-pressed')).toBe('true');
      expect(host.querySelector('[data-testid="inbox-attachments-toggle"]')?.getAttribute('aria-pressed')).toBe('true');
      expect(host.querySelector('[data-testid="inbox-density-toggle"]')?.getAttribute('aria-pressed')).toBe('true');
      expect(host.querySelector('[data-testid="inbox-my-day-toggle-btn"]')?.getAttribute('aria-pressed')).toBe('true');
      expect(host.querySelector('[data-testid="inbox-slim-rail"]')).not.toBeNull();

      // Hydrating updated preferences programmatically via UpdateLayoutPrefs must NOT emit OnLayoutChange
      second.UpdateLayoutPrefs({
        UnreadOnly: false,
        HasAttachmentsOnly: false,
        Density: 'comfortable',
        ShowMyDayRail: false,
        CalendarViewMode: 'agenda',
        HiddenCalendarSourceIDs: ['cal-work', 'stale-deleted-cal'],
      });
      expect(onReloadLayoutChange).not.toHaveBeenCalled();
      expect(host.querySelector('[data-testid="inbox-unread-toggle"]')?.getAttribute('aria-pressed')).toBe('false');
      expect(host.querySelector('[data-testid="inbox-attachments-toggle"]')?.getAttribute('aria-pressed')).toBe('false');
      expect(host.querySelector('[data-testid="inbox-density-toggle"]')?.getAttribute('aria-pressed')).toBe('false');
    } finally {
      second.Destroy();
      host.remove();
    }
  });

  it('honors explicit URL deep links without overwriting saved UnreadOnly/ActiveView preferences', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onLayoutChange = vi.fn();

    const ctrl = new MJInboxWorkspaceController({
      Data: createFixtureData({
        InitialView: 'inbox',
        InitialThreadID: 'thread-read-noatt',
      }),
      LayoutPrefs: NormalizeInboxLayoutPrefs({
        UnreadOnly: true,
        HasAttachmentsOnly: false,
        Density: 'compact',
        ActiveView: 'starred',
      }),
      Callbacks: { OnLayoutChange: onLayoutChange },
    });
    try {
      ctrl.Mount(host);
      // Explicit URL deep-link to a read thread reveals it cleanly without firing OnLayoutChange!
      expect(ctrl.GetStreamState().SelectedThreadID).toBe('thread-read-noatt');
      expect(ctrl.GetLayoutPrefs().UnreadOnly).toBe(true);
      expect(ctrl.GetLayoutPrefs().Density).toBe('compact');
      expect(onLayoutChange).not.toHaveBeenCalled();

      // ApplyNavigationState (URL popstate/deep-link) also must NOT fire OnLayoutChange!
      ctrl.ApplyNavigationState({ View: 'calendar' });
      expect(ctrl.GetStreamState().ActiveView).toBe('calendar');
      expect(ctrl.GetLayoutPrefs().ActiveView).toBe('starred');
      expect(onLayoutChange).not.toHaveBeenCalled();

      // Late UpdateLayoutPrefs after an explicit thread deep-link must NOT hijack the deep-linked read thread (H5)!
      ctrl.ApplyNavigationState({ View: 'inbox', SelectedThreadID: 'thread-read-noatt' });
      expect(ctrl.GetStreamState().SelectedThreadID).toBe('thread-read-noatt');
      ctrl.UpdateLayoutPrefs({ UnreadOnly: true, HasAttachmentsOnly: true, Density: 'comfortable' });
      expect(ctrl.GetStreamState().SelectedThreadID).toBe('thread-read-noatt');
      expect(ctrl.GetLayoutPrefs().UnreadOnly).toBe(true);
      expect(onLayoutChange).not.toHaveBeenCalled();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('clears restored custom views on explicit ApplyNavigationState (M4) and suspends custom view selection in Calendar mode (M6)', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const customView = {
      ID: 'view-custom-99',
      Name: 'VIP Only',
      IsStandard: false,
      IsCustom: true,
      SmartFilterEnabled: false,
    };
    const onLayoutChange = vi.fn();

    // M6: Calendar restoration with a valid custom view must keep SelectedThreadID null and suspend ActiveUserViewID
    const calCtrl = new MJInboxWorkspaceController({
      Data: createFixtureData({
        InitialView: 'calendar',
        InitialUserViewID: customView.ID,
        UserViews: [customView],
      }),
      Callbacks: { OnLayoutChange: onLayoutChange },
    });
    try {
      calCtrl.Mount(host);
      expect(calCtrl.GetStreamState().ActiveView).toBe('calendar');
      expect(calCtrl.GetStreamState().SelectedThreadID).toBeNull();
      expect(calCtrl.GetStreamState().ActiveUserViewID).toBeNull();
    } finally {
      calCtrl.Destroy();
    }

    // M4: Restored custom view clears ActiveUserViewID & ActiveUserViewIsCustom when navigating explicitly to Archive
    const inboxCtrl = new MJInboxWorkspaceController({
      Data: createFixtureData({
        InitialView: 'inbox',
        InitialUserViewID: customView.ID,
        UserViews: [customView],
      }),
      Callbacks: { OnLayoutChange: onLayoutChange },
    });
    try {
      inboxCtrl.Mount(host);
      expect(inboxCtrl.GetStreamState().ActiveUserViewID).toBe(customView.ID);
      expect(inboxCtrl.GetStreamState().ActiveUserViewIsCustom).toBe(true);

      inboxCtrl.ApplyNavigationState({ View: 'archive' });
      expect(inboxCtrl.GetStreamState().ActiveView).toBe('archive');
      expect(inboxCtrl.GetStreamState().ActiveUserViewID).toBeNull();
      expect(inboxCtrl.GetStreamState().ActiveUserViewIsCustom).toBe(false);
      expect(onLayoutChange).not.toHaveBeenCalled();
    } finally {
      inboxCtrl.Destroy();
      host.remove();
    }
  });
});
