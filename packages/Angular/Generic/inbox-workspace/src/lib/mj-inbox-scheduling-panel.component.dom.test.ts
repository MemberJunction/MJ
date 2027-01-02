// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, RemoteOpResult } from '@memberjunction/core';
import type {
  MJSchedulingEventTypeEntity,
  MJSchedulingHostPoolEntity,
  MJSchedulingHostPoolMemberEntity,
} from '@memberjunction/core-entities';
import { OpenConnectedAccountsRequestedEventArgs } from '@memberjunction/inbox-core';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJInboxSchedulingPanelComponent } from './mj-inbox-scheduling-panel.component';
import {
  DeriveDefaultProfileSlug,
  ExtractDiscoverableCalendarAccounts,
} from './scheduling-panel-helpers';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createMockEventType(overrides: Partial<MJSchedulingEventTypeEntity> = {}): MJSchedulingEventTypeEntity {
  const record: Record<string, unknown> = {
    ID: 'et-00000000-0000-0000-0000-000000000001',
    OwnerUserID: '11111111-1111-1111-1111-111111111111',
    HostPoolID: '22222222-2222-2222-2222-222222222222',
    DefaultScheduleID: null,
    PublicEndpointID: null,
    ProfileSlug: 'alex-morgan',
    EventSlug: 'intro-call',
    Name: '30-Min Intro Call',
    Description: 'Quick architecture sync',
    HostMode: 'OneOnOne',
    DefaultDurationMinutes: 30,
    AllowedDurationsJSON: '[30, 45]',
    StartIncrementMinutes: 15,
    BufferBeforeMinutes: 10,
    BufferAfterMinutes: 10,
    MinimumNoticeMinutes: 60,
    RollingHorizonDays: 14,
    MaxBookingsPerDay: 4,
    MaxBookingsPerWeek: null,
    LocationMode: 'Teams',
    LocationDetails: null,
    VerificationPolicy: 'RiskBased',
    AllowGuests: false,
    MaxAdditionalGuests: 0,
    AllowReschedule: true,
    AllowCancel: true,
    ChangeNoticeMinutes: 60,
    InlineQuestionsJSON: null,
    LinkedFormID: null,
    PolicyRevision: 1,
    Status: 'Published',
    LatestResult: null,
    Save: vi.fn(async () => true),
    ...overrides,
  };
  return record as unknown as MJSchedulingEventTypeEntity;
}

interface MockProviderControls {
  Provider: IMetadataProvider;
  RouteSpy: ReturnType<typeof vi.fn>;
  RunViewSpy: ReturnType<typeof vi.fn>;
  GetEntityObjectSpy: ReturnType<typeof vi.fn>;
  SavedEntities: Array<{ EntityName: string; Record: Record<string, unknown> }>;
}

