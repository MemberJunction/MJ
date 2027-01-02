import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, RemoteOpResult } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
  INBOX_USER_SETTINGS_KEY,
  ParseInboxUserSettings,
  SerializeInboxUserSettings,
  type InboxUserSettings,
} from '@memberjunction/inbox-core';
import { InboxEngine } from './inbox-engine';
import { MJInboxConnectedWorkspaceComponent } from './mj-inbox-connected-workspace.component';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** The mock provider also has the view and remote-operation methods, which `IMetadataProvider` doesn't declare. */
type ReloadTestProvider = IMetadataProvider & {
  RunViews: ReturnType<typeof vi.fn>;
  RouteOperation: (key: string, input?: Record<string, unknown>) => Promise<RemoteOpResult<unknown>>;
};

function createReloadTestProvider(options?: {
  OnListThreads?: (input?: Record<string, unknown>) => void;
}): ReloadTestProvider {
  const channelsPayload = {
    ChannelTypesJSON: JSON.stringify([
      {
        ID: '11111111-1111-1111-1111-111111111111',
        Name: 'Outlook',
        DisplayName: 'Outlook Mail',
        DriverClass: 'OutlookGraph',
        Category: 'FirstParty',
        AuthMode: 'OAuthDelegated',
        Icon: 'fa-solid fa-envelope',
        IsActive: true,
        CapabilitiesJSON: JSON.stringify({
          Shape: 'Mail',
          SupportsRichHtml: true,
          SupportsThreads: true,
          SupportsAttachments: true,
          ReadStateMode: 'Bidirectional',
          CachePolicy: 'EncryptedBodyCache',
          ExternalAudienceAware: true,
        }),
      },
    ]),
    AccountsJSON: JSON.stringify([
      {
        ID: '22222222-2222-2222-2222-222222222222',
        ChannelTypeID: '11111111-1111-1111-1111-111111111111',
        DisplayLabel: 'Work Outlook',
        AddressOrHandle: 'user@acme.internal',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
    ]),
  };

  const threads = [
    {
      ID: '33333333-3333-3333-3333-333333333333',
      AccountID: '22222222-2222-2222-2222-222222222222',
      Subject: 'Quarterly Report',
      Snippet: 'See attached PDF.',
      LastMessageAt: '2026-12-25T10:00:00.000Z',
      Status: 'Open',
      IsRead: false,
      IsStarred: true,
      NeedsReply: true,
      IsExternalAudience: false,
      MessageCount: 1,
      AttachmentCount: 1,
    },
    {
      ID: '44444444-4444-4444-4444-444444444444',
      AccountID: '22222222-2222-2222-2222-222222222222',
      Subject: 'Read Note',
      Snippet: 'All caught up.',
      LastMessageAt: '2026-12-25T09:00:00.000Z',
      Status: 'Open',
      IsRead: true,
      IsStarred: false,
      NeedsReply: false,
      IsExternalAudience: false,
      MessageCount: 1,
      AttachmentCount: 0,
    },
  ];

  const summaries = [
    {
      ThreadID: '33333333-3333-3333-3333-333333333333',
      SenderName: 'Alex Rivera',
      SenderAddress: 'alex@acme.internal',
      Participants: [{ Name: 'Alex Rivera', Address: 'alex@acme.internal', Role: 'From', IsExternal: false }],
      HasSentMessage: false,
      MessagesPerHour: 1,
      MentionsCurrentUser: false,
      AttachmentCount: 1,
      Tags: [],
    },
    {
      ThreadID: '44444444-4444-4444-4444-444444444444',
      SenderName: 'Jordan Lee',
      SenderAddress: 'jordan@acme.internal',
      Participants: [{ Name: 'Jordan Lee', Address: 'jordan@acme.internal', Role: 'From', IsExternal: false }],
      HasSentMessage: false,
      MessagesPerHour: 1,
      MentionsCurrentUser: false,
      AttachmentCount: 0,
      Tags: [],
    },
  ];

  const calendarSources = [
    {
      SourceID: 'cal-work',
      AccountID: '22222222-2222-2222-2222-222222222222',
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
      SourceID: 'cal-team',
      AccountID: '22222222-2222-2222-2222-222222222222',
      CalendarID: 'cal-team',
      Provider: 'OutlookGraph',
      DisplayName: 'Team Calendar',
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

  return {
    Entities: [],
    EntityByName: () => undefined,
    CurrentUser: { ID: 'u-prefs-1', Name: 'Prefs User', Email: 'user@acme.internal' },
    RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
    RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
    RouteOperation: vi.fn(async (key: string, input?: Record<string, unknown>): Promise<RemoteOpResult<unknown>> => {
      if (key === 'Inbox.ListChannels') {
        return { Success: true, ResultCode: 'SUCCESS', Output: channelsPayload };
      }
      if (key === 'Inbox.ListThreads') {
        options?.OnListThreads?.(input);
        const filtered = input?.['HasAttachmentsOnly']
          ? threads.filter((t) => (t.AttachmentCount ?? 0) > 0)
          : threads;
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ThreadsJSON: JSON.stringify(filtered),
            ThreadSummariesJSON: JSON.stringify(summaries),
            TotalCount: filtered.length,
          },
        };
      }
      if (key === 'Inbox.GetThread') {
        const target = threads.find((t) => t.ID === input?.['ThreadID']) ?? threads[0];
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Found: true,
            ThreadJSON: JSON.stringify(target),
            MessagesJSON: '[]',
            LinksJSON: '[]',
            ReanchoredLinksJSON: '[]',
          },
        };
      }
      if (key === 'Inbox.GetGovernance') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: { EffectivePolicyJSON: null, LockedByTierJSON: '{}' },
        };
      }
      if (key === 'Inbox.ListCalendarSources') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: { SourcesJSON: JSON.stringify(calendarSources), AllowProviderWriteback: true },
        };
      }
      if (key === 'Inbox.ListCalendarEvents') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Success: true,
            EventsJSON: '[]',
            SourcesJSON: JSON.stringify(calendarSources),
            IncompleteSourcesJSON: '[]',
          },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    }),
  } as unknown as ReloadTestProvider;
}