function createMockSchedulingProvider(options: {
  AvailabilityHandler?: (input?: Record<string, unknown>) => Promise<RemoteOpResult<unknown>>;
  ChannelsHandler?: () => Promise<RemoteOpResult<unknown>>;
  SaveAccountHandler?: (input?: Record<string, unknown>) => Promise<RemoteOpResult<unknown>>;
  FindMutualHandler?: (input?: Record<string, unknown>) => Promise<RemoteOpResult<unknown>>;
  DispatchHandler?: (input?: Record<string, unknown>) => Promise<RemoteOpResult<unknown>>;
  EventTypes?: MJSchedulingEventTypeEntity[];
  HostPools?: Array<{ ID: string }>;
  FailEventTypeSaveMessage?: string;
  CurrentUserOverride?: { ID: string; Name: string; Email: string };
  Users?: Array<{ ID: string; Name: string; Email: string }>;
} = {}): MockProviderControls {
  const savedEntities: Array<{ EntityName: string; Record: Record<string, unknown> }> = [];
  const eventTypes: MJSchedulingEventTypeEntity[] = [...(options.EventTypes ?? [])];

  const routeSpy = vi.fn(async (key: string, input?: Record<string, unknown>): Promise<RemoteOpResult<unknown>> => {
    if (key === 'Inbox.GetUnifiedAvailability') {
      if (options.AvailabilityHandler) {
        return options.AvailabilityHandler(input);
      }
      return {
        Success: true,
        ResultCode: 'SUCCESS',
        Output: {
          Success: true,
          DateIso: String(input?.['DateIso'] ?? '2026-12-30'),
          TimeZone: String(input?.['TimeZone'] ?? 'America/Chicago'),
          Perspective: (input?.['Perspective'] as 'Owner' | 'Colleague') ?? 'Owner',
          Accounts: [],
          BusyBlocks: [],
          RecommendedSlots: [],
        },
      };
    }
    if (key === 'Inbox.ListChannels') {
      if (options.ChannelsHandler) {
        return options.ChannelsHandler();
      }
      return {
        Success: true,
        ResultCode: 'SUCCESS',
        Output: { ChannelTypesJSON: '[]', AccountsJSON: '[]', ConnectedAccountsJSON: '[]' },
      };
    }
    if (key === 'Inbox.SaveCalendarAvailabilityAccount') {
      if (options.SaveAccountHandler) {
        return options.SaveAccountHandler(input);
      }
      return {
        Success: true,
        ResultCode: 'SUCCESS',
        Output: { Success: true, AccountID: 'acct-saved-1' },
      };
    }
    if (key === 'Inbox.FindMutualMeetingTimes') {
      if (options.FindMutualHandler) {
        return options.FindMutualHandler(input);
      }
      return {
        Success: true,
        ResultCode: 'SUCCESS',
        Output: { Success: true, Slots: [] },
      };
    }
    if (key === 'Inbox.DispatchTeamBooking') {
      if (options.DispatchHandler) {
        return options.DispatchHandler(input);
      }
      return {
        Success: true,
        ResultCode: 'SUCCESS',
        Output: {
          Success: true,
          BookingID: 'bk-live-999',
          Status: 'Confirmed',
          Revision: 1,
          ConferenceURL: 'https://teams.microsoft.com/l/meetup-join/live',
        },
      };
    }
    return { Success: true, ResultCode: 'SUCCESS', Output: {} };
  });

  const runViewSpy = vi.fn(async (params: { EntityName: string }) => {
    if (params.EntityName === 'MJ: Scheduling Event Types') {
      return { Success: true, Results: eventTypes, TotalRowCount: eventTypes.length };
    }
    if (params.EntityName === 'MJ: Scheduling Host Pools') {
      const pools = options.HostPools ?? [];
      return { Success: true, Results: pools, TotalRowCount: pools.length };
    }
    if (params.EntityName === 'MJ: Users') {
      const users = options.Users ?? [];
      return { Success: true, Results: users, TotalRowCount: users.length };
    }
    return { Success: true, Results: [], TotalRowCount: 0 };
  });

  const getEntityObjectSpy = vi.fn(async (entityName: string) => {
    const rec: Record<string, unknown> = {
      ID: `${entityName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${savedEntities.length + 1}`,
      LatestResult: null,
      Save: vi.fn(async () => {
        if (entityName === 'MJ: Scheduling Event Types' && options.FailEventTypeSaveMessage) {
          rec['LatestResult'] = { CompleteMessage: options.FailEventTypeSaveMessage };
          return false;
        }
        savedEntities.push({ EntityName: entityName, Record: rec });
        if (entityName === 'MJ: Scheduling Event Types') {
          eventTypes.unshift(rec as unknown as MJSchedulingEventTypeEntity);
        }
        return true;
      }),
    };
    return rec as unknown as MJSchedulingHostPoolEntity | MJSchedulingHostPoolMemberEntity | MJSchedulingEventTypeEntity;
  });

  const provider = {
    Entities: [],
    EntityByName: () => undefined,
    CurrentUser: options.CurrentUserOverride ?? {
      ID: '11111111-1111-1111-1111-111111111111',
      Name: 'Alex Morgan',
      Email: 'alex.morgan@northstar.example',
    },
    RunView: runViewSpy,
    RunViews: vi.fn(async (list: Array<{ EntityName: string }>) =>
      Promise.all(list.map((p) => runViewSpy(p))),
    ),
    GetEntityObject: getEntityObjectSpy,
    RouteOperation: routeSpy,
  } as unknown as IMetadataProvider;

  return {
    Provider: provider,
    RouteSpy: routeSpy,
    RunViewSpy: runViewSpy,
    GetEntityObjectSpy: getEntityObjectSpy,
    SavedEntities: savedEntities,
  };
}