describe('MJInboxConnectedWorkspaceComponent per-user preferences reload persistence', () => {
  it('persists Unread, Attachments, Compact, Rail, ListCollapsed, MyDay, CalendarViewMode, HiddenCalendarSourceIDs, and Scheduling via UserInfoEngine, flushes on destroy/pagehide, survives reload, and never touches localStorage/sessionStorage', async () => {
    const localSetSpy = vi.spyOn(Storage.prototype, 'setItem');
    const listThreadsInputs: Array<Record<string, unknown> | undefined> = [];
    const provider = createReloadTestProvider({
      OnListThreads: (input) => listThreadsInputs.push(input),
    });
    const engine = UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
    const dbStore = new Map<string, string>();
    const pendingStore = new Map<string, string>();

    const getSpy = vi.spyOn(engine, 'GetSetting').mockImplementation((key) => {
      return pendingStore.get(key) ?? dbStore.get(key);
    });
    const debouncedSpy = vi.spyOn(engine, 'SetSettingDebounced').mockImplementation((key, value) => {
      pendingStore.set(key, value);
    });
    const flushSpy = vi.spyOn(engine, 'FlushPendingSettings').mockImplementation(async () => {
      for (const [k, v] of pendingStore.entries()) {
        dbStore.set(k, v);
      }
      pendingStore.clear();
    });
    vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);

    try {
      // Session 1: user clicks UI toggles and reloads immediately (before debounce timer fires!)
      const first = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      first.componentInstance.Provider = provider;
      first.componentInstance.ExplicitQueryParams = {
        View: false,
        Channel: false,
        Thread: false,
        Scheduling: false,
      };
      try {
        first.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();
        first.detectChanges();

        // Zero writes on initial clean load!
        expect(debouncedSpy).not.toHaveBeenCalled();

        const el = first.nativeElement as HTMLElement;
        el.querySelector<HTMLButtonElement>('[data-testid="inbox-unread-toggle"]')!.click();
        el.querySelector<HTMLButtonElement>('[data-testid="inbox-attachments-toggle"]')!.click();
        el.querySelector<HTMLButtonElement>('[data-testid="inbox-density-toggle"]')!.click();
        el.querySelector<HTMLButtonElement>('[data-testid="inbox-my-day-toggle-btn"]')!.click();
        el.querySelector<HTMLButtonElement>('[data-testid="inbox-slim-nav-btn"]')!.click();
        el.querySelector<HTMLButtonElement>('[data-testid="inbox-collapse-list-btn"]')!.click();

        // Verify pagehide flushes immediately!
        window.dispatchEvent(new Event('pagehide'));
        expect(flushSpy).toHaveBeenCalledTimes(1);
        expect(dbStore.has(INBOX_USER_SETTINGS_KEY)).toBe(true);

        // Toggle Calendar view mode & hide cal-team, then destroy immediately (Cmd+R!)
        el.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-calendar-btn"]')!.click();
        await flushMicrotasks();
        first.detectChanges();
        el.querySelector<HTMLButtonElement>('[data-testid="cal-view-month-btn"]')!.click();

        // Switch back to Inbox so reload tests Inbox filter restoration directly
        el.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-inbox-btn"]')!.click();
        // Expand list so reload shows the thread list header toggles
        el.querySelector<HTMLButtonElement>('[data-testid="inbox-expand-list-btn"]')!.click();

        // Before destroy, pendingStore has the latest debounced settings, NOT yet flushed to dbStore
        expect(pendingStore.has(INBOX_USER_SETTINGS_KEY)).toBe(true);
      } finally {
        first.destroy();
      }

      // ngOnDestroy MUST have flushed pending debounced writes into dbStore!
      expect(flushSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(pendingStore.size).toBe(0);

      const savedRaw = dbStore.get(INBOX_USER_SETTINGS_KEY);
      expect(savedRaw).toBeTruthy();
      const saved = ParseInboxUserSettings(savedRaw);
      expect(saved.Stream.UnreadOnly).toBe(true);
      expect(saved.Stream.HasAttachmentsOnly).toBe(true);
      expect(saved.Layout.Density).toBe('compact');
      expect(saved.Layout.RailMode).toBe('slim');
      expect(saved.Layout.ShowMyDayRail).toBe(true);
      expect(saved.Calendar.ViewMode).toBe('month');

      // Session 2: brand new component instance (full browser reload!)
      debouncedSpy.mockClear();
      listThreadsInputs.length = 0;

      const second = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      second.componentInstance.Provider = provider;
      second.componentInstance.ExplicitQueryParams = {
        View: false,
        Channel: false,
        Thread: false,
        Scheduling: false,
      };
      try {
        second.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();
        second.detectChanges();

        // Zero writes during reload hydration!
        expect(debouncedSpy).not.toHaveBeenCalled();

        // Very first Inbox.ListThreads fetch on reload MUST already honor HasAttachmentsOnly: true!
        expect(listThreadsInputs.length).toBeGreaterThanOrEqual(1);
        expect(listThreadsInputs[0]?.['HasAttachmentsOnly']).toBe(true);

        const el2 = second.nativeElement as HTMLElement;
        expect(el2.querySelector('[data-testid="inbox-unread-toggle"]')?.getAttribute('aria-pressed')).toBe('true');
        expect(el2.querySelector('[data-testid="inbox-attachments-toggle"]')?.getAttribute('aria-pressed')).toBe('true');
        expect(el2.querySelector('[data-testid="inbox-density-toggle"]')?.getAttribute('aria-pressed')).toBe('true');
        expect(el2.querySelector('[data-testid="inbox-my-day-toggle-btn"]')?.getAttribute('aria-pressed')).toBe('true');
        expect(el2.querySelector('[data-testid="inbox-slim-rail"]')).not.toBeNull();
        expect(second.componentInstance.LayoutPrefs.CalendarViewMode).toBe('month');

        // Zero localStorage / sessionStorage calls anywhere!
        expect(localSetSpy).not.toHaveBeenCalled();
      } finally {
        second.destroy();
      }
    } finally {
      getSpy.mockRestore();
      debouncedSpy.mockRestore();
      flushSpy.mockRestore();
      localSetSpy.mockRestore();
    }
  });

  it('gives explicit URL deep-link params precedence over saved ActiveView/Scheduling while still restoring filter & layout prefs and cleaning up stale saved IDs', async () => {
    const provider = createReloadTestProvider();
    const engine = UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
    const saved: InboxUserSettings = ParseInboxUserSettings(null);
    saved.Layout.Density = 'compact';
    saved.Layout.RailMode = 'slim';
    saved.Stream.UnreadOnly = true;
    saved.Stream.HasAttachmentsOnly = true;
    saved.Stream.ActiveView = 'starred';
    saved.Stream.ChannelTypeID = 'deleted-stale-channel-id';
    saved.Stream.ActiveUserViewID = 'deleted-stale-view-id';
    saved.Calendar.ViewMode = 'agenda';
    saved.Calendar.HiddenCalendarSourceIDs = ['cal-team', 'deleted-stale-cal'];
    saved.Calendar.SchedulingOpen = true;
    saved.Calendar.SchedulingSubView = 'booking';

    const getSpy = vi.spyOn(engine, 'GetSetting').mockImplementation((key) =>
      key === INBOX_USER_SETTINGS_KEY ? SerializeInboxUserSettings(saved) : undefined,
    );
    const debouncedSpy = vi.spyOn(engine, 'SetSettingDebounced').mockImplementation(() => {});
    vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);

    try {
      // Case A: Explicit URL ?view=calendar wins over saved ActiveView='starred' & SchedulingOpen=true
      const deepLinkFixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      deepLinkFixture.componentInstance.Provider = provider;
      deepLinkFixture.componentInstance.InitialView = 'calendar';
      deepLinkFixture.componentInstance.ExplicitQueryParams = {
        View: true,
        Channel: false,
        Thread: false,
        Scheduling: false,
      };
      try {
        deepLinkFixture.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();
        deepLinkFixture.detectChanges();

        expect(deepLinkFixture.componentInstance.SchedulingOpen).toBe(false);
        expect(deepLinkFixture.componentInstance.LayoutPrefs.Density).toBe('compact');
        expect(deepLinkFixture.componentInstance.LayoutPrefs.UnreadOnly).toBe(true);
        expect(deepLinkFixture.componentInstance.LayoutPrefs.CalendarViewMode).toBe('agenda');
        expect(deepLinkFixture.componentInstance.LayoutPrefs.HiddenCalendarSourceIDs).toEqual([
          'cal-team',
          'deleted-stale-cal',
        ]);
        const el = deepLinkFixture.nativeElement as HTMLElement;
        expect(el.querySelector('[data-testid="inbox-mode-calendar-btn"]')?.getAttribute('aria-current')).toBe('page');
        expect(debouncedSpy).not.toHaveBeenCalled();
      } finally {
        deepLinkFixture.destroy();
      }

      // Case B: Plain reload (no explicit URL params) restores SchedulingOpen/SchedulingSubView and cleans up stale channel/view IDs gracefully
      const plainFixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      plainFixture.componentInstance.Provider = provider;
      plainFixture.componentInstance.ExplicitQueryParams = {
        View: false,
        Channel: false,
        Thread: false,
        Scheduling: false,
      };
      try {
        plainFixture.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();
        plainFixture.detectChanges();

        expect(plainFixture.componentInstance.SchedulingOpen).toBe(true);
        expect(plainFixture.componentInstance.SchedulingSubView).toBe('booking');
        expect(plainFixture.componentInstance.InitialChannelID).toBeNull();
        expect(debouncedSpy).not.toHaveBeenCalled();
      } finally {
        plainFixture.destroy();
      }
    } finally {
      getSpy.mockRestore();
      debouncedSpy.mockRestore();
    }
  });

  it('awaits cold UserInfoEngine.Config() before Refresh() so saved preferences never get overwritten by defaults', async () => {
    const provider = createReloadTestProvider();
    const engine = UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
    const saved: InboxUserSettings = ParseInboxUserSettings(null);
    saved.Layout.Density = 'compact';
    saved.Stream.UnreadOnly = true;
    saved.Stream.HasAttachmentsOnly = true;

    let loaded = false;
    const loadedSpy = vi.spyOn(engine, 'Loaded', 'get').mockImplementation(() => loaded);
    const configSpy = vi.spyOn(engine, 'Config').mockImplementation(async () => {
      await Promise.resolve();
      loaded = true;
    });
    const getSpy = vi.spyOn(engine, 'GetSetting').mockImplementation((key) =>
      loaded && key === INBOX_USER_SETTINGS_KEY ? SerializeInboxUserSettings(saved) : undefined,
    );
    const debouncedSpy = vi.spyOn(engine, 'SetSettingDebounced').mockImplementation(() => {});

    try {
      const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      fixture.componentInstance.Provider = provider;
      fixture.componentInstance.ExplicitQueryParams = {
        View: false,
        Channel: false,
        Thread: false,
        Scheduling: false,
      };
      try {
        fixture.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();
        fixture.detectChanges();

        expect(configSpy).toHaveBeenCalledTimes(1);
        expect(fixture.componentInstance.LayoutPrefs.Density).toBe('compact');
        expect(fixture.componentInstance.LayoutPrefs.UnreadOnly).toBe(true);
        expect(fixture.componentInstance.LayoutPrefs.HasAttachmentsOnly).toBe(true);
        expect(debouncedSpy).not.toHaveBeenCalled();
      } finally {
        fixture.destroy();
      }
    } finally {
      loadedSpy.mockRestore();
      configSpy.mockRestore();
      getSpy.mockRestore();
      debouncedSpy.mockRestore();
    }
  });

  it('prevents cross-user preference leakage when UserInfoEngine is cached for a different user (H1)', async () => {
    const provider = createReloadTestProvider();
    const engine = UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
    const userASettings = ParseInboxUserSettings(null);
    userASettings.Triage.SteeringInstructions = 'User A private steering';
    userASettings.Layout.Density = 'compact';

    const userBSettings = ParseInboxUserSettings(null);
    userBSettings.Triage.SteeringInstructions = 'User B steering';
    userBSettings.Layout.Density = 'comfortable';

    let loadedFor: string | null = 'user-a-other';
    const loadedSpy = vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
    const loadedForSpy = vi.spyOn(engine, 'LoadedForUserId', 'get').mockImplementation(() => loadedFor);
    const configSpy = vi.spyOn(engine, 'Config').mockImplementation(async () => {
      loadedFor = provider.CurrentUser.ID;
    });
    const getSpy = vi.spyOn(engine, 'GetSetting').mockImplementation((key) => {
      if (key !== INBOX_USER_SETTINGS_KEY) return undefined;
      return loadedFor === 'user-a-other'
        ? SerializeInboxUserSettings(userASettings)
        : SerializeInboxUserSettings(userBSettings);
    });

    try {
      const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      fixture.componentInstance.Provider = provider;
      fixture.componentInstance.ExplicitQueryParams = { View: false, Channel: false, Thread: false, Scheduling: false };
      try {
        fixture.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();
        fixture.detectChanges();

        expect(configSpy).toHaveBeenCalledWith(true, provider.CurrentUser, provider);
        expect(fixture.componentInstance.WorkspaceData.TriageSteering).toBe('User B steering');
        expect(fixture.componentInstance.LayoutPrefs.Density).toBe('comfortable');
      } finally {
        fixture.destroy();
      }
    } finally {
      loadedSpy.mockRestore();
      loadedForSpy.mockRestore();
      configSpy.mockRestore();
      getSpy.mockRestore();
    }
  });

  it('buffers user clicks during cold Config() and merges them onto hydrated settings without losing saved flags (H2)', async () => {
    const provider = createReloadTestProvider();
    const engine = UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
    const existing = ParseInboxUserSettings(null);
    existing.Sending.ConfirmExternalSend = true;
    existing.Layout.Density = 'compact';

    let resolveConfig!: () => void;
    let loaded = false;
    const persisted = new Map<string, string>([
      [INBOX_USER_SETTINGS_KEY, SerializeInboxUserSettings(existing)],
    ]);

    const loadedSpy = vi.spyOn(engine, 'Loaded', 'get').mockImplementation(() => loaded);
    const configSpy = vi.spyOn(engine, 'Config').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveConfig = () => {
            loaded = true;
            resolve();
          };
        }),
    );
    const getSpy = vi.spyOn(engine, 'GetSetting').mockImplementation((key) =>
      loaded ? persisted.get(key) : undefined,
    );
    const debouncedSpy = vi.spyOn(engine, 'SetSettingDebounced').mockImplementation((key, value) => {
      persisted.set(key, value);
    });

    try {
      const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      fixture.componentInstance.Provider = provider;
      fixture.componentInstance.ExplicitQueryParams = { View: false, Channel: false, Thread: false, Scheduling: false };
      try {
        fixture.detectChanges();
        // Click Scheduling WHILE Config() is still in flight!
        fixture.componentInstance.SetSchedulingOpen(true);
        // Must NOT have written default ConfirmExternalSend: false before Config() completes
        expect(debouncedSpy).not.toHaveBeenCalled();

        resolveConfig();
        await flushMicrotasks();
        await flushMicrotasks();
        fixture.detectChanges();

        expect(debouncedSpy).toHaveBeenCalled();
        const saved = ParseInboxUserSettings(persisted.get(INBOX_USER_SETTINGS_KEY));
        expect(saved.Sending.ConfirmExternalSend).toBe(true);
        expect(saved.Layout.Density).toBe('compact');
        expect(saved.Calendar.SchedulingOpen).toBe(true);
      } finally {
        fixture.destroy();
      }
    } finally {
      loadedSpy.mockRestore();
      configSpy.mockRestore();
      getSpy.mockRestore();
      debouncedSpy.mockRestore();
    }
  });

  it('keeps Calendar active when clicked during pending cold Config() even if persisted SchedulingOpen=true, and preserves saved starred view when clicking Scheduling cold (Astra H3)', async () => {
    const provider = createReloadTestProvider();
    const engine = UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
    const existing = ParseInboxUserSettings(null);
    existing.Calendar.SchedulingOpen = true;
    existing.Stream.ActiveView = 'starred';

    let resolveConfig!: () => void;
    let loaded = false;
    const persisted = new Map<string, string>([
      [INBOX_USER_SETTINGS_KEY, SerializeInboxUserSettings(existing)],
    ]);

    const loadedSpy = vi.spyOn(engine, 'Loaded', 'get').mockImplementation(() => loaded);
    const configSpy = vi.spyOn(engine, 'Config').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveConfig = () => {
            loaded = true;
            resolve();
          };
        }),
    );
    const getSpy = vi.spyOn(engine, 'GetSetting').mockImplementation((key) =>
      loaded ? persisted.get(key) : undefined,
    );
    const debouncedSpy = vi.spyOn(engine, 'SetSettingDebounced').mockImplementation((key, value) => {
      persisted.set(key, value);
    });

    try {
      // Case A: Click Calendar while Config() is pending (saved SchedulingOpen=true must NOT reopen Scheduling!)
      const fixtureA = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      fixtureA.componentInstance.Provider = provider;
      fixtureA.componentInstance.ExplicitQueryParams = { View: false, Channel: false, Thread: false, Scheduling: false };
      try {
        fixtureA.detectChanges();
        (fixtureA.nativeElement as HTMLElement)
          .querySelector<HTMLButtonElement>('[data-testid="inbox-mode-calendar-btn"]')!
          .click();
        fixtureA.detectChanges();

        resolveConfig();
        await flushMicrotasks();
        await flushMicrotasks();
        fixtureA.detectChanges();

        expect(fixtureA.componentInstance.SchedulingOpen).toBe(false);
        expect(fixtureA.componentInstance.LayoutPrefs.ActiveView).toBe('calendar');
      } finally {
        fixtureA.destroy();
      }

      // Case B: Click Scheduling while Config() is pending (saved ActiveView='starred' must survive exit!)
      loaded = false;
      existing.Calendar.SchedulingOpen = false;
      existing.Stream.ActiveView = 'starred';
      persisted.set(INBOX_USER_SETTINGS_KEY, SerializeInboxUserSettings(existing));

      const fixtureB = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      fixtureB.componentInstance.Provider = provider;
      fixtureB.componentInstance.ExplicitQueryParams = { View: false, Channel: false, Thread: false, Scheduling: false };
      try {
        fixtureB.detectChanges();
        (fixtureB.nativeElement as HTMLElement)
          .querySelector<HTMLButtonElement>('[data-testid="inbox-mode-scheduling-btn"]')!
          .click();
        // Simulate Explorer URL echo setting ExplicitQueryParams.View & Scheduling during cold boot (Astra H3)
        fixtureB.componentInstance.ExplicitQueryParams = {
          View: true,
          Channel: false,
          Thread: false,
          Scheduling: true,
        };
        fixtureB.detectChanges();

        resolveConfig();
        await flushMicrotasks();
        await flushMicrotasks();
        fixtureB.detectChanges();

        expect(fixtureB.componentInstance.SchedulingOpen).toBe(true);
        (fixtureB.nativeElement as HTMLElement)
          .querySelector<HTMLButtonElement>('[data-testid="inbox-mode-inbox-btn"]')!
          .click();
        fixtureB.detectChanges();

        expect(fixtureB.componentInstance.SchedulingOpen).toBe(false);
        expect(fixtureB.componentInstance.LayoutPrefs.ActiveView).toBe('starred');
      } finally {
        fixtureB.destroy();
      }

      // Case C (Astra R3-H1 & R3-H2): Explicit ?view=snoozed deep link + cold Scheduling click preserves
      // snoozed & hydrated channel on exit, and SchedulingModeChanged emits TargetChannelID so Explorer
      // URL echo never wipes the hydrated channel!
      loaded = false;
      existing.Calendar.SchedulingOpen = false;
      existing.Stream.ActiveView = 'starred';
      existing.Stream.ChannelTypeID = '11111111-1111-1111-1111-111111111111';
      persisted.set(INBOX_USER_SETTINGS_KEY, SerializeInboxUserSettings(existing));

      const fixtureC = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      fixtureC.componentInstance.Provider = provider;
      fixtureC.componentInstance.InitialView = 'snoozed';
      fixtureC.componentInstance.ExplicitQueryParams = { View: true, Channel: false, Thread: false, Scheduling: false };
      try {
        fixtureC.detectChanges();
        fixtureC.componentInstance.SetSchedulingOpen(true);
        resolveConfig();
        await flushMicrotasks();
        await flushMicrotasks();
        fixtureC.detectChanges();

        expect(fixtureC.componentInstance.InitialChannelID).toBe('11111111-1111-1111-1111-111111111111');
        let emittedChannel: string | null | undefined;
        const sub = fixtureC.componentInstance.SchedulingModeChanged.subscribe((ev) => {
          if (!ev.Open) {
            emittedChannel = ev.TargetChannelID;
            fixtureC.componentInstance.ApplyNavigationState({
              View: ev.TargetView,
              ChannelTypeID: ev.TargetChannelID ?? null,
            });
          }
        });
        try {
          (fixtureC.nativeElement as HTMLElement)
            .querySelector<HTMLButtonElement>('[data-testid="inbox-mode-inbox-btn"]')!
            .click();
          fixtureC.detectChanges();
        } finally {
          sub.unsubscribe();
        }
        expect(fixtureC.componentInstance.InitialView).toBe('snoozed');
        expect(emittedChannel).toBe('11111111-1111-1111-1111-111111111111');
        expect(fixtureC.componentInstance.InitialChannelID).toBe('11111111-1111-1111-1111-111111111111');
      } finally {
        fixtureC.destroy();
      }

      // Case D (Astra R5-M4): With saved Calendar preference, clicking Scheduling -> Inbox before Config() resolves
      // must buffer ActiveView='inbox' so LayoutPrefs & persisted settings stay 'inbox' after hydration
      loaded = false;
      existing.Calendar.SchedulingOpen = false;
      existing.Stream.ActiveView = 'calendar';
      existing.Stream.ChannelTypeID = null;
      persisted.set(INBOX_USER_SETTINGS_KEY, SerializeInboxUserSettings(existing));

      const fixtureD = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      fixtureD.componentInstance.Provider = provider;
      fixtureD.componentInstance.ExplicitQueryParams = { View: false, Channel: false, Thread: false, Scheduling: false };
      try {
        fixtureD.detectChanges();
        (fixtureD.nativeElement as HTMLElement)
          .querySelector<HTMLButtonElement>('[data-testid="inbox-mode-scheduling-btn"]')!
          .click();
        fixtureD.detectChanges();
        (fixtureD.nativeElement as HTMLElement)
          .querySelector<HTMLButtonElement>('[data-testid="inbox-mode-inbox-btn"]')!
          .click();
        fixtureD.detectChanges();

        resolveConfig();
        await flushMicrotasks();
        await flushMicrotasks();
        fixtureD.detectChanges();

        expect(fixtureD.componentInstance.SchedulingOpen).toBe(false);
        expect(fixtureD.componentInstance.LayoutPrefs.ActiveView).toBe('inbox');
      } finally {
        fixtureD.destroy();
      }
    } finally {
      loadedSpy.mockRestore();
      configSpy.mockRestore();
      getSpy.mockRestore();
      debouncedSpy.mockRestore();
    }
  });

  it('serializes steering saves with pending debounced layout writes (H3), reports SetSetting failure accurately (M1), and preserves independent changes across workspaces (H4)', async () => {
    const provider = createReloadTestProvider();
    const engine = UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
    const initial = ParseInboxUserSettings(null);
    initial.Triage.SteeringInstructions = 'Old steering';
    const dbStore = new Map<string, string>([
      [INBOX_USER_SETTINGS_KEY, SerializeInboxUserSettings(initial)],
    ]);
    const pendingStore = new Map<string, string>();
    let failNextSetSetting = false;

    const loadedSpy = vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
    const hasPendingSpy = vi.spyOn(engine, 'HasPendingSettings', 'get').mockImplementation(() => pendingStore.size > 0);
    const getSpy = vi.spyOn(engine, 'GetSetting').mockImplementation((key) => pendingStore.get(key) ?? dbStore.get(key));
    const debouncedSpy = vi.spyOn(engine, 'SetSettingDebounced').mockImplementation((key, value) => {
      pendingStore.set(key, value);
    });
    const setSpy = vi.spyOn(engine, 'SetSetting').mockImplementation(async (key, value) => {
      if (failNextSetSetting) {
        failNextSetSetting = false;
        return false;
      }
      dbStore.set(key, value);
      return true;
    });
    const flushSpy = vi.spyOn(engine, 'FlushPendingSettings').mockImplementation(async () => {
      for (const [k, v] of pendingStore.entries()) {
        dbStore.set(k, v);
      }
      pendingStore.clear();
    });

    try {
      const wsA = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      const wsB = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      wsA.componentInstance.Provider = provider;
      wsB.componentInstance.Provider = provider;
      try {
        wsA.detectChanges();
        wsB.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();

        // H3: Toggle Unread (debounced), then save new steering, then flush -> new steering MUST win!
        wsA.componentInstance.WorkspaceCallbacks.OnLayoutChange?.({
          ...wsA.componentInstance.LayoutPrefs,
          UnreadOnly: true,
        });
        expect(pendingStore.size).toBe(1);

        // M1: Failed SetSetting must return false
        failNextSetSetting = true;
        const failed = await wsA.componentInstance.WorkspaceCallbacks.OnSaveTriageSteering?.('New steering');
        expect(failed).toBe(false);

        // Retry succeeds, drains older debounced write first, and writes UnreadOnly + New steering
        const ok = await wsA.componentInstance.WorkspaceCallbacks.OnSaveTriageSteering?.('New steering');
        expect(ok).toBe(true);
        await engine.FlushPendingSettings();
        const afterSteering = ParseInboxUserSettings(dbStore.get(INBOX_USER_SETTINGS_KEY));
        expect(afterSteering.Stream.UnreadOnly).toBe(true);
        expect(afterSteering.Triage.SteeringInstructions).toBe('New steering');

        // H4: Second mounted workspace toggles Scheduling -> must preserve UnreadOnly AND New steering!
        wsB.componentInstance.SetSchedulingOpen(true);
        await engine.FlushPendingSettings();
        const afterWsB = ParseInboxUserSettings(dbStore.get(INBOX_USER_SETTINGS_KEY));
        expect(afterWsB.Stream.UnreadOnly).toBe(true);
        expect(afterWsB.Triage.SteeringInstructions).toBe('New steering');
        expect(afterWsB.Calendar.SchedulingOpen).toBe(true);
      } finally {
        wsA.destroy();
        wsB.destroy();
      }
    } finally {
      loadedSpy.mockRestore();
      hasPendingSpy.mockRestore();
      getSpy.mockRestore();
      debouncedSpy.mockRestore();
      setSpy.mockRestore();
      flushSpy.mockRestore();
    }
  });

  it('honors channel-only deep links over saved Calendar/Scheduling (M2), clears orphaned channels without active accounts while keeping fallback view counts (M3, L1), and preserves Calendar across Scheduling round-trip (M5)', async () => {
    const provider = createReloadTestProvider();
    const engine = UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
    const saved = ParseInboxUserSettings(null);
    saved.Stream.ActiveView = 'calendar';
    saved.Calendar.SchedulingOpen = true;

    const loadedSpy = vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
    const getSpy = vi.spyOn(engine, 'GetSetting').mockImplementation((key) =>
      key === INBOX_USER_SETTINGS_KEY ? SerializeInboxUserSettings(saved) : undefined,
    );
    const debouncedSpy = vi.spyOn(engine, 'SetSettingDebounced').mockImplementation(() => {});

    try {
      // M2: Explicit ?channel=... must NOT restore saved Calendar or Scheduling!
      const channelDeepLink = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      channelDeepLink.componentInstance.Provider = provider;
      channelDeepLink.componentInstance.InitialChannelID = '11111111-1111-1111-1111-111111111111';
      channelDeepLink.componentInstance.ExplicitQueryParams = {
        View: false,
        Channel: true,
        Thread: false,
        Scheduling: false,
      };
      try {
        channelDeepLink.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();
        channelDeepLink.detectChanges();

        expect(channelDeepLink.componentInstance.SchedulingOpen).toBe(false);
        expect(channelDeepLink.componentInstance.InitialView).toBe('inbox');
        expect(channelDeepLink.componentInstance.InitialChannelID).toBe('11111111-1111-1111-1111-111111111111');

        // M5: Switch to Calendar -> open Scheduling -> return to Messages -> MUST return to Calendar!
        const el = channelDeepLink.nativeElement as HTMLElement;
        el.querySelector<HTMLButtonElement>('[data-testid="inbox-mode-calendar-btn"]')!.click();
        channelDeepLink.detectChanges();
        channelDeepLink.componentInstance.SetSchedulingOpen(true);
        channelDeepLink.detectChanges();
        channelDeepLink.componentInstance.SetSchedulingOpen(false);
        channelDeepLink.detectChanges();
        await flushMicrotasks();
        expect(
          (channelDeepLink.nativeElement as HTMLElement)
            .querySelector('[data-testid="inbox-mode-calendar-btn"]')
            ?.getAttribute('aria-current'),
        ).toBe('page');
      } finally {
        channelDeepLink.destroy();
      }
    } finally {
      loadedSpy.mockRestore();
      getSpy.mockRestore();
      debouncedSpy.mockRestore();
    }
  });

  it('prevents cross-user contamination on save when UserInfoEngine switches users after mount and preserves legacy MirrorSnoozeToFolder fallback', async () => {
    const provider = createReloadTestProvider() as IMetadataProvider & {
      ProviderType?: string;
      RunViews: ReturnType<typeof vi.fn>;
    };
    provider.ProviderType = 'Network';
    const engine = UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
    const saved = ParseInboxUserSettings(null);
    const savedWithoutMirror = JSON.parse(SerializeInboxUserSettings(saved)) as {
      Sync: Record<string, unknown>;
      Triage: { SteeringInstructions: string };
    };
    delete savedWithoutMirror.Sync['MirrorSnoozeToFolder'];

    const baseLoadSpy = vi
      .spyOn(Object.getPrototypeOf(UserInfoEngine.prototype) as { Load: () => Promise<void> }, 'Load')
      .mockResolvedValue(undefined);
    const saveSpiesByUser = new Map<string, ReturnType<typeof vi.fn>>();
    provider.RunViews = vi.fn(async (params: Array<{ EntityName: string }>, user?: { ID: string }) => {
      const uid = user?.ID ?? provider.CurrentUser.ID;
      const saveSpy = vi.fn(async () => true);
      saveSpiesByUser.set(uid, saveSpy);
      return params.map((q) => ({
        Success: true,
        Results:
          q.EntityName === 'MJ: User Settings'
            ? [
                {
                  ID: `setting-row-${uid}`,
                  UserID: uid,
                  Setting: INBOX_USER_SETTINGS_KEY,
                  Value: JSON.stringify(savedWithoutMirror),
                  IsSaved: true,
                  Save: saveSpy,
                },
                {
                  ID: `mirror-row-${uid}`,
                  UserID: uid,
                  Setting: 'Inbox.MirrorSnoozeToFolder',
                  Value: 'true',
                  IsSaved: true,
                  Save: vi.fn(async () => true),
                },
              ]
            : [],
      }));
    });
    const loadedSpy = vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
    const providerSpy = vi.spyOn(engine, 'ProviderToUse', 'get').mockReturnValue(provider);
    const debouncedSpy = vi.spyOn(engine, 'SetSettingDebounced').mockImplementation(() => {});

    try {
      await engine.Config(true, provider.CurrentUser, provider);
      const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      fixture.componentInstance.Provider = provider;
      fixture.componentInstance.ExplicitQueryParams = {
        View: false,
        Channel: false,
        Thread: false,
        Scheduling: false,
      };
      try {
        fixture.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();
        fixture.detectChanges();

        expect(fixture.componentInstance.LayoutPrefs.MirrorSnoozeToFolder).toBe(true);

        // Preserve legacy MirrorSnoozeToFolder fallback when writing an unrelated preference.
        fixture.componentInstance.SetSchedulingOpen(true);
        const sameUserPayload = debouncedSpy.mock.calls.at(-1)?.[1];
        expect(sameUserPayload).toBeDefined();
        expect(ParseInboxUserSettings(sameUserPayload).Sync.MirrorSnoozeToFolder).toBe(true);

        // H1 ordering A: queue a real debounced write for user A, switch engine to user B, then flush.
        debouncedSpy.mockRestore();
        fixture.componentInstance.SetSchedulingOpen(false);
        savedWithoutMirror.Triage.SteeringInstructions = 'other user private steering';
        await engine.Config(true, { ID: 'u-other-99' } as IMetadataProvider['CurrentUser'], provider);
        expect(engine.LoadedForUserId).toBe('u-other-99');

        const otherEntity = engine.GetSettingEntity(INBOX_USER_SETTINGS_KEY)!;
        const otherBefore = otherEntity.Value;
        const otherSaveSpy = saveSpiesByUser.get('u-other-99')!;

        await engine.FlushPendingSettings();
        expect(otherEntity.Value).toBe(otherBefore);
        expect(otherSaveSpy).not.toHaveBeenCalled();

        // H1 ordering B: toggle on user A's workspace AFTER engine switched to user B, then flush.
        fixture.componentInstance.SetSchedulingOpen(true);
        await engine.FlushPendingSettings();
        expect(otherEntity.Value).toBe(otherBefore);
        expect(otherSaveSpy).not.toHaveBeenCalled();
      } finally {
        fixture.destroy();
      }
    } finally {
      baseLoadSpy.mockRestore();
      loadedSpy.mockRestore();
      providerSpy.mockRestore();
      debouncedSpy.mockRestore();
    }
  });

  it('prevents late steering responses from contaminating the next user overlay after user switch (Round 3 H2) and preserves full Refresh when navigating during cold hydration (Round 3 H4)', async () => {
    // H2: Late steering save completing after user switches A -> B must never leak A's steering to B.
    const provider = createReloadTestProvider() as IMetadataProvider & {
      ProviderType?: string;
      RunViews: ReturnType<typeof vi.fn>;
    };
    provider.ProviderType = 'Network';
    const engine = UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
    const saved = ParseInboxUserSettings(null);

    const baseLoadSpy = vi
      .spyOn(Object.getPrototypeOf(UserInfoEngine.prototype) as { Load: () => Promise<void> }, 'Load')
      .mockResolvedValue(undefined);
    const loadedSpy = vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
    provider.RunViews = vi.fn(async (params: Array<{ EntityName: string }>, user?: { ID: string }) =>
      params.map((q) => ({
        Success: true,
        Results:
          q.EntityName === 'MJ: User Settings'
            ? [
                {
                  UserID: user?.ID ?? provider.CurrentUser.ID,
                  Setting: INBOX_USER_SETTINGS_KEY,
                  Value: SerializeInboxUserSettings(saved),
                },
              ]
            : [],
      })),
    );

    let releaseSet!: () => void;
    const setGate = new Promise<void>((resolve) => {
      releaseSet = resolve;
    });
    const setSpy = vi.spyOn(engine, 'SetSetting').mockImplementation(async () => {
      await setGate;
      return true;
    });

    try {
      await engine.Config(true, provider.CurrentUser, provider);
      const wsA = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      wsA.componentInstance.Provider = provider;
      wsA.detectChanges();
      await flushMicrotasks();
      await flushMicrotasks();
      wsA.detectChanges();

      const savingA = wsA.componentInstance.WorkspaceCallbacks.OnSaveTriageSteering!('A private steering');
      wsA.destroy();

      Object.assign(provider, { CurrentUser: { ...provider.CurrentUser, ID: 'u-other-99' } });
      saved.Triage.SteeringInstructions = 'B steering';
      await engine.Config(true, provider.CurrentUser, provider);
      releaseSet();
      await savingA;

      const wsB = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      wsB.componentInstance.Provider = provider;
      try {
        wsB.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();
        wsB.detectChanges();
        expect(wsB.componentInstance.WorkspaceData.TriageSteering).toBe('B steering');
      } finally {
        wsB.destroy();
      }
    } finally {
      baseLoadSpy.mockRestore();
      loadedSpy.mockRestore();
      setSpy.mockRestore();
    }

    // H4: Clicking Starred while cold UserInfoEngine.Config() is pending must still execute full Refresh().
    const coldProvider = createReloadTestProvider();
    const coldEngine = UserInfoEngine.GetProviderInstance(coldProvider, UserInfoEngine) as UserInfoEngine;
    let isColdLoaded = false;
    let releaseColdConfig!: () => void;
    const coldLoadedSpy = vi.spyOn(coldEngine, 'Loaded', 'get').mockImplementation(() => isColdLoaded);
    const coldConfigSpy = vi.spyOn(coldEngine, 'Config').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseColdConfig = () => {
            isColdLoaded = true;
            resolve();
          };
        }),
    );
    const coldGetSpy = vi.spyOn(coldEngine, 'GetSetting').mockReturnValue(undefined);
    const coldDebouncedSpy = vi.spyOn(coldEngine, 'SetSettingDebounced').mockImplementation(() => {});

    try {
      const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      fixture.componentInstance.Provider = coldProvider;
      try {
        fixture.detectChanges();
        (fixture.nativeElement as HTMLElement)
          .querySelector<HTMLButtonElement>('[data-testid="inbox-view-starred"]')!
          .click();
        releaseColdConfig();
        await flushMicrotasks();
        await flushMicrotasks();
        await flushMicrotasks();
        fixture.detectChanges();

        expect(fixture.componentInstance.WorkspaceData.Accounts).toHaveLength(1);
        expect(fixture.componentInstance.InitialView).toBe('starred');
      } finally {
        fixture.destroy();
      }
    } finally {
      coldLoadedSpy.mockRestore();
      coldConfigSpy.mockRestore();
      coldGetSpy.mockRestore();
      coldDebouncedSpy.mockRestore();
    }
  });

  it('awaits Network UserInfoEngine sensitive rows before saving cold clicks and preserves live SchedulingOpen UI state', async () => {
    const provider = createReloadTestProvider() as IMetadataProvider & {
      ProviderType?: string;
      RunViews: ReturnType<typeof vi.fn>;
    };
    provider.ProviderType = 'Network';
    const engine = UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
    const saved = ParseInboxUserSettings(null);
    saved.Sending.ConfirmExternalSend = true;
    saved.Layout.Density = 'compact';

    let releaseSensitiveLoad!: () => void;
    const sensitiveGate = new Promise<void>((resolve) => {
      releaseSensitiveLoad = resolve;
    });

    const baseLoadSpy = vi
      .spyOn(Object.getPrototypeOf(UserInfoEngine.prototype) as { Load: () => Promise<void> }, 'Load')
      .mockResolvedValue(undefined);
    const loadedSpy = vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
    const setSpy = vi.spyOn(engine, 'SetSetting').mockResolvedValue(true);
    provider.RunViews = vi.fn(async (params: Array<{ EntityName: string }>) => {
      await sensitiveGate;
      return params.map((q) => ({
        Success: true,
        Results:
          q.EntityName === 'MJ: User Settings'
            ? [
                {
                  UserID: provider.CurrentUser.ID,
                  Setting: INBOX_USER_SETTINGS_KEY,
                  Value: SerializeInboxUserSettings(saved),
                },
              ]
            : [],
      }));
    });

    try {
      const configPromise = engine.Config(false, provider.CurrentUser, provider);
      await flushMicrotasks();

      const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      fixture.componentInstance.Provider = provider;
      fixture.componentInstance.ExplicitQueryParams = {
        View: false,
        Channel: false,
        Thread: false,
        Scheduling: false,
      };
      try {
        fixture.detectChanges();
        fixture.componentInstance.SetSchedulingOpen(true);
        expect(fixture.componentInstance.SchedulingOpen).toBe(true);

        releaseSensitiveLoad();
        await configPromise;
        await flushMicrotasks();
        await flushMicrotasks();
        fixture.detectChanges();

        expect(fixture.componentInstance.SchedulingOpen).toBe(true);
        await engine.FlushPendingSettings();
        expect(setSpy).toHaveBeenCalled();
        const persisted = ParseInboxUserSettings(setSpy.mock.calls[0]?.[1]);
        expect(persisted.Sending.ConfirmExternalSend).toBe(true);
        expect(persisted.Layout.Density).toBe('compact');
        expect(persisted.Calendar.SchedulingOpen).toBe(true);
      } finally {
        fixture.destroy();
      }
    } finally {
      baseLoadSpy.mockRestore();
      loadedSpy.mockRestore();
      setSpy.mockRestore();
    }
  });

  it('drains concurrent layout writes during steering save, preserves server apply/rollback steering, ignores empty deltas across workspaces, and returns false when engine is unavailable', async () => {
    const provider = createReloadTestProvider();
    const engine = UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
    const saved = ParseInboxUserSettings(null);
    saved.Triage.SteeringInstructions = 'initial';
    const row = { Setting: INBOX_USER_SETTINGS_KEY, Value: SerializeInboxUserSettings(saved) as string | undefined };

    const loadedSpy = vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
    const settingsSpy = vi
      .spyOn(engine, 'UserSettings', 'get')
      .mockReturnValue([row] as unknown as UserInfoEngine['UserSettings']);
    let releaseFirstFlush!: () => void;
    const firstFlushGate = new Promise<void>((resolve) => {
      releaseFirstFlush = resolve;
    });
    const setSpy = vi
      .spyOn(engine, 'SetSetting')
      .mockImplementationOnce(async (_k, v) => {
        row.Value = v;
        await firstFlushGate;
        return true;
      })
      .mockImplementation(async (_k, v) => {
        row.Value = v;
        return true;
      });
    const configSpy = vi.spyOn(engine, 'Config').mockImplementation(async () => {
      saved.Triage.SteeringInstructions = 'prior';
      row.Value = SerializeInboxUserSettings(saved);
    });

    const origRoute = provider.RouteOperation;
    let gateListRules = false;
    let releaseListRules!: () => void;
    const listRulesGate = new Promise<void>((resolve) => {
      releaseListRules = resolve;
    });
    (provider as unknown as { RouteOperation: typeof provider.RouteOperation }).RouteOperation = vi.fn(
      async (key: string, input?: Record<string, unknown>) => {
        if (key === 'Inbox.ApplyTriagePlan') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true, UpdatedSteering: true } };
        }
        if (key === 'Inbox.ListRules' && gateListRules) {
          await listRulesGate;
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        }
        if (key === 'Inbox.RollbackTriagePlan') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true, RestoredSteering: true } };
        }
        return origRoute(key, input);
      },
    ) as typeof provider.RouteOperation;

    try {
      const ws1 = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      const ws2 = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      ws1.componentInstance.Provider = provider;
      ws2.componentInstance.Provider = provider;
      try {
        ws1.detectChanges();
        ws2.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();
        ws1.detectChanges();
        ws2.detectChanges();

        // H3: Layout change queued while pre-steering flush is paused must NOT overwrite steering save.
        ws1.componentInstance.WorkspaceCallbacks.OnLayoutChange?.({
          ...ws1.componentInstance.LayoutPrefs,
          UnreadOnly: true,
        });
        const savingSteering = ws1.componentInstance.WorkspaceCallbacks.OnSaveTriageSteering?.('new-steering');
        ws1.componentInstance.WorkspaceCallbacks.OnLayoutChange?.({
          ...ws1.componentInstance.LayoutPrefs,
          Density: 'compact',
        });
        releaseFirstFlush();
        expect(await savingSteering).toBe(true);
        await engine.FlushPendingSettings();
        const afterSteering = ParseInboxUserSettings(row.Value);
        expect(afterSteering.Triage.SteeringInstructions).toBe('new-steering');
        expect(afterSteering.Layout.Density).toBe('compact');

        // H4a: Empty delta click on ws2 must NOT erase ws1's UnreadOnly: true.
        (ws2.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-testid="inbox-view-inbox"]')?.click();
        await engine.FlushPendingSettings();
        expect(ParseInboxUserSettings(row.Value).Stream.UnreadOnly).toBe(true);

        // H4b + Round 3 H3 rollback: Pending layout write flushes before rollback, AND a sibling
        // workspace toggling Scheduling while ListRules/Config(true) is in flight buffers cleanly
        // so flushing mid-rollback cannot overwrite the restored steering instructions.
        ws2.componentInstance.WorkspaceCallbacks.OnLayoutChange?.({
          ...ws2.componentInstance.LayoutPrefs,
          HasAttachmentsOnly: true,
        });
        let releaseRollbackRules!: () => void;
        const rollbackRulesGate = new Promise<void>((resolve) => {
          releaseRollbackRules = resolve;
        });
        const prevRoute = provider.RouteOperation;
        (provider as unknown as { RouteOperation: typeof provider.RouteOperation }).RouteOperation = vi.fn(
          async (key: string, input?: Record<string, unknown>) => {
            if (key === 'Inbox.ListRules') {
              await rollbackRulesGate;
              return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
            }
            return prevRoute(key, input);
          },
        ) as typeof provider.RouteOperation;
        const rollingBack = ws1.componentInstance.WorkspaceCallbacks.OnRollbackTriagePlan?.('rev-1');
        await flushMicrotasks();

        saved.Triage.SteeringInstructions = 'prior';
        let db = SerializeInboxUserSettings(saved);
        setSpy.mockImplementation(async (_k, v) => {
          db = row.Value = v;
          return true;
        });
        configSpy.mockImplementation(async () => {
          row.Value = db;
        });

        ws2.componentInstance.SetSchedulingOpen(true);
        await engine.FlushPendingSettings();
        releaseRollbackRules();
        expect((await rollingBack)?.Success).toBe(true);
        await engine.FlushPendingSettings();
        const afterRollback = ParseInboxUserSettings(db);
        expect(afterRollback.Triage.SteeringInstructions).toBe('prior');
        expect(afterRollback.Calendar.SchedulingOpen).toBe(true);
        (provider as unknown as { RouteOperation: typeof provider.RouteOperation }).RouteOperation = prevRoute;

        // H4b apply + destroy during ListRules: ws2 must still inherit server-applied steering.
        gateListRules = true;
        const applying = ws1.componentInstance.WorkspaceCallbacks.OnApplyTriagePlan?.({
          ProposedSteeringText: 'applied-before-destroy',
        } as Parameters<NonNullable<typeof ws1.componentInstance.WorkspaceCallbacks.OnApplyTriagePlan>>[0]);
        await flushMicrotasks();
        ws1.destroy();
        releaseListRules();
        expect((await applying)?.Success).toBe(true);
        ws2.componentInstance.SetSchedulingOpen(false);
        await engine.FlushPendingSettings();
        expect(ParseInboxUserSettings(row.Value).Triage.SteeringInstructions).toBe('applied-before-destroy');

        // M1: Unavailable settings engine returns false from OnSaveTriageSteering.
        const getInstSpy = vi.spyOn(UserInfoEngine, 'GetProviderInstance').mockImplementation(() => {
          throw new Error('unavailable');
        });
        try {
          expect(await ws2.componentInstance.WorkspaceCallbacks.OnSaveTriageSteering?.('should-fail')).toBe(false);
        } finally {
          getInstSpy.mockRestore();
        }
      } finally {
        ws1.destroy();
        ws2.destroy();
      }
    } finally {
      loadedSpy.mockRestore();
      settingsSpy.mockRestore();
      setSpy.mockRestore();
      configSpy.mockRestore();
    }
  });

  it('refreshes unfiltered view counts when clearing an orphaned channel with a saved custom view, releases custom views on channel-only navigation, and keeps Calendar-to-Inbox custom-view state synchronized', async () => {
    const channelId = '11111111-1111-1111-1111-111111111111';
    const orphanChannelId = '99999999-9999-9999-9999-999999999999';
    const customViewId = '77777777-7777-7777-7777-777777777777';
    const provider = createReloadTestProvider();
    const origRoute = provider.RouteOperation;
    (provider as unknown as { RouteOperation: typeof provider.RouteOperation }).RouteOperation = vi.fn(
      async (key: string, input?: Record<string, unknown>) => {
        const res = await origRoute(key, input);
        if (key === 'Inbox.ListChannels') {
          const out = res.Output as { ChannelTypesJSON: string };
          const channels = JSON.parse(out.ChannelTypesJSON) as Array<Record<string, unknown>>;
          out.ChannelTypesJSON = JSON.stringify([
            ...channels,
            { ...channels[0], ID: orphanChannelId, Name: 'Orphan Channel' },
          ]);
        }
        if (key === 'Inbox.ListThreads' || key === 'Inbox.GetViewCounts') {
          const out = res.Output as Record<string, unknown>;
          out['ViewCountsJSON'] = JSON.stringify({ Inbox: input?.['ChannelTypeID'] ? 0 : 18 });
        }
        if (key === 'Inbox.ListUserViews') {
          const out = res.Output as Record<string, unknown>;
          out['ViewsJSON'] = JSON.stringify([
            { ID: customViewId, IsCustom: true, IsStandard: false, Name: 'VIP View' },
          ]);
        }
        if (key === 'Inbox.ListThreadsByUserView') {
          return origRoute('Inbox.ListThreads', input);
        }
        return res;
      },
    ) as typeof provider.RouteOperation;

    const engine = UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
    const saved = ParseInboxUserSettings(null);
    saved.Stream.ChannelTypeID = orphanChannelId;
    saved.Stream.ActiveUserViewID = customViewId;

    const loadedSpy = vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
    const getSpy = vi.spyOn(engine, 'GetSetting').mockImplementation((key) =>
      key === INBOX_USER_SETTINGS_KEY ? SerializeInboxUserSettings(saved) : undefined,
    );
    const debouncedSpy = vi.spyOn(engine, 'SetSettingDebounced').mockImplementation(() => {});

    try {
      // L1 + M3: Orphaned channel cleared with saved custom view still refreshes unfiltered view counts,
      // and channel-only ApplyNavigationState releases the restored custom view.
      const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      fixture.componentInstance.Provider = provider;
      fixture.componentInstance.ExplicitQueryParams = {
        View: false,
        Channel: false,
        Thread: false,
        Scheduling: false,
      };
      try {
        fixture.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();
        fixture.detectChanges();

        expect(fixture.componentInstance.InitialChannelID).toBeNull();
        expect(fixture.componentInstance.WorkspaceData.ViewCounts?.Inbox).toBe(18);

        fixture.componentInstance.ApplyNavigationState({
          View: 'inbox',
          ChannelTypeID: channelId,
          SelectedThreadID: null,
        });
        await flushMicrotasks();
        fixture.detectChanges();
        const streamAfterNav = (
          fixture.componentInstance as unknown as {
            workspaceComp?: { GetStreamState: () => { ActiveUserViewID: string | null } };
          }
        ).workspaceComp?.GetStreamState();
        expect(streamAfterNav?.ActiveUserViewID).toBeNull();
      } finally {
        fixture.destroy();
      }

      // M4: Restoring directly into Calendar with a saved ActiveUserViewID keeps connected workspace
      // and controller ActiveUserViewID synchronized when switching back to Inbox.
      saved.Stream.ChannelTypeID = null;
      saved.Stream.ActiveView = 'calendar';
      const calFixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      calFixture.componentInstance.Provider = provider;
      calFixture.componentInstance.ExplicitQueryParams = {
        View: false,
        Channel: false,
        Thread: false,
        Scheduling: false,
      };
      try {
        calFixture.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();
        calFixture.detectChanges();

        (calFixture.nativeElement as HTMLElement)
          .querySelector<HTMLButtonElement>('[data-testid="inbox-mode-inbox-btn"]')!
          .click();
        await flushMicrotasks();
        calFixture.detectChanges();

        const internal = calFixture.componentInstance as unknown as {
          activeUserViewID: string | null;
          workspaceComp?: { GetStreamState: () => { ActiveUserViewID: string | null } };
        };
        expect(internal.workspaceComp?.GetStreamState().ActiveUserViewID).toBe(internal.activeUserViewID);
      } finally {
        calFixture.destroy();
      }
    } finally {
      loadedSpy.mockRestore();
      getSpy.mockRestore();
      debouncedSpy.mockRestore();
    }
  });

  it('isolates mounted workspace fallback on brand-new user switch, guards ApplyTriagePlan/RollbackTriagePlan flush barriers including failed reload, and handles cold Starred navigation during hydration and initial load (Round 4 H1-H4)', async () => {
    // H1: Mounted workspace for user A when BOTH provider & engine switch to brand-new user B (no saved settings)
    // must NEVER persist user A's private steering or trusted senders into user B's new settings row.
    const switchProvider = createReloadTestProvider() as IMetadataProvider & {
      ProviderType?: string;
      RunViews: ReturnType<typeof vi.fn>;
    };
    switchProvider.ProviderType = 'Network';
    const switchEngine = UserInfoEngine.GetProviderInstance(switchProvider, UserInfoEngine) as UserInfoEngine;
    const userASettings = ParseInboxUserSettings(null);
    userASettings.Triage.SteeringInstructions = 'A secret steering';
    userASettings.Privacy.TrustedImageSenders = ['secret@acme.internal'];

    const baseLoadSpy = vi
      .spyOn(Object.getPrototypeOf(UserInfoEngine.prototype) as { Load: () => Promise<void> }, 'Load')
      .mockResolvedValue(undefined);
    const loadedSpy = vi.spyOn(switchEngine, 'Loaded', 'get').mockReturnValue(true);
    const debouncedSpy = vi.spyOn(switchEngine, 'SetSettingDebounced').mockImplementation(() => {});
    switchProvider.RunViews = vi.fn(async (params: Array<{ EntityName: string }>, user?: { ID: string }) =>
      params.map((q) => ({
        Success: true,
        Results:
          q.EntityName === 'MJ: User Settings' && user?.ID === 'u-prefs-1'
            ? [
                {
                  UserID: 'u-prefs-1',
                  Setting: INBOX_USER_SETTINGS_KEY,
                  Value: SerializeInboxUserSettings(userASettings),
                },
              ]
            : [],
      })),
    );
    try {
      await switchEngine.Config(true, switchProvider.CurrentUser, switchProvider);
      const ws = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      ws.componentInstance.Provider = switchProvider;
      try {
        ws.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();
        ws.detectChanges();

        Object.assign(switchProvider, { CurrentUser: { ID: 'u-brand-new-b', Name: 'User B', Email: 'b@acme.internal' } });
        await switchEngine.Config(true, switchProvider.CurrentUser, switchProvider);
        debouncedSpy.mockClear();

        ws.componentInstance.SetSchedulingOpen(true);
        const writtenForB = ParseInboxUserSettings(debouncedSpy.mock.calls.at(-1)?.[1]);
        expect(writtenForB.Triage.SteeringInstructions).toBe('');
        expect(writtenForB.Privacy.TrustedImageSenders).toEqual([]);
        expect(writtenForB.Calendar.SchedulingOpen).toBe(true);
      } finally {
        ws.destroy();
      }
    } finally {
      baseLoadSpy.mockRestore();
      loadedSpy.mockRestore();
      debouncedSpy.mockRestore();
    }

    // H2 + H3: Sibling layout click during ApplyTriagePlan or RollbackTriagePlan initial flush / failed Config(true)
    // must NEVER overwrite server-committed steering.
    const barrierProvider = createReloadTestProvider();
    const barrierEngine = UserInfoEngine.GetProviderInstance(barrierProvider, UserInfoEngine) as UserInfoEngine;
    const baseSettings = ParseInboxUserSettings(null);
    baseSettings.Triage.SteeringInstructions = 'old-steering';
    let dbValue = SerializeInboxUserSettings(baseSettings);
    const row = { Setting: INBOX_USER_SETTINGS_KEY, Value: dbValue };
    const bLoadedSpy = vi.spyOn(barrierEngine, 'Loaded', 'get').mockReturnValue(true);
    const bLoadedUserSpy = vi
      .spyOn(barrierEngine, 'LoadedForUserId', 'get')
      .mockReturnValue(barrierProvider.CurrentUser.ID);
    const bSettingsSpy = vi
      .spyOn(barrierEngine, 'UserSettings', 'get')
      .mockReturnValue([row] as unknown as UserInfoEngine['UserSettings']);
    let releaseInitialFlush!: () => void;
    const initialFlushGate = new Promise<void>((resolve) => {
      releaseInitialFlush = resolve;
    });
    const bSetSpy = vi.spyOn(barrierEngine, 'SetSetting').mockImplementation(async (_k, v) => {
      dbValue = row.Value = v;
      return true;
    });
    const bConfigSpy = vi.spyOn(barrierEngine, 'Config').mockRejectedValue(new Error('network blip'));

    let releaseApply!: () => void;
    const applyGate = new Promise<void>((resolve) => {
      releaseApply = resolve;
    });
    const origBarrierRoute = barrierProvider.RouteOperation;
    (barrierProvider as unknown as { RouteOperation: typeof barrierProvider.RouteOperation }).RouteOperation = vi.fn(
      async (key: string, input?: Record<string, unknown>) => {
        if (key === 'Inbox.ApplyTriagePlan') {
          const updated = ParseInboxUserSettings(dbValue);
          updated.Triage.SteeringInstructions = 'applied-on-server';
          dbValue = row.Value = SerializeInboxUserSettings(updated);
          await applyGate;
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true, UpdatedSteering: true } };
        }
        if (key === 'Inbox.RollbackTriagePlan') {
          const updated = ParseInboxUserSettings(dbValue);
          updated.Triage.SteeringInstructions = 'restored-on-server';
          dbValue = row.Value = SerializeInboxUserSettings(updated);
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true, RestoredSteering: true } };
        }
        return origBarrierRoute(key, input);
      },
    ) as typeof barrierProvider.RouteOperation;

    try {
      const ws1 = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      const ws2 = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      ws1.componentInstance.Provider = barrierProvider;
      ws2.componentInstance.Provider = barrierProvider;
      try {
        ws1.detectChanges();
        ws2.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();
        ws1.detectChanges();
        ws2.detectChanges();

        // H3: ApplyTriagePlan commits on server while ws2 toggles & flushes before response arrives.
        const applying = ws1.componentInstance.WorkspaceCallbacks.OnApplyTriagePlan!({
          ProposedSteeringText: 'applied-on-server',
        } as Parameters<NonNullable<typeof ws1.componentInstance.WorkspaceCallbacks.OnApplyTriagePlan>>[0]);
        await flushMicrotasks();
        ws2.componentInstance.SetSchedulingOpen(true);
        await barrierEngine.FlushPendingSettings();
        releaseApply();
        expect((await applying).Success).toBe(true);
        await barrierEngine.FlushPendingSettings();
        expect(ParseInboxUserSettings(dbValue).Triage.SteeringInstructions).toBe('applied-on-server');
        expect(ParseInboxUserSettings(dbValue).Calendar.SchedulingOpen).toBe(true);

        // H2: RollbackTriagePlan initial flush paused -> sibling toggles -> Config(true) fails -> restored steering MUST survive!
        ws1.componentInstance.WorkspaceCallbacks.OnLayoutChange!({
          ...ws1.componentInstance.LayoutPrefs,
          UnreadOnly: true,
        });
        bSetSpy.mockImplementationOnce(async (_k, v) => {
          dbValue = row.Value = v;
          await initialFlushGate;
          return true;
        });
        const rolling = ws1.componentInstance.WorkspaceCallbacks.OnRollbackTriagePlan!('rev-2');
        await flushMicrotasks();
        ws2.componentInstance.SetSchedulingOpen(false);
        releaseInitialFlush();
        expect((await rolling).Success).toBe(true);
        await barrierEngine.FlushPendingSettings();
        expect(ParseInboxUserSettings(dbValue).Triage.SteeringInstructions).toBe('restored-on-server');

        // Round 5 H1: Already-running sibling flush (where _pendingSettings was already cleared)
        // MUST be awaited before RollbackTriagePlan / ApplyTriagePlan commits.
        let releaseRunningFlush!: () => void;
        const runningFlushGate = new Promise<void>((resolve) => {
          releaseRunningFlush = resolve;
        });
        bSetSpy.mockImplementationOnce(async (_k, v) => {
          await runningFlushGate;
          dbValue = row.Value = v;
          return true;
        });
        ws2.componentInstance.SetSchedulingOpen(true);
        const siblingFlush = barrierEngine.FlushPendingSettings();
        const rollbackAfterRunningFlush = ws1.componentInstance.WorkspaceCallbacks.OnRollbackTriagePlan!('rev-3');
        await flushMicrotasks();
        releaseRunningFlush();
        await Promise.all([rollbackAfterRunningFlush, siblingFlush]);
        expect(ParseInboxUserSettings(dbValue).Triage.SteeringInstructions).toBe('restored-on-server');

        // Round 5 H2: Real Network Config(true) non-throwing RunViews failure (ClientSensitiveLoadedForUserId -> null)
        // MUST NOT merge buffered layout changes onto stale cached steering.
        const netBarrierProvider = barrierProvider as IMetadataProvider & {
          ProviderType?: string;
          RunViews: ReturnType<typeof vi.fn>;
        };
        const originalProviderType = netBarrierProvider.ProviderType;
        netBarrierProvider.ProviderType = 'Network';
        const netBaseLoadSpy = vi
          .spyOn(Object.getPrototypeOf(UserInfoEngine.prototype) as { Load: () => Promise<void> }, 'Load')
          .mockResolvedValue(undefined);
        bConfigSpy.mockRestore();
        netBarrierProvider.RunViews = vi.fn(async (params: Array<{ EntityName: string }>) =>
          params.map(() => ({ Success: false, Results: [], ErrorMessage: 'simulated RunViews failure' })),
        );
        try {
          const nonThrowingFailRollback = ws1.componentInstance.WorkspaceCallbacks.OnRollbackTriagePlan!('rev-4');
          ws2.componentInstance.SetSchedulingOpen(false);
          await nonThrowingFailRollback;
          await barrierEngine.FlushPendingSettings();
          expect(barrierEngine.ClientSensitiveLoadedForUserId).toBeNull();
          expect(ParseInboxUserSettings(dbValue).Triage.SteeringInstructions).toBe('restored-on-server');

          // Round 6 verification: Apply -> Rollback reloading original cached JSON MUST replace
          // the Apply overlay with the restored steering so subsequent layout saves keep restored steering.
          const priorSettings = ParseInboxUserSettings(null);
          priorSettings.Triage.SteeringInstructions = 'prior-before-apply';
          const priorJson = SerializeInboxUserSettings(priorSettings);
          dbValue = row.Value = priorJson;
          netBarrierProvider.RunViews = vi.fn(async (params: Array<{ EntityName: string }>) =>
            params.map((q) => ({
              Success: true,
              Results:
                q.EntityName === 'MJ: User Settings'
                  ? [{ UserID: netBarrierProvider.CurrentUser.ID, Setting: INBOX_USER_SETTINGS_KEY, Value: dbValue }]
                  : [],
            })),
          );
          const applyThenRollback = ws1.componentInstance.WorkspaceCallbacks.OnApplyTriagePlan!({
            ProposedSteeringText: 'applied-on-server',
          } as Parameters<NonNullable<typeof ws1.componentInstance.WorkspaceCallbacks.OnApplyTriagePlan>>[0]);
          await flushMicrotasks();
          // Keep cached row at priorJson while server commits applied steering, then rollback restores priorJson.
          row.Value = priorJson;
          releaseApply();
          await applyThenRollback;
          const origRbRoute = barrierProvider.RouteOperation;
          (barrierProvider as unknown as { RouteOperation: typeof barrierProvider.RouteOperation }).RouteOperation = vi.fn(
            async (key: string, input?: Record<string, unknown>) => {
              if (key === 'Inbox.RollbackTriagePlan') {
                dbValue = row.Value = priorJson;
                return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true, RestoredSteering: true } };
              }
              return origRbRoute(key, input);
            },
          ) as typeof barrierProvider.RouteOperation;
          await ws1.componentInstance.WorkspaceCallbacks.OnRollbackTriagePlan!('rev-5');
          ws2.componentInstance.SetSchedulingOpen(true);
          await barrierEngine.FlushPendingSettings();
          expect(ParseInboxUserSettings(dbValue).Triage.SteeringInstructions).toBe('prior-before-apply');
          expect(ParseInboxUserSettings(dbValue).Calendar.SchedulingOpen).toBe(true);
        } finally {
          netBaseLoadSpy.mockRestore();
          netBarrierProvider.ProviderType = originalProviderType;
        }
      } finally {
        ws1.destroy();
        ws2.destroy();
      }
    } finally {
      bLoadedSpy.mockRestore();
      bLoadedUserSpy.mockRestore();
      bSettingsSpy.mockRestore();
      bSetSpy.mockRestore();
      bConfigSpy.mockRestore();
    }

    // H4: Clicking Starred during cold hydration with a saved custom view clears ActiveUserViewID,
    // AND clicking Starred while initial Inbox LoadWorkspaceData is in flight still loads Starred!
    const customViewId = '77777777-7777-7777-7777-777777777777';
    const requestedViews: string[] = [];
    let releaseInboxLoad!: () => void;
    let gateInboxLoad = false;
    const inboxLoadGate = new Promise<void>((resolve) => {
      releaseInboxLoad = resolve;
    });
    const navProvider = createReloadTestProvider();
    const origNavRoute = navProvider.RouteOperation;
    (navProvider as unknown as { RouteOperation: typeof navProvider.RouteOperation }).RouteOperation = vi.fn(
      async (key: string, input?: Record<string, unknown>) => {
        if (key === 'Inbox.ListThreads') {
          const viewLabel = input?.['StarredOnly'] ? 'starred' : 'inbox';
          requestedViews.push(viewLabel);
          if (gateInboxLoad && viewLabel === 'inbox') {
            gateInboxLoad = false;
            await inboxLoadGate;
          }
        }
        const res = await origNavRoute(key, input);
        if (key === 'Inbox.ListUserViews') {
          (res.Output as Record<string, unknown>)['ViewsJSON'] = JSON.stringify([
            { ID: customViewId, IsCustom: true, IsStandard: false, Name: 'VIP' },
          ]);
        }
        return res;
      },
    ) as typeof navProvider.RouteOperation;

    const navEngine = UserInfoEngine.GetProviderInstance(navProvider, UserInfoEngine) as UserInfoEngine;
    const savedCustom = ParseInboxUserSettings(null);
    savedCustom.Stream.ActiveUserViewID = customViewId;
    let persistedJson = SerializeInboxUserSettings(savedCustom);
    let coldReady = false;
    let releaseCold!: () => void;
    const nLoadedSpy = vi.spyOn(navEngine, 'Loaded', 'get').mockImplementation(() => coldReady);
    const nLoadedUserSpy = vi
      .spyOn(navEngine, 'LoadedForUserId', 'get')
      .mockReturnValue(navProvider.CurrentUser.ID);
    const nConfigSpy = vi.spyOn(navEngine, 'Config').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseCold = () => {
            coldReady = true;
            resolve();
          };
        }),
    );
    const nGetSpy = vi.spyOn(navEngine, 'GetSetting').mockImplementation((k) =>
      k === INBOX_USER_SETTINGS_KEY ? persistedJson : undefined,
    );
    const nDebouncedSpy = vi.spyOn(navEngine, 'SetSettingDebounced').mockImplementation((_k, v) => {
      persistedJson = v;
    });

    try {
      const f1 = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      f1.componentInstance.Provider = navProvider;
      try {
        f1.detectChanges();
        (f1.nativeElement as HTMLElement)
          .querySelector<HTMLButtonElement>('[data-testid="inbox-view-starred"]')!
          .click();
        releaseCold();
        await flushMicrotasks();
        await flushMicrotasks();
        await flushMicrotasks();
        f1.detectChanges();
        expect(ParseInboxUserSettings(persistedJson).Stream.ActiveView).toBe('starred');
        expect(ParseInboxUserSettings(persistedJson).Stream.ActiveUserViewID).toBeNull();
      } finally {
        f1.destroy();
      }

      // Now click Starred while initial Inbox LoadWorkspaceData is in flight!
      requestedViews.length = 0;
      persistedJson = SerializeInboxUserSettings(ParseInboxUserSettings(null));
      gateInboxLoad = true;
      const f2 = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      f2.componentInstance.Provider = navProvider;
      try {
        f2.detectChanges();
        await flushMicrotasks();
        (f2.nativeElement as HTMLElement)
          .querySelector<HTMLButtonElement>('[data-testid="inbox-view-starred"]')!
          .click();
        releaseInboxLoad();
        await flushMicrotasks();
        await flushMicrotasks();
        await flushMicrotasks();
        f2.detectChanges();
        expect(requestedViews).toContain('starred');
        expect(f2.componentInstance.InitialView).toBe('starred');
      } finally {
        f2.destroy();
      }
    } finally {
      nLoadedSpy.mockRestore();
      nLoadedUserSpy.mockRestore();
      nConfigSpy.mockRestore();
      nGetSpy.mockRestore();
      nDebouncedSpy.mockRestore();
    }
  });

  it('persists every left-rail hierarchy node (views, moreViews, projects, channels, account group, Outlook folders) via UserInfoEngine across reloads without touching localStorage', async () => {
    const localSetSpy = vi.spyOn(Storage.prototype, 'setItem');
    const provider = createReloadTestProvider();
    const origRoute = provider.RouteOperation;
    provider.RouteOperation = vi.fn(async (key: string, input?: Record<string, unknown>) => {
      if (key === 'Inbox.ListAccountFolders') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Success: true,
            FoldersJSON: JSON.stringify([
              { ID: 'fld-inbox', Name: 'Inbox', DisplayName: 'Inbox', UnreadCount: 1, IsSystemFolder: true },
              { ID: 'fld-vip', Name: 'VIP', DisplayName: 'VIP', UnreadCount: 0 },
            ]),
            IncludedFoldersJSON: JSON.stringify(['Inbox']),
          },
        };
      }
      return origRoute(key, input);
    }) as typeof provider.RouteOperation;

    const engine = UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
    const dbStore = new Map<string, string>();
    const pendingStore = new Map<string, string>();
    const getSpy = vi.spyOn(engine, 'GetSetting').mockImplementation((k) => pendingStore.get(k) ?? dbStore.get(k));
    const debouncedSpy = vi.spyOn(engine, 'SetSettingDebounced').mockImplementation((k, v) => {
      pendingStore.set(k, v);
    });
    const flushSpy = vi.spyOn(engine, 'FlushPendingSettings').mockImplementation(async () => {
      for (const [k, v] of pendingStore.entries()) dbStore.set(k, v);
      pendingStore.clear();
    });
    const loadedSpy = vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
    const loadedUserSpy = vi.spyOn(engine, 'LoadedForUserId', 'get').mockReturnValue(provider.CurrentUser.ID);

    const outlookId = '22222222-2222-2222-2222-222222222222';

    try {
      // Session 1: verify defaults, then toggle every node in the hierarchy
      const first = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      first.componentInstance.Provider = provider;
      first.componentInstance.ExplicitQueryParams = {
        View: false,
        Channel: false,
        Thread: false,
        Scheduling: false,
      };
      try {
        first.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();
        first.componentInstance.WorkspaceData = {
          ...first.componentInstance.WorkspaceData,
          Projects: [{ ID: 'proj-alpha', Name: 'Alpha' }],
        };
        first.detectChanges();

        expect(debouncedSpy).not.toHaveBeenCalled();

        const el = first.nativeElement as HTMLElement;
        // Defaults: views=true, moreViews=false, projects=true, channels=true, account=true, folders=false
        expect(el.querySelector('[data-testid="inbox-rail-toggle-section-views"]')?.getAttribute('aria-expanded')).toBe('true');
        expect(el.querySelector('[data-testid="inbox-views-more-toggle"]')?.getAttribute('aria-expanded')).toBe('false');
        expect(el.querySelector('[data-testid="inbox-rail-toggle-section-projects"]')?.getAttribute('aria-expanded')).toBe('true');
        expect(el.querySelector('[data-testid="inbox-rail-toggle-section-channels"]')?.getAttribute('aria-expanded')).toBe('true');
        expect(el.querySelector('[data-testid="inbox-rail-toggle-account-user@acme.internal"]')?.getAttribute('aria-expanded')).toBe('true');
        expect(el.querySelector(`[data-testid="inbox-rail-folders-${outlookId}"]`)?.getAttribute('aria-expanded')).toBe('false');

        // Toggle every node in the hierarchy
        el.querySelector<HTMLButtonElement>('[data-testid="inbox-views-more-toggle"]')!.click();
        el.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-section-projects"]')!.click();
        el.querySelector<HTMLButtonElement>(`[data-testid="inbox-rail-folders-${outlookId}"]`)!.click();
        await flushMicrotasks();
        el.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-account-user@acme.internal"]')!.click();
        el.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-section-channels"]')!.click();
        el.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-section-views"]')!.click();
      } finally {
        first.destroy();
      }

      const savedRaw = dbStore.get(INBOX_USER_SETTINGS_KEY);
      expect(savedRaw).toBeTruthy();
      const saved = ParseInboxUserSettings(savedRaw);
      expect(saved.Layout.LeftRailExpanded).toEqual({
        'account:user@acme.internal': false,
        channels: false,
        [`folders:${outlookId}`]: true,
        moreViews: true,
        projects: false,
        views: false,
      });

      // Session 2: fresh reload restores every single hierarchy node state
      debouncedSpy.mockClear();
      const second = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      second.componentInstance.Provider = provider;
      second.componentInstance.ExplicitQueryParams = {
        View: false,
        Channel: false,
        Thread: false,
        Scheduling: false,
      };
      try {
        second.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();
        second.componentInstance.WorkspaceData = {
          ...second.componentInstance.WorkspaceData,
          Projects: [{ ID: 'proj-alpha', Name: 'Alpha' }],
        };
        second.detectChanges();

        expect(debouncedSpy).not.toHaveBeenCalled();

        const el2 = second.nativeElement as HTMLElement;
        expect(el2.querySelector('[data-testid="inbox-rail-toggle-section-views"]')?.getAttribute('aria-expanded')).toBe('false');
        expect(el2.querySelector('[data-testid="inbox-rail-toggle-section-projects"]')?.getAttribute('aria-expanded')).toBe('false');
        expect(el2.querySelector('[data-testid="inbox-rail-toggle-section-channels"]')?.getAttribute('aria-expanded')).toBe('false');

        // Re-expanding views reveals More already expanded (persisted!)
        el2.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-section-views"]')!.click();
        expect(el2.querySelector('[data-testid="inbox-views-more-toggle"]')?.getAttribute('aria-expanded')).toBe('true');
        expect(el2.querySelector('[data-testid="inbox-view-sent"]')).not.toBeNull();

        // Re-expanding channels shows account still collapsed; re-expanding account reveals Outlook folders already expanded!
        el2.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-section-channels"]')!.click();
        expect(el2.querySelector('[data-testid="inbox-rail-toggle-account-user@acme.internal"]')?.getAttribute('aria-expanded')).toBe('false');
        el2.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-toggle-account-user@acme.internal"]')!.click();
        await flushMicrotasks();
        expect(el2.querySelector(`[data-testid="inbox-rail-folders-${outlookId}"]`)?.getAttribute('aria-expanded')).toBe('true');
        expect(el2.querySelector(`[data-testid="inbox-rail-folder-tree-${outlookId}"]`)).not.toBeNull();
        expect(localSetSpy).not.toHaveBeenCalled();
      } finally {
        second.destroy();
      }
    } finally {
      localSetSpy.mockRestore();
      getSpy.mockRestore();
      debouncedSpy.mockRestore();
      flushSpy.mockRestore();
      loadedSpy.mockRestore();
      loadedUserSpy.mockRestore();
    }
  });

  it('persists cold-hydration left-rail expansion clicks for first-time users with an empty settings store', async () => {
    const provider = createReloadTestProvider();
    Object.assign(provider, {
      CurrentUser: { ...provider.CurrentUser, ID: 'u-prefs-cold-empty-1' },
    });
    const engine = UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
    let isLoaded = false;
    let loadedUserId: string | null = null;
    let releaseConfig!: () => void;
    const loadedSpy = vi.spyOn(engine, 'Loaded', 'get').mockImplementation(() => isLoaded);
    const loadedUserSpy = vi.spyOn(engine, 'LoadedForUserId', 'get').mockImplementation(() => loadedUserId);
    const configSpy = vi.spyOn(engine, 'Config').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseConfig = () => {
            isLoaded = true;
            loadedUserId = provider.CurrentUser.ID;
            resolve();
          };
        }),
    );
    const getSpy = vi.spyOn(engine, 'GetSetting').mockReturnValue(undefined);
    const debouncedSpy = vi.spyOn(engine, 'SetSettingDebounced').mockImplementation(() => {});

    try {
      const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      fixture.componentInstance.Provider = provider;
      try {
        fixture.detectChanges();
        // Click "More" while UserInfoEngine.Config() is still pending and settings store is empty
        (fixture.nativeElement as HTMLElement)
          .querySelector<HTMLButtonElement>('[data-testid="inbox-views-more-toggle"]')!
          .click();
        expect(debouncedSpy).not.toHaveBeenCalled();

        // Complete cold hydration with NO saved settings row -> buffered delta MUST persist!
        releaseConfig();
        await flushMicrotasks();
        await flushMicrotasks();
        fixture.detectChanges();

        expect(debouncedSpy).toHaveBeenCalled();
        const savedCall = debouncedSpy.mock.calls.find(([key]) => key === INBOX_USER_SETTINGS_KEY);
        expect(savedCall).toBeDefined();
        expect(ParseInboxUserSettings(savedCall![1]).Layout.LeftRailExpanded).toEqual({
          moreViews: true,
        });
      } finally {
        fixture.destroy();
      }
    } finally {
      loadedSpy.mockRestore();
      loadedUserSpy.mockRestore();
      configSpy.mockRestore();
      getSpy.mockRestore();
      debouncedSpy.mockRestore();
    }
  });

  it('preserves multi-account channel selection on Angular [InitialAccountID] round-trip, threads AccountID through custom UserView queries, and keeps authoritative AccountUnreadCounts across view switches', async () => {
    const provider = createReloadTestProvider();
    Object.assign(provider, {
      CurrentUser: { ...provider.CurrentUser, ID: 'u-prefs-multi-acct-1' },
    });
    const outlookChId = '11111111-1111-1111-1111-111111111111';
    const acct1Id = '22222222-2222-2222-2222-222222222222';
    const acct2Id = '33333333-3333-3333-3333-333333333333';
    const customViewId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const userViewCalls: Array<Record<string, unknown>> = [];

    const origRoute = provider.RouteOperation.bind(provider);
    provider.RouteOperation = vi.fn(async (key: string, input: Record<string, unknown>) => {
      if (key === 'Inbox.ListChannels') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ChannelTypesJSON: JSON.stringify([
              {
                ID: outlookChId,
                Name: 'Outlook',
                DisplayName: 'Outlook',
                DriverClass: 'OutlookGraph',
                Category: 'Email',
                IsActive: true,
              },
            ]),
            AccountsJSON: JSON.stringify([
              {
                ID: acct1Id,
                ChannelTypeID: outlookChId,
                DisplayLabel: 'Work Outlook',
                AddressOrHandle: 'alex.mercer@work.example',
                HealthStatus: 'Healthy',
                IsActive: true,
              },
              {
                ID: acct2Id,
                ChannelTypeID: outlookChId,
                DisplayLabel: 'Board Outlook',
                AddressOrHandle: 'alex.mercer@board.example',
                HealthStatus: 'Healthy',
                IsActive: true,
              },
            ]),
          },
        };
      }
      if (key === 'Inbox.ListUserViews') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ViewsJSON: JSON.stringify([
              {
                ID: customViewId,
                Name: 'VIP Board',
                Description: 'Board items',
                IsStandard: false,
                IsCustom: true,
                SmartFilterEnabled: false,
              },
            ]),
          },
        };
      }
      if (key === 'Inbox.ListThreadsByUserView') {
        userViewCalls.push(input);
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ThreadsJSON: JSON.stringify([
              {
                ID: 'th-board-1',
                AccountID: acct2Id,
                ChannelTypeID: outlookChId,
                Subject: 'Board agenda',
                Snippet: 'Q2 board review',
                Status: 'Open',
                IsRead: false,
                IsStarred: false,
                NeedsReply: false,
                LastActivityAt: '2026-06-01T12:00:00.000Z',
                MessageCount: 1,
              },
            ]),
            ThreadSummariesJSON: JSON.stringify([]),
            TotalCount: 1,
          },
        };
      }
      if (key === 'Inbox.ListThreads') {
        const res = await origRoute(key, input);
        return {
          ...res,
          Output: {
            ...(res.Output as Record<string, unknown>),
            ViewCountsJSON: JSON.stringify({
              Inbox: 12,
              InboxUnread: 9,
              NeedsReply: 2,
              Starred: 1,
              Snoozed: 0,
              Archive: 5,
              Sent: 3,
              Attachments: 1,
              Trash: 0,
              AccountUnreadCounts: {
                [acct1Id]: 4,
                [acct2Id]: 5,
              },
            }),
          },
        };
      }
      return origRoute(key, input);
    }) as typeof provider.RouteOperation;

    const engine = UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
    const loadedSpy = vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
    const loadedUserSpy = vi.spyOn(engine, 'LoadedForUserId', 'get').mockReturnValue(provider.CurrentUser.ID);
    const getSpy = vi.spyOn(engine, 'GetSetting').mockReturnValue(undefined);
    const debouncedSpy = vi.spyOn(engine, 'SetSettingDebounced').mockImplementation(() => {});

    try {
      const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      fixture.componentInstance.Provider = provider;
      // Simulate parent InboxDashboardResourceComponent binding emitted state back into Initial* inputs
      const sub = fixture.componentInstance.ViewStateChanged.subscribe((args) => {
        fixture.componentInstance.InitialView = args.View;
        fixture.componentInstance.InitialChannelID = args.ChannelID;
        fixture.componentInstance.InitialAccountID = args.AccountID ?? null;
        fixture.componentInstance.InitialThreadID = args.SelectedThreadID;
      });
      try {
        fixture.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();
        fixture.detectChanges();

        const el = fixture.nativeElement as HTMLElement;
        // Authoritative AccountUnreadCounts show 4 and 5 regardless of loaded Threads slice
        expect(
          el.querySelector(`[data-testid="inbox-rail-channel-row-${acct1Id}"] .mj-inbox-rail-count`)?.textContent?.trim(),
        ).toBe('4');
        expect(
          el.querySelector(`[data-testid="inbox-rail-channel-row-${acct2Id}"] .mj-inbox-rail-count`)?.textContent?.trim(),
        ).toBe('5');

        // 1. Click second Outlook account -> parent binds [InitialAccountID] back -> stays selected!
        const acct2Btn = el.querySelector<HTMLButtonElement>(
          `[data-testid="inbox-channel-${outlookChId}-${acct2Id}"]`,
        )!;
        acct2Btn.click();
        fixture.detectChanges();
        await flushMicrotasks();
        fixture.detectChanges();

        expect(fixture.componentInstance.InitialChannelID).toBe(outlookChId);
        expect(fixture.componentInstance.InitialAccountID).toBe(acct2Id);
        expect(
          el
            .querySelector<HTMLButtonElement>(`[data-testid="inbox-channel-${outlookChId}-${acct2Id}"]`)
            ?.getAttribute('aria-pressed'),
        ).toBe('true');

        // 2. Open custom UserView, then select second Outlook account -> ListThreadsByUserView receives AccountID!
        el.querySelector<HTMLButtonElement>('[data-testid="inbox-views-more-toggle"]')!.click();
        el.querySelector<HTMLButtonElement>(`[data-testid="inbox-custom-view-${customViewId}"]`)!.click();
        await flushMicrotasks();
        userViewCalls.length = 0;

        el.querySelector<HTMLButtonElement>(`[data-testid="inbox-channel-${outlookChId}-${acct2Id}"]`)!.click();
        await flushMicrotasks();
        await flushMicrotasks();

        expect(userViewCalls.length).toBeGreaterThanOrEqual(1);
        expect(userViewCalls.at(-1)).toEqual(
          expect.objectContaining({
            UserViewID: customViewId,
            ChannelTypeID: outlookChId,
            AccountID: acct2Id,
          }),
        );

        // 3. Authoritative per-account unread counts remain intact after switching views
        expect(
          el.querySelector(`[data-testid="inbox-rail-channel-row-${acct1Id}"] .mj-inbox-rail-count`)?.textContent?.trim(),
        ).toBe('4');
      } finally {
        sub.unsubscribe();
        fixture.destroy();
      }
    } finally {
      loadedSpy.mockRestore();
      loadedUserSpy.mockRestore();
      getSpy.mockRestore();
      debouncedSpy.mockRestore();
    }
  });

  it('keeps AccountID across custom-view thread recovery, refreshes AccountUnreadCounts during account-scoped refresh, reconciles concurrent policy writes, and rolls back unread badges on failed MarkUnread', async () => {
    const provider = createReloadTestProvider();
    Object.assign(provider, {
      CurrentUser: { ...provider.CurrentUser, ID: 'u-prefs-r2-edge-cases' },
    });
    const outlookChId = '11111111-1111-1111-1111-111111111111';
    const acct1Id = '22222222-2222-2222-2222-222222222222';
    const acct2Id = '33333333-3333-3333-3333-333333333333';
    const customViewId = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
    const thRead1 = '55555555-5555-4555-8555-555555555551';
    const thBoard1 = '66666666-6666-4666-8666-666666666661';
    const thBoard2 = '66666666-6666-4666-8666-666666666662';

    let acct2UnreadCount = 5;
    let customViewThreads = [
      {
        ID: thBoard1,
        AccountID: acct2Id,
        ChannelTypeID: outlookChId,
        Subject: 'Board agenda 1',
        Snippet: 'Initial board thread',
        Status: 'Open',
        IsRead: false,
        IsStarred: false,
        NeedsReply: false,
        LastMessageAt: '2026-06-01T12:00:00.000Z',
        MessageCount: 1,
      },
    ];
    let markReadBehavior: 'false' | 'throw' | 'deferred-false' = 'false';
    let resolveDeferredMarkRead: ((res: RemoteOpResult<unknown>) => void) | null = null;
    let deferNextGetThread = false;
    let rejectDeferredGetThread: ((err: Error) => void) | null = null;
    let resolveDeferredGetThread: ((res: RemoteOpResult<unknown>) => void) | null = null;
    let excludeThRead1FromList = false;
    const pendingPolicyOps: Array<{
      Input: Record<string, unknown>;
      Resolve: (res: RemoteOpResult<unknown>) => void;
    }> = [];

    const origRoute = provider.RouteOperation.bind(provider);
    provider.RouteOperation = vi.fn(async (key: string, input: Record<string, unknown>) => {
      if (key === 'Inbox.ListChannels') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ChannelTypesJSON: JSON.stringify([
              {
                ID: outlookChId,
                Name: 'Outlook',
                DisplayName: 'Outlook',
                DriverClass: 'OutlookGraph',
                Category: 'Email',
                IsActive: true,
              },
            ]),
            AccountsJSON: JSON.stringify([
              {
                ID: acct1Id,
                ChannelTypeID: outlookChId,
                DisplayLabel: 'Work Outlook',
                AddressOrHandle: 'alex.mercer@work.example',
                HealthStatus: 'Healthy',
                IsActive: true,
                IncludedFoldersJSON: JSON.stringify(['Inbox']),
              },
              {
                ID: acct2Id,
                ChannelTypeID: outlookChId,
                DisplayLabel: 'Board Outlook',
                AddressOrHandle: 'alex.mercer@board.example',
                HealthStatus: 'Healthy',
                IsActive: true,
                IncludedFoldersJSON: JSON.stringify(['Inbox']),
              },
            ]),
          },
        };
      }
      if (key === 'Inbox.ListUserViews') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ViewsJSON: JSON.stringify([
              {
                ID: customViewId,
                Name: 'VIP Board',
                Description: 'Board items',
                IsStandard: false,
                IsCustom: true,
                SmartFilterEnabled: false,
              },
            ]),
          },
        };
      }
      if (key === 'Inbox.ListThreadsByUserView') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ThreadsJSON: JSON.stringify(customViewThreads),
            ThreadSummariesJSON: JSON.stringify([]),
            TotalCount: customViewThreads.length,
          },
        };
      }
      if (key === 'Inbox.GetViewCounts') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Success: true,
            ViewCountsJSON: JSON.stringify({
              Inbox: 12,
              InboxUnread: 4 + acct2UnreadCount,
              NeedsReply: 2,
              Starred: 1,
              Snoozed: 0,
              Archive: 5,
              Sent: 3,
              Attachments: 1,
              Trash: 0,
              AccountUnreadCounts: {
                [acct1Id]: 4,
                [acct2Id]: acct2UnreadCount,
              },
            }),
          },
        };
      }
      if (key === 'Inbox.ListThreads') {
        const acct2Rows = [
          {
            ID: thBoard1,
            AccountID: acct2Id,
            Subject: 'Board agenda 1',
            Snippet: 'Initial board thread',
            Status: 'Open',
            IsRead: false,
            UnreadCount: 1,
            LastMessageAt: '2026-06-01T12:00:00.000Z',
            MessageCount: 1,
          },
          ...(acct2UnreadCount > 5
            ? [
                {
                  ID: thBoard2,
                  AccountID: acct2Id,
                  Subject: 'Board urgent update',
                  Snippet: 'New unread message',
                  Status: 'Open',
                  IsRead: false,
                  UnreadCount: 1,
                  LastMessageAt: '2026-06-01T13:00:00.000Z',
                  MessageCount: 1,
                },
              ]
            : []),
        ];
        const rows = input?.['AccountID'] === acct2Id
          ? acct2Rows
          : [
              ...(excludeThRead1FromList
                ? []
                : [
                    {
                      ID: thRead1,
                      AccountID: acct1Id,
                      Subject: 'Already Read Thread',
                      Snippet: 'Read item',
                      Status: 'Open',
                      IsRead: true,
                      UnreadCount: 0,
                      LastMessageAt: '2026-06-01T11:00:00.000Z',
                      MessageCount: 1,
                    },
                  ]),
              ...acct2Rows,
            ];
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ThreadsJSON: JSON.stringify(rows),
            ThreadSummariesJSON: JSON.stringify([]),
            TotalCount: rows.length,
            ViewCountsJSON: JSON.stringify({
              Inbox: 12,
              InboxUnread: 4 + acct2UnreadCount,
              NeedsReply: 2,
              Starred: 1,
              Snoozed: 0,
              Archive: 5,
              Sent: 3,
              Attachments: 1,
              Trash: 0,
              AccountUnreadCounts: {
                [acct1Id]: 4,
                [acct2Id]: acct2UnreadCount,
              },
            }),
          },
        };
      }
      if (key === 'Inbox.GetThread' && deferNextGetThread) {
        deferNextGetThread = false;
        return new Promise<RemoteOpResult<unknown>>((resolve, reject) => {
          resolveDeferredGetThread = resolve;
          rejectDeferredGetThread = reject;
        });
      }
      if (key === 'Inbox.MarkRead') {
        if (markReadBehavior === 'deferred-false') {
          return new Promise<RemoteOpResult<unknown>>((resolve) => {
            resolveDeferredMarkRead = resolve;
          });
        }
        if (markReadBehavior === 'throw') {
          throw new Error('Network failure');
        }
        return { Success: false, ResultCode: 'FAILED', ErrorMessage: 'Rejected' };
      }
      if (key === 'Inbox.UpdateAccountSyncPolicy') {
        return new Promise<RemoteOpResult<unknown>>((resolve) => {
          pendingPolicyOps.push({ Input: input, Resolve: resolve });
        });
      }
      return origRoute(key, input);
    }) as typeof provider.RouteOperation;

    const engine = UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
    const loadedSpy = vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
    const loadedUserSpy = vi.spyOn(engine, 'LoadedForUserId', 'get').mockReturnValue(provider.CurrentUser.ID);
    const getSpy = vi.spyOn(engine, 'GetSetting').mockReturnValue(undefined);
    const debouncedSpy = vi.spyOn(engine, 'SetSettingDebounced').mockImplementation(() => {});

    try {
      const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
      fixture.componentInstance.Provider = provider;
      const emittedAccountIds: Array<string | null | undefined> = [];
      const sub = fixture.componentInstance.ViewStateChanged.subscribe((args) => {
        emittedAccountIds.push(args.AccountID);
        fixture.componentInstance.InitialView = args.View;
        fixture.componentInstance.InitialChannelID = args.ChannelID;
        fixture.componentInstance.InitialAccountID = args.AccountID ?? null;
        fixture.componentInstance.InitialThreadID = args.SelectedThreadID;
      });
      try {
        fixture.detectChanges();
        await flushMicrotasks();
        await flushMicrotasks();
        fixture.detectChanges();

        const comp = fixture.componentInstance;
        const el = fixture.nativeElement as HTMLElement;

        // 1. Failed MarkUnread (both ok=false and thrown error) rolls back BOTH thread state AND unread badges (incl. cached counts)
        expect(comp.WorkspaceData.ViewCounts?.AccountUnreadCounts?.[acct1Id]).toBe(4);
        markReadBehavior = 'false';
        const ok1 = await comp.WorkspaceCallbacks.OnThreadAction!(thRead1, 'MarkUnread');
        expect(ok1).toBe(false);
        expect(comp.WorkspaceData.Threads.find((t) => t.ID === thRead1)?.IsRead).toBe(true);
        expect(comp.WorkspaceData.ViewCounts?.AccountUnreadCounts?.[acct1Id]).toBe(4);
        expect(InboxEngine.GetCachedViewCounts(provider, null)?.AccountUnreadCounts?.[acct1Id]).toBe(4);

        markReadBehavior = 'throw';
        await expect(comp.WorkspaceCallbacks.OnThreadAction!(thRead1, 'MarkUnread')).rejects.toThrow('Network failure');
        expect(comp.WorkspaceData.Threads.find((t) => t.ID === thRead1)?.IsRead).toBe(true);
        expect(comp.WorkspaceData.ViewCounts?.AccountUnreadCounts?.[acct1Id]).toBe(4);
        expect(InboxEngine.GetCachedViewCounts(provider, null)?.AccountUnreadCounts?.[acct1Id]).toBe(4);

        // 1b. Concurrent background refresh during pending MarkRead & MarkUnread keeps optimistic badge
        //     and rolls back cleanly to exact initial count (NEVER double-reversing 5 -> 4 -> 5 -> 6!)
        markReadBehavior = 'deferred-false';
        const pendingMarkRead = comp.WorkspaceCallbacks.OnThreadAction!(thBoard1, 'MarkRead');
        expect(comp.WorkspaceData.ViewCounts?.AccountUnreadCounts?.[acct2Id]).toBe(4);
        expect(InboxEngine.GetCachedViewCounts(provider, null)?.AccountUnreadCounts?.[acct2Id]).toBe(4);

        await (
          comp as unknown as { refreshWorkspaceInPlace: (replaceCurrentPage?: boolean) => Promise<boolean> }
        ).refreshWorkspaceInPlace(true);
        expect(comp.WorkspaceData.ViewCounts?.AccountUnreadCounts?.[acct2Id]).toBe(4);
        expect(InboxEngine.GetCachedViewCounts(provider, null)?.AccountUnreadCounts?.[acct2Id]).toBe(4);

        resolveDeferredMarkRead!({ Success: false, ResultCode: 'FAILED', ErrorMessage: 'Rejected' });
        await pendingMarkRead;
        expect(comp.WorkspaceData.Threads.find((t) => t.ID === thBoard1)?.IsRead).toBe(false);
        expect(comp.WorkspaceData.ViewCounts?.AccountUnreadCounts?.[acct2Id]).toBe(5);
        expect(InboxEngine.GetCachedViewCounts(provider, null)?.AccountUnreadCounts?.[acct2Id]).toBe(5);

        // Inverse: refresh during pending MarkUnread + failed rollback restores 4 (NOT 3!)
        const pendingMarkUnread = comp.WorkspaceCallbacks.OnThreadAction!(thRead1, 'MarkUnread');
        expect(comp.WorkspaceData.ViewCounts?.AccountUnreadCounts?.[acct1Id]).toBe(5);
        await (
          comp as unknown as { refreshWorkspaceInPlace: (replaceCurrentPage?: boolean) => Promise<boolean> }
        ).refreshWorkspaceInPlace(true);
        expect(comp.WorkspaceData.ViewCounts?.AccountUnreadCounts?.[acct1Id]).toBe(5);
        resolveDeferredMarkRead!({ Success: false, ResultCode: 'FAILED', ErrorMessage: 'Rejected' });
        await pendingMarkUnread;
        expect(comp.WorkspaceData.Threads.find((t) => t.ID === thRead1)?.IsRead).toBe(true);
        expect(comp.WorkspaceData.ViewCounts?.AccountUnreadCounts?.[acct1Id]).toBe(4);
        expect(InboxEngine.GetCachedViewCounts(provider, null)?.AccountUnreadCounts?.[acct1Id]).toBe(4);

        // 1c. MarkRead fails DURING selected-thread hydration in refreshWorkspaceInPlace:
        //     live AND cached badges must both end at 5 (not stale pre-hydration 4!)
        deferNextGetThread = true;
        resolveDeferredGetThread = null;
        const pendingMarkReadDuringHydrate = comp.WorkspaceCallbacks.OnThreadAction!(thBoard1, 'MarkRead');
        const refreshDuringHydrate = (
          comp as unknown as {
            refreshWorkspaceInPlace: (replaceCurrentPage?: boolean, forceRehydrateSelected?: boolean) => Promise<boolean>;
          }
        ).refreshWorkspaceInPlace(true, true);
        await flushMicrotasks();
        expect(resolveDeferredGetThread).not.toBeNull();
        // Fail MarkRead BEFORE GetThread finishes
        resolveDeferredMarkRead!({ Success: false, ResultCode: 'FAILED', ErrorMessage: 'Rejected' });
        await pendingMarkReadDuringHydrate;
        resolveDeferredGetThread!({
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Found: true,
            ThreadJSON: JSON.stringify({
              ID: thRead1,
              AccountID: acct1Id,
              Subject: 'Already Read Thread',
              Snippet: 'Read item',
              Status: 'Open',
              IsRead: true,
              UnreadCount: 0,
              LastMessageAt: '2026-06-01T11:00:00.000Z',
              MessageCount: 1,
            }),
            MessagesJSON: '[]',
            LinksJSON: '[]',
            ReanchoredLinksJSON: '[]',
            TagsJSON: '[]',
          },
        });
        await refreshDuringHydrate;
        expect(comp.WorkspaceData.ViewCounts?.AccountUnreadCounts?.[acct2Id]).toBe(5);
        expect(InboxEngine.GetCachedViewCounts(provider, null)?.AccountUnreadCounts?.[acct2Id]).toBe(5);

        // 1d. MarkUnread fails AFTER thread leaves the refreshed page:
        //     rollback still reverses optimistic delta using captured pre-mutation thread (4 / 4!)
        const pendingOffPageUnread = comp.WorkspaceCallbacks.OnThreadAction!(thRead1, 'MarkUnread');
        expect(comp.WorkspaceData.ViewCounts?.AccountUnreadCounts?.[acct1Id]).toBe(5);
        excludeThRead1FromList = true;
        await (
          comp as unknown as { refreshWorkspaceInPlace: (replaceCurrentPage?: boolean) => Promise<boolean> }
        ).refreshWorkspaceInPlace(true);
        expect(comp.WorkspaceData.Threads.some((t) => t.ID === thRead1)).toBe(false);
        expect(comp.WorkspaceData.ViewCounts?.AccountUnreadCounts?.[acct1Id]).toBe(5);
        resolveDeferredMarkRead!({ Success: false, ResultCode: 'FAILED', ErrorMessage: 'Rejected' });
        await pendingOffPageUnread;
        expect(comp.WorkspaceData.ViewCounts?.AccountUnreadCounts?.[acct1Id]).toBe(4);
        expect(InboxEngine.GetCachedViewCounts(provider, null)?.AccountUnreadCounts?.[acct1Id]).toBe(4);

        // 1e. Successful off-page MarkUnread during deferred hydration retains badge 5/5!
        excludeThRead1FromList = false;
        await (
          comp as unknown as { refreshWorkspaceInPlace: (replaceCurrentPage?: boolean) => Promise<boolean> }
        ).refreshWorkspaceInPlace(true);
        const pendingOffPageSuccess = comp.WorkspaceCallbacks.OnThreadAction!(thRead1, 'MarkUnread');
        excludeThRead1FromList = true;
        deferNextGetThread = true;
        resolveDeferredGetThread = null;
        const refreshOffPageSuccess = (
          comp as unknown as {
            refreshWorkspaceInPlace: (replaceCurrentPage?: boolean, forceRehydrateSelected?: boolean) => Promise<boolean>;
          }
        ).refreshWorkspaceInPlace(true, true);
        await flushMicrotasks();
        expect(resolveDeferredGetThread).not.toBeNull();
        resolveDeferredMarkRead!({ Success: true, ResultCode: 'SUCCESS', Output: { Success: true } });
        await pendingOffPageSuccess;
        resolveDeferredGetThread!({
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Found: true,
            ThreadJSON: JSON.stringify({
              ID: thBoard1,
              AccountID: acct2Id,
              Subject: 'Board agenda 1',
              Snippet: 'Initial board thread',
              Status: 'Open',
              IsRead: false,
              UnreadCount: 1,
              LastMessageAt: '2026-06-01T12:00:00.000Z',
              MessageCount: 1,
            }),
            MessagesJSON: '[]',
            LinksJSON: '[]',
            ReanchoredLinksJSON: '[]',
            TagsJSON: '[]',
          },
        });
        await refreshOffPageSuccess;
        expect(comp.WorkspaceData.ViewCounts?.AccountUnreadCounts?.[acct1Id]).toBe(5);
        expect(InboxEngine.GetCachedViewCounts(provider, null)?.AccountUnreadCounts?.[acct1Id]).toBe(5);

        // Restore thRead1 back to read + clean state before 1f
        excludeThRead1FromList = false;
        await (
          comp as unknown as { refreshWorkspaceInPlace: (replaceCurrentPage?: boolean) => Promise<boolean> }
        ).refreshWorkspaceInPlace(true);
        // 1f. Failed MarkRead on selected thread + failed GetThread keeps badge 5 AND thread IsRead=false!
        comp.ApplyNavigationState({ SelectedThreadID: thBoard1 });
        await flushMicrotasks();
        deferNextGetThread = true;
        rejectDeferredGetThread = null;
        const pendingFailSelected = comp.WorkspaceCallbacks.OnThreadAction!(thBoard1, 'MarkRead');
        const refreshFailSelected = (
          comp as unknown as {
            refreshWorkspaceInPlace: (replaceCurrentPage?: boolean, forceRehydrateSelected?: boolean) => Promise<boolean>;
          }
        ).refreshWorkspaceInPlace(true, true);
        await flushMicrotasks();
        expect(rejectDeferredGetThread).not.toBeNull();
        resolveDeferredMarkRead!({ Success: false, ResultCode: 'FAILED', ErrorMessage: 'Rejected' });
        await pendingFailSelected;
        rejectDeferredGetThread!(new Error('Transient hydrate error'));
        await refreshFailSelected;
        expect(comp.WorkspaceData.ViewCounts?.AccountUnreadCounts?.[acct2Id]).toBe(5);
        expect(comp.WorkspaceData.Threads.find((t) => t.ID === thBoard1)?.IsRead).toBe(false);

        // 2. Account-scoped in-place refresh updates AccountUnreadCounts badge from 5 -> 6 when a new unread message arrives
        el.querySelector<HTMLButtonElement>(`[data-testid="inbox-channel-${outlookChId}-${acct2Id}"]`)!.click();
        fixture.detectChanges();
        await flushMicrotasks();
        fixture.detectChanges();
        expect(
          el.querySelector(`[data-testid="inbox-rail-channel-row-${acct2Id}"] .mj-inbox-rail-count`)?.textContent?.trim(),
        ).toBe('5');

        acct2UnreadCount = 6;
        await (
          comp as unknown as { refreshWorkspaceInPlace: (replaceCurrentPage?: boolean) => Promise<boolean> }
        ).refreshWorkspaceInPlace(true);
        fixture.detectChanges();
        expect(comp.WorkspaceData.ViewCounts?.AccountUnreadCounts?.[acct2Id]).toBe(6);
        expect(
          el.querySelector(`[data-testid="inbox-rail-channel-row-${acct2Id}"] .mj-inbox-rail-count`)?.textContent?.trim(),
        ).toBe('6');

        // 3. Custom-view recovery when selected thread disappears preserves AccountID through ViewStateChanged & parent rebinding
        el.querySelector<HTMLButtonElement>('[data-testid="inbox-views-more-toggle"]')!.click();
        el.querySelector<HTMLButtonElement>(`[data-testid="inbox-custom-view-${customViewId}"]`)!.click();
        await flushMicrotasks();
        fixture.detectChanges();
        el.querySelector<HTMLButtonElement>(`[data-testid="inbox-channel-${outlookChId}-${acct2Id}"]`)!.click();
        await flushMicrotasks();
        fixture.detectChanges();
        expect(comp.InitialAccountID).toBe(acct2Id);

        // Replace thBoard1 with thBoard2 and trigger in-place refresh -> recovery emits AccountID: acct2Id
        emittedAccountIds.length = 0;
        customViewThreads = [
          {
            ID: thBoard2,
            AccountID: acct2Id,
            ChannelTypeID: outlookChId,
            Subject: 'Board agenda 2',
            Snippet: 'Replacement board thread',
            Status: 'Open',
            IsRead: false,
            IsStarred: false,
            NeedsReply: false,
            LastMessageAt: '2026-06-01T14:00:00.000Z',
            MessageCount: 1,
          },
        ];
        await (
          comp as unknown as { refreshWorkspaceInPlace: (replaceCurrentPage?: boolean) => Promise<boolean> }
        ).refreshWorkspaceInPlace(true);
        await flushMicrotasks();
        fixture.detectChanges();

        expect(comp.InitialAccountID).toBe(acct2Id);
        expect(emittedAccountIds.every((id) => id === acct2Id)).toBe(true);

        // 4. L3A concurrent policy writes: folder save resolving AFTER mute never flips IsActive back to true
        pendingPolicyOps.length = 0;
        const folderPromise = comp.WorkspaceCallbacks.OnUpdateAccountSyncPolicy!({
          AccountID: acct1Id,
          IncludedFolders: ['Inbox', 'Archive'],
          ResetCursor: true,
        });
        const mutePromise = comp.WorkspaceCallbacks.OnUpdateAccountSyncPolicy!({
          AccountID: acct1Id,
          IsActive: false,
        });
        expect(pendingPolicyOps).toHaveLength(2);

        // Resolve mute first, then older folder save carrying stale IsActive: true
        pendingPolicyOps[1]!.Resolve({
          Success: true,
          ResultCode: 'SUCCESS',
          Output: { Success: true, IsActive: false, IncludedFoldersJSON: JSON.stringify(['Inbox']) },
        });
        await mutePromise;
        pendingPolicyOps[0]!.Resolve({
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Success: true,
            IsActive: true,
            IncludedFoldersJSON: JSON.stringify(['Inbox', 'Archive']),
          },
        });
        await folderPromise;

        const acct1After = comp.WorkspaceData.Accounts.find((a) => a.ID === acct1Id)!;
        expect(acct1After.IsActive).toBe(false);
        expect(acct1After.IncludedFolders).toEqual(['Inbox', 'Archive']);

        // 4b. Reverse completion order on acct2: folder save resolves FIRST, then mute resolves SECOND
        //     carrying stale ['Inbox'] -> IncludedFolders MUST keep ['Inbox', 'Archive'] and IsActive=false!
        pendingPolicyOps.length = 0;
        const folderPromise2 = comp.WorkspaceCallbacks.OnUpdateAccountSyncPolicy!({
          AccountID: acct2Id,
          IncludedFolders: ['Inbox', 'Archive'],
          ResetCursor: true,
        });
        const mutePromise2 = comp.WorkspaceCallbacks.OnUpdateAccountSyncPolicy!({
          AccountID: acct2Id,
          IsActive: false,
        });
        expect(pendingPolicyOps).toHaveLength(2);
        pendingPolicyOps[0]!.Resolve({
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Success: true,
            IsActive: true,
            IncludedFoldersJSON: JSON.stringify(['Inbox', 'Archive']),
          },
        });
        await folderPromise2;
        pendingPolicyOps[1]!.Resolve({
          Success: true,
          ResultCode: 'SUCCESS',
          Output: { Success: true, IsActive: false, IncludedFoldersJSON: JSON.stringify(['Inbox']) },
        });
        await mutePromise2;

        const acct2After = comp.WorkspaceData.Accounts.find((a) => a.ID === acct2Id)!;
        expect(acct2After.IsActive).toBe(false);
        expect(acct2After.IncludedFolders).toEqual(['Inbox', 'Archive']);
      } finally {
        sub.unsubscribe();
        fixture.destroy();
      }
    } finally {
      loadedSpy.mockRestore();
      loadedUserSpy.mockRestore();
      getSpy.mockRestore();
      debouncedSpy.mockRestore();
    }
  });
});