describe('MJInboxSchedulingPanelComponent (100% Real Live Data)', () => {
  it('contains ZERO imports or references to ICF / demo fixtures in production panel sources', () => {
    const sourceFiles = [
      'mj-inbox-scheduling-panel.component.ts',
      'mj-inbox-scheduling-panel.component.html',
      'mj-inbox-scheduling-panel.component.css',
      'scheduling-panel-helpers.ts',
    ];
    for (const fileName of sourceFiles) {
      const src = fs.readFileSync(path.join(__dirname, fileName), 'utf8');
      expect(src).not.toContain('BuildIcfTeamSchedulerFixture');
      expect(src).not.toContain('BuildIcfBookingWidgetFixture');
      expect(src).not.toContain('Demo Preview');
      expect(src).not.toContain('Claire Donovan');
      expect(src).not.toContain('cheese-fed');
      expect(src).not.toContain('confirmed-preview');
      expect(src).not.toContain('Simulate Board OAuth Expired');
    }
  });

  it('shows a loading skeleton while fetching and hydrates real accounts & slots without fake demo controls', async () => {
    let resolveAvail!: (value: RemoteOpResult<unknown>) => void;
    const pendingAvail = new Promise<RemoteOpResult<unknown>>((resolve) => {
      resolveAvail = resolve;
    });

    const mock = createMockSchedulingProvider({
      AvailabilityHandler: () => pendingAvail,
    });

    const fixture = RenderComponentFixture(MJInboxSchedulingPanelComponent, {
      inputs: { Provider: mock.Provider },
    });
    const el = fixture.nativeElement as HTMLElement;

    // Loading skeleton visible while provider request is in flight
    expect(el.querySelector('[data-testid="sched-availability-skeleton"]')).toBeTruthy();
    expect(el.textContent).not.toContain('Claire Donovan');
    expect(el.textContent).not.toContain('Demo Preview');

    resolveAvail({
      Success: true,
      ResultCode: 'SUCCESS',
      Output: {
        Success: true,
        DateIso: '2026-12-30',
        TimeZone: 'America/Chicago',
        Perspective: 'Owner',
        Accounts: [
          {
            ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            ProviderKey: 'MSGraph',
            AccountIdentifier: 'alex.morgan@northstar.example',
            CalendarID: 'primary',
            DisplayName: 'Northstar M365',
            IncludeInFreeBusy: true,
            AvailabilityScope: 'Both',
            ConflictCheckOnly: false,
            IsDefaultWriteTarget: true,
            HealthStatus: 'Healthy',
            LastSyncedAtIso: '2026-12-30T15:00:00.000Z',
          },
        ],
        BusyBlocks: [
          {
            UserID: '11111111-1111-1111-1111-111111111111',
            StartIso: '2026-12-30T16:00:00.000Z',
            EndIso: '2026-12-30T17:00:00.000Z',
            Status: 'Busy',
            Scope: 'Both',
          },
        ],
        RecommendedSlots: [
          {
            StartIso: '2026-12-30T18:00:00.000Z',
            EndIso: '2026-12-30T18:30:00.000Z',
            DurationMinutes: 30,
            Score: 95,
            Label: 'Best Fit',
            Note: 'All hosts verified free',
          },
        ],
      },
    });

    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    expect(el.querySelector('[data-testid="sched-availability-skeleton"]')).toBeNull();
    expect(el.textContent).toContain('Northstar M365');
    expect(el.textContent).toContain('alex.morgan@northstar.example');
    expect(el.textContent).toContain('Live Availability · 1 connected calendar');
    expect(el.querySelector('[data-testid="sched-sim-expired-btn"]')).toBeNull();
    expect(el.textContent).not.toContain('Claire Donovan');

    // Toggle real account IncludeInFreeBusy checkbox -> persists via Inbox.SaveCalendarAvailabilityAccount
    const chk = el.querySelector('input[data-account-id="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"]') as HTMLInputElement;
    expect(chk).toBeTruthy();
    chk.checked = false;
    chk.dispatchEvent(new Event('change'));
    await flushMicrotasks();

    expect(mock.RouteSpy).toHaveBeenCalledWith(
      'Inbox.SaveCalendarAvailabilityAccount',
      expect.objectContaining({
        ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        AccountIdentifier: 'alex.morgan@northstar.example',
        IncludeInFreeBusy: false,
      }),
      expect.objectContaining({ provider: mock.Provider }),
    );

    fixture.destroy();
  });

  it('renders a clean empty state (zero ICF strings) and emits OpenConnectedAccountsRequested when 0 calendars are connected', async () => {
    const mock = createMockSchedulingProvider();
    const fixture = RenderComponentFixture(MJInboxSchedulingPanelComponent, {
      inputs: { Provider: mock.Provider },
    });
    const openAccountsSpy = vi.fn();
    fixture.componentInstance.OpenConnectedAccountsRequested.subscribe(openAccountsSpy);

    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="sched-availability-empty"]')).toBeTruthy();
    expect(el.textContent).toContain('No calendars connected for unified availability');
    expect(el.textContent).not.toContain('Claire Donovan');
    expect(el.textContent).not.toContain('ICF');

    const cta = el.querySelector('[data-testid="sched-empty-connect-btn"]') as HTMLButtonElement;
    expect(cta).toBeTruthy();
    cta.click();

    expect(openAccountsSpy).toHaveBeenCalledTimes(1);
    const args = openAccountsSpy.mock.calls[0]?.[0] as OpenConnectedAccountsRequestedEventArgs;
    expect(args).toBeInstanceOf(OpenConnectedAccountsRequestedEventArgs);
    expect(args.Reason).toBe('EmptyOnboarding');

    fixture.destroy();
  });

  it('renders clean Booking Links empty state, creates a real Booking Link, copies URL, and previews live slots', async () => {
    const mock = createMockSchedulingProvider({
      EventTypes: [],
      FindMutualHandler: async () => ({
        Success: true,
        ResultCode: 'SUCCESS',
        Output: {
          Success: true,
          Slots: [
            {
              StartIso: '2026-12-31T16:00:00.000Z',
              EndIso: '2026-12-31T16:30:00.000Z',
              DurationMinutes: 30,
              Score: 98,
              Label: 'Open',
              Note: 'Available',
              EligibleHostUserIDs: ['11111111-1111-1111-1111-111111111111'],
            },
          ],
        },
      }),
    });

    const fixture = RenderComponentFixture(MJInboxSchedulingPanelComponent, {
      inputs: {
        Provider: mock.Provider,
        ActiveSubView: 'booking',
        PublicBookingHostUrl: 'https://app.memberjunction.org',
      },
    });
    const notifySpy = vi.fn();
    fixture.componentInstance.Notification.subscribe(notifySpy);

    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="sched-booking-empty"]')).toBeTruthy();
    expect(el.textContent).toContain('No booking links yet');
    expect(el.textContent).not.toContain('Claire Donovan');
    expect(el.textContent).not.toContain('cheese-fed');

    // Open creation form
    const createCta = el.querySelector('[data-testid="sched-empty-create-link-btn"]') as HTMLButtonElement;
    createCta.click();
    fixture.detectChanges();

    const nameInput = el.querySelector('[data-testid="sched-create-name-input"]') as HTMLInputElement;
    nameInput.value = 'Product Strategy Sync';
    nameInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const durationSelect = el.querySelector('[data-testid="sched-create-duration-select"]') as HTMLSelectElement;
    expect(durationSelect.value).toBe('30');
    expect(durationSelect.options[durationSelect.selectedIndex]?.textContent?.trim()).toBe('30 minutes');

    expect(fixture.componentInstance.NewLinkDraft.ProfileSlug).toBe('alex-morgan');
    expect(fixture.componentInstance.NewLinkDraft.EventSlug).toBe('product-strategy-sync');

    // Submit creation -> creates Host Pool + Host Pool Member + Scheduling Event Type
    const submitBtn = el.querySelector('[data-testid="sched-create-submit-btn"]') as HTMLButtonElement;
    submitBtn.click();
    await flushMicrotasks();
    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    expect(mock.SavedEntities.map((s) => s.EntityName)).toEqual([
      'MJ: Scheduling Host Pools',
      'MJ: Scheduling Host Pool Members',
      'MJ: Scheduling Event Types',
    ]);
    expect(el.querySelector('[data-testid="sched-booking-links-list"]')).toBeTruthy();
    expect(el.textContent).toContain('https://app.memberjunction.org/book/alex-morgan/product-strategy-sync');

    // Live BookingWidgetController preview mounted with real link & real slots (no showcase toolbar!)
    const bookingHost = el.querySelector('[data-scheduling-host="booking"]') as HTMLElement;
    expect(bookingHost.textContent).toContain('Product Strategy Sync');
    expect(bookingHost.textContent).not.toContain('cheese-fed');
    expect(bookingHost.textContent).not.toContain('Claire Donovan');

    // Copy Link emits notification with real URL
    const copyBtn = el.querySelector('[data-testid="sched-copy-link-btn"]') as HTMLButtonElement;
    copyBtn.click();
    await flushMicrotasks();
    expect(notifySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        Message: expect.stringContaining('https://app.memberjunction.org/book/alex-morgan/product-strategy-sync'),
      }),
    );

    fixture.destroy();
  });

  it('toggles a real Booking Link status and persists via BaseEntity.Save()', async () => {
    const existingLink = createMockEventType({ Status: 'Published' });
    const mock = createMockSchedulingProvider({ EventTypes: [existingLink] });

    const fixture = RenderComponentFixture(MJInboxSchedulingPanelComponent, {
      inputs: { Provider: mock.Provider, ActiveSubView: 'booking' },
    });
    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    const toggleBtn = el.querySelector('[data-testid="sched-toggle-status-btn"]') as HTMLButtonElement;
    expect(toggleBtn.textContent).toContain('Pause');
    toggleBtn.click();
    await flushMicrotasks();
    fixture.detectChanges();

    expect(existingLink.Status).toBe('Paused');
    expect(existingLink.Save).toHaveBeenCalledTimes(1);

    fixture.destroy();
  });

  it('surfaces discoverable connected accounts from Inbox.ListChannels and enables them via Inbox.SaveCalendarAvailabilityAccount', async () => {
    const mock = createMockSchedulingProvider({
      ChannelsHandler: async () => ({
        Success: true,
        ResultCode: 'SUCCESS',
        Output: {
          ChannelTypesJSON: JSON.stringify([
            { ID: 'ct-1', Name: 'Outlook', DriverClass: 'OutlookGraph' },
          ]),
          AccountsJSON: JSON.stringify([
            {
              ID: 'ia-1',
              ChannelTypeID: 'ct-1',
              DisplayLabel: 'Alex Work Mail',
              AccountIdentifier: 'alex.morgan@northstar.example',
              IsActive: true,
            },
          ]),
          ConnectedAccountsJSON: '[]',
        },
      }),
    });

    const fixture = RenderComponentFixture(MJInboxSchedulingPanelComponent, {
      inputs: { Provider: mock.Provider },
    });
    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    const discover = el.querySelector('[data-testid="sched-discoverable-accounts"]') as HTMLElement;
    expect(discover).toBeTruthy();
    expect(discover.textContent).toContain('alex.morgan@northstar.example');

    const enableBtn = discover.querySelector('button') as HTMLButtonElement;
    enableBtn.click();
    await flushMicrotasks();

    expect(mock.RouteSpy).toHaveBeenCalledWith(
      'Inbox.SaveCalendarAvailabilityAccount',
      expect.objectContaining({
        ProviderKey: 'MSGraph',
        AccountIdentifier: 'alex.morgan@northstar.example',
        IncludeInFreeBusy: true,
      }),
      expect.objectContaining({ provider: mock.Provider }),
    );

    fixture.destroy();
  });

  it('searches real MJ colleagues via RunView and shows consent banner if CONSENT_REQUIRED', async () => {
    const mock = createMockSchedulingProvider({
      Users: [
        { ID: '33333333-3333-3333-3333-333333333333', Name: 'Sarah Chen', Email: 'sarah@northstar.example' },
      ],
      AvailabilityHandler: async (input) => {
        const ids = (input?.['ParticipantUserIDs'] as string[] | undefined) ?? [];
        if (ids.length > 1) {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: false,
              ErrorMessage: 'CONSENT_REQUIRED: Target user has not consented.',
              DateIso: '2026-12-30',
              TimeZone: 'America/Chicago',
              Perspective: 'Owner',
              Accounts: [],
              BusyBlocks: [],
              RecommendedSlots: [],
            },
          };
        }
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Success: true,
            DateIso: '2026-12-30',
            TimeZone: 'America/Chicago',
            Perspective: 'Owner',
            Accounts: [
              {
                ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
                ProviderKey: 'MSGraph',
                AccountIdentifier: 'alex.morgan@northstar.example',
                CalendarID: 'primary',
                DisplayName: 'Northstar M365',
                IncludeInFreeBusy: true,
                AvailabilityScope: 'Both',
                ConflictCheckOnly: false,
                IsDefaultWriteTarget: true,
                HealthStatus: 'Healthy',
                LastSyncedAtIso: '2026-12-30T15:00:00.000Z',
              },
            ],
            BusyBlocks: [],
            RecommendedSlots: [],
          },
        };
      },
    });

    const fixture = RenderComponentFixture(MJInboxSchedulingPanelComponent, {
      inputs: { Provider: mock.Provider },
    });
    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    fixture.componentInstance.AddColleague({
      ID: '33333333-3333-3333-3333-333333333333',
      Name: 'Sarah Chen',
      Email: 'sarah@northstar.example',
    });
    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="sched-consent-warning"]')).toBeTruthy();
    expect(el.textContent).toContain('Northstar M365');
    expect(el.textContent).not.toContain('Claire Donovan');

    fixture.destroy();
  });

  it('dispatches real booking confirmation via Inbox.DispatchTeamBooking from live preview (never confirmed-preview)', async () => {
    const existingLink = createMockEventType({ Name: 'Live Architecture Review' });
    const mock = createMockSchedulingProvider({
      EventTypes: [existingLink],
      FindMutualHandler: async () => ({
        Success: true,
        ResultCode: 'SUCCESS',
        Output: {
          Success: true,
          Slots: [
            {
              StartIso: '2026-12-31T16:00:00.000Z',
              EndIso: '2026-12-31T16:30:00.000Z',
              DurationMinutes: 30,
              Score: 99,
              Label: 'Open',
              Note: 'Available',
              EligibleHostUserIDs: ['11111111-1111-1111-1111-111111111111'],
            },
          ],
        },
      }),
    });

    const fixture = RenderComponentFixture(MJInboxSchedulingPanelComponent, {
      inputs: { Provider: mock.Provider, ActiveSubView: 'booking' },
    });
    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    const previewBtn = el.querySelector('[data-testid="sched-preview-link-btn"]') as HTMLButtonElement;
    previewBtn.click();
    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    const nameInput = el.querySelector('[data-testid="booking-invitee-name"]') as HTMLInputElement;
    const emailInput = el.querySelector('[data-testid="booking-invitee-email"]') as HTMLInputElement;
    nameInput.value = 'Jordan Lee';
    nameInput.dispatchEvent(new Event('input'));
    emailInput.value = 'jordan@example.com';
    emailInput.dispatchEvent(new Event('input'));

    const confirmBtn = el.querySelector('[data-testid="booking-confirm-btn"]') as HTMLButtonElement;
    confirmBtn.click();
    await flushMicrotasks();
    await flushMicrotasks();

    expect(mock.RouteSpy).toHaveBeenCalledWith(
      'Inbox.DispatchTeamBooking',
      expect.objectContaining({
        Title: 'Live Architecture Review',
        InviteeName: 'Jordan Lee',
        InviteeEmail: 'jordan@example.com',
      }),
      expect.objectContaining({ provider: mock.Provider }),
    );
    expect(el.textContent).toContain('bk-live-999');
    expect(el.textContent).not.toContain('confirmed-preview');

    fixture.destroy();
  });

  it('DeriveDefaultProfileSlug prefers user Name over email local-part and falls back cleanly', () => {
    expect(DeriveDefaultProfileSlug('Claire Dubois', 'qa-owner@example.com')).toBe('claire-dubois');
    expect(DeriveDefaultProfileSlug('Alex Morgan', 'alex.morgan@northstar.example')).toBe('alex-morgan');
    expect(DeriveDefaultProfileSlug('', 'qa-owner@example.com')).toBe('qa-owner');
    expect(DeriveDefaultProfileSlug('   !!!  ', 'qa-owner@example.com')).toBe('qa-owner');
    expect(DeriveDefaultProfileSlug(null, null)).toBe('me');
  });

  it('ExtractDiscoverableCalendarAccounts reads real MJ: User Connected Accounts (Status=Connected, ExternalEmail, Type) and Inbox Accounts (AddressOrHandle) and hides empty state', async () => {
    const discovered = ExtractDiscoverableCalendarAccounts(
      {
        ChannelTypesJSON: JSON.stringify([
          { ID: 'ct-outlook', Name: 'Outlook', DriverClass: 'OutlookGraph' },
        ]),
        AccountsJSON: JSON.stringify([
          {
            ID: 'ia-1',
            ChannelTypeID: 'ct-outlook',
            UserConnectedAccountID: 'uca-1',
            DisplayLabel: 'Claire Outlook',
            AddressOrHandle: 'claire.dubois@company.com',
            IsActive: true,
          },
        ]),
        ConnectedAccountsJSON: JSON.stringify([
          {
            ID: 'uca-1',
            Status: 'Connected',
            ExternalEmail: 'claire.dubois@company.com',
            Type: 'Microsoft 365',
            DisplayName: 'Claire M365',
          },
          {
            ID: 'uca-2',
            Status: 'Connected',
            ExternalEmail: 'claire.gmail@gmail.com',
            Type: 'Google',
            Label: 'Personal Google',
          },
          {
            ID: 'uca-3',
            Status: 'Revoked',
            ExternalEmail: 'revoked@gmail.com',
            Type: 'Google',
          },
        ]),
      },
      [],
    );

    expect(discovered).toHaveLength(2);
    expect(discovered[0]).toMatchObject({
      ProviderKey: 'MSGraph',
      AccountIdentifier: 'claire.dubois@company.com',
    });
    expect(discovered[1]).toMatchObject({
      ProviderKey: 'Google',
      AccountIdentifier: 'claire.gmail@gmail.com',
      DisplayName: 'Personal Google',
    });

    const mock = createMockSchedulingProvider({
      ChannelsHandler: async () => ({
        Success: true,
        ResultCode: 'SUCCESS',
        Output: {
          ChannelTypesJSON: '[]',
          AccountsJSON: '[]',
          ConnectedAccountsJSON: JSON.stringify([
            {
              ID: 'uca-live-1',
              Status: 'Connected',
              ExternalEmail: 'claire.dubois@company.com',
              Type: 'Microsoft 365',
              Label: 'Work M365',
            },
          ]),
        },
      }),
    });
    const fixture = RenderComponentFixture(MJInboxSchedulingPanelComponent, {
      inputs: { Provider: mock.Provider },
    });
    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="sched-discoverable-accounts"]')).toBeTruthy();
    expect(el.querySelector('[data-testid="sched-availability-empty"]')).toBeNull();
    fixture.destroy();
  });

  it('reuses existing Host Pool, keeps 30 minutes visibly selected by default, and surfaces save errors clearly', async () => {
    const mockReuse = createMockSchedulingProvider({
      CurrentUserOverride: {
        ID: '11111111-1111-1111-1111-111111111111',
        Name: 'Claire Dubois',
        Email: 'qa-owner@example.com',
      },
      HostPools: [{ ID: 'existing-pool-1' }],
    });

    const fixture = RenderComponentFixture(MJInboxSchedulingPanelComponent, {
      inputs: { Provider: mockReuse.Provider, ActiveSubView: 'booking' },
    });
    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    (el.querySelector('[data-testid="sched-empty-create-link-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    // Default ProfileSlug comes from Name ('claire-dubois'), not email ('qa-owner')
    const profileInput = el.querySelector('[data-testid="sched-create-profile-input"]') as HTMLInputElement;
    expect(profileInput.value).toBe('claire-dubois');

    // Duration, Host Mode, and Location Mode all visibly selected on initial open
    const durationSelect = el.querySelector('[data-testid="sched-create-duration-select"]') as HTMLSelectElement;
    const hostModeSelect = el.querySelector('[data-testid="sched-create-hostmode-select"]') as HTMLSelectElement;
    const locationSelect = el.querySelector('[data-testid="sched-create-location-select"]') as HTMLSelectElement;
    expect(durationSelect.value).toBe('30');
    expect(hostModeSelect.value).toBe('OneOnOne');
    expect(locationSelect.value).toBe('AutoConference');

    const nameInput = el.querySelector('[data-testid="sched-create-name-input"]') as HTMLInputElement;
    nameInput.value = 'Coffee Chat';
    nameInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    (el.querySelector('[data-testid="sched-create-submit-btn"]') as HTMLButtonElement).click();
    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    // Reused existing Host Pool -> ONLY MJ: Scheduling Event Types was saved
    expect(mockReuse.SavedEntities.map((s) => s.EntityName)).toEqual(['MJ: Scheduling Event Types']);
    expect(mockReuse.SavedEntities[0]?.Record['HostPoolID']).toBe('existing-pool-1');
    expect(mockReuse.SavedEntities[0]?.Record['ProfileSlug']).toBe('claire-dubois');
    expect(mockReuse.SavedEntities[0]?.Record['DefaultDurationMinutes']).toBe(30);
    fixture.destroy();

    // Save error surfaces cleanly without closing the form
    const mockFail = createMockSchedulingProvider({
      HostPools: [{ ID: 'existing-pool-1' }],
      FailEventTypeSaveMessage: 'Duplicate profile/event slug',
    });
    const failFixture = RenderComponentFixture(MJInboxSchedulingPanelComponent, {
      inputs: { Provider: mockFail.Provider, ActiveSubView: 'booking' },
    });
    await flushMicrotasks();
    await flushMicrotasks();
    failFixture.detectChanges();

    const failEl = failFixture.nativeElement as HTMLElement;
    (failEl.querySelector('[data-testid="sched-empty-create-link-btn"]') as HTMLButtonElement).click();
    failFixture.detectChanges();
    const failName = failEl.querySelector('[data-testid="sched-create-name-input"]') as HTMLInputElement;
    failName.value = 'Intro Call';
    failName.dispatchEvent(new Event('input'));
    failFixture.detectChanges();

    (failEl.querySelector('[data-testid="sched-create-submit-btn"]') as HTMLButtonElement).click();
    await flushMicrotasks();
    await flushMicrotasks();
    failFixture.detectChanges();

    expect(failEl.querySelector('[data-testid="sched-create-booking-form"]')).toBeTruthy();
    expect(failEl.textContent).toContain('Duplicate profile/event slug');
    failFixture.destroy();
  });

  it('Copy Link uses Clipboard API when available, displays "Copied!" with check icon and aria-live status, and reverts after 2 seconds', async () => {
    vi.useFakeTimers();
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    try {
      const existingLink = createMockEventType({
        ID: 'et-copy-1',
        Name: 'Discovery Call',
        ProfileSlug: 'claire-dubois',
        EventSlug: 'test',
        Status: 'Published',
      });
      const mock = createMockSchedulingProvider({ EventTypes: [existingLink] });

      const fixture = RenderComponentFixture(MJInboxSchedulingPanelComponent, {
        inputs: {
          Provider: mock.Provider,
          ActiveSubView: 'booking',
          PublicBookingHostUrl: 'http://localhost:4285',
        },
      });
      const notifySpy = vi.fn();
      fixture.componentInstance.Notification.subscribe(notifySpy);

      await Promise.resolve();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      const copyBtn = el.querySelector('[data-testid="sched-copy-link-btn"]') as HTMLButtonElement;
      expect(copyBtn.textContent).toContain('Copy Link');

      copyBtn.click();
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();

      expect(writeText).toHaveBeenCalledWith('http://localhost:4285/book/claire-dubois/test');
      expect(copyBtn.textContent).toContain('Copied!');
      expect(copyBtn.classList.contains('mj-sched-btn--copied')).toBe(true);
      expect(copyBtn.querySelector('.fa-check')).toBeTruthy();
      expect(el.querySelector('[data-testid="sched-copy-status"]')?.textContent).toContain(
        'http://localhost:4285/book/claire-dubois/test',
      );
      expect(notifySpy).toHaveBeenCalledWith({
        Message: 'Copied http://localhost:4285/book/claire-dubois/test',
        Style: 'success',
      });

      await vi.advanceTimersByTimeAsync(2000);
      fixture.detectChanges();
      expect(copyBtn.textContent).toContain('Copy Link');
      expect(copyBtn.classList.contains('mj-sched-btn--copied')).toBe(false);

      fixture.destroy();
    } finally {
      vi.useRealTimers();
      if (originalClipboard) {
        Object.defineProperty(navigator, 'clipboard', originalClipboard);
      } else {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      }
    }
  });

  it('Copy Link falls back to textarea + document.execCommand("copy") when Clipboard API rejects or is unavailable', async () => {
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const originalExecCommand = Object.getOwnPropertyDescriptor(document, 'execCommand');
    const writeText = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const execCommand = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      writable: true,
      value: execCommand,
    });

    try {
      const existingLink = createMockEventType({
        ID: 'et-copy-fallback',
        ProfileSlug: 'claire-dubois',
        EventSlug: 'test',
      });
      const mock = createMockSchedulingProvider({ EventTypes: [existingLink] });
      const fixture = RenderComponentFixture(MJInboxSchedulingPanelComponent, {
        inputs: {
          Provider: mock.Provider,
          ActiveSubView: 'booking',
          PublicBookingHostUrl: 'http://localhost:4285',
        },
      });
      const notifySpy = vi.fn();
      fixture.componentInstance.Notification.subscribe(notifySpy);

      await flushMicrotasks();
      await flushMicrotasks();
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      const copyBtn = el.querySelector('[data-testid="sched-copy-link-btn"]') as HTMLButtonElement;

      // Case 1: Clipboard API throws -> execCommand('copy') succeeds
      copyBtn.click();
      await flushMicrotasks();
      fixture.detectChanges();

      expect(writeText).toHaveBeenCalledTimes(1);
      expect(execCommand).toHaveBeenCalledWith('copy');
      expect(document.querySelector('textarea[aria-hidden="true"]')).toBeNull();
      expect(copyBtn.textContent).toContain('Copied!');
      expect(notifySpy).toHaveBeenCalledWith({
        Message: 'Copied http://localhost:4285/book/claire-dubois/test',
        Style: 'success',
      });

      // Case 2: navigator.clipboard unavailable -> execCommand('copy') succeeds
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      execCommand.mockClear();
      copyBtn.click();
      await flushMicrotasks();
      fixture.detectChanges();
      expect(execCommand).toHaveBeenCalledWith('copy');
      expect(copyBtn.textContent).toContain('Copied!');

      // Case 3: both Clipboard API and execCommand fail -> does NOT claim "Copied!"
      execCommand.mockReturnValue(false);
      notifySpy.mockClear();
      copyBtn.click();
      await flushMicrotasks();
      fixture.detectChanges();
      expect(copyBtn.textContent).toContain('Copy Link');
      expect(copyBtn.classList.contains('mj-sched-btn--copied')).toBe(false);
      expect(notifySpy).toHaveBeenCalledWith({
        Message: 'Booking link: http://localhost:4285/book/claire-dubois/test',
        Style: 'info',
      });

      fixture.destroy();
    } finally {
      if (originalClipboard) {
        Object.defineProperty(navigator, 'clipboard', originalClipboard);
      } else {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      }
      if (originalExecCommand) {
        Object.defineProperty(document, 'execCommand', originalExecCommand);
      } else {
        delete (document as unknown as Record<string, unknown>)['execCommand'];
      }
    }
  });

  it('M2: Copy Link preserves Explorer <base href> sub-path when PublicBookingHostUrl is omitted', async () => {
    const existingLink = createMockEventType({
      ID: 'et-subpath',
      ProfileSlug: 'claire-dubois',
      EventSlug: 'test',
    });
    const mock = createMockSchedulingProvider({ EventTypes: [existingLink] });
    const baseEl = document.createElement('base');
    baseEl.setAttribute('href', '/explorer/');
    document.head.appendChild(baseEl);

    try {
      const fixture = RenderComponentFixture(MJInboxSchedulingPanelComponent, {
        inputs: { Provider: mock.Provider, ActiveSubView: 'booking' },
      });
      await flushMicrotasks();
      await flushMicrotasks();
      fixture.detectChanges();

      const builtUrl = fixture.componentInstance.BuildBookingLinkUrl('claire-dubois', 'test');
      expect(builtUrl).toMatch(/\/explorer\/book\/claire-dubois\/test$/);
      fixture.destroy();
    } finally {
      baseEl.remove();
    }
  });
});
