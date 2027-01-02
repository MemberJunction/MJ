import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CompositeKey,
  RunView,
  UserInfo,
  WellKnownUserSource,
  type EntityInfo,
  type IMetadataProvider,
  type RunViewParams,
} from '@memberjunction/core';
import { CalendarEventLinks, CommunicationEngine } from '@memberjunction/communication-engine';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import type {
  MJCalendarAvailabilityAccountEntity,
  MJCalendarEventLinkEntity,
  MJMeetingEntity,
  MJMeetingProviderEntity,
  MJSchedulingBookingEntity,
} from '@memberjunction/core-entities';
import { ClassFactory, MJGlobal, type MJEvent } from '@memberjunction/global';
import { MJMeetProvider } from '@memberjunction/meeting-providers';
import {
  BaseSchedulingBookingCreatedHandler,
  BookingTransactionService,
  CommunicationEngineCalendarDispatchAdapter,
  DispatchSchedulingBookingCancelled,
  DispatchSchedulingBookingCreated,
  ProvisionMJMeetRoomForBooking,
  ResolveActiveProviderOrganizerUser,
  ResolveCommunicationProviderNameForKeyAsync,
  ResolveTrustedMeetBaseUrl,
  SCHEDULING_BOOKING_CANCELLED_EVENT_CODE,
  SCHEDULING_BOOKING_CREATED_EVENT_CODE,
  SCHEDULING_BOOKING_RESCHEDULED_EVENT_CODE,
  SyncBookingCalendarEventLinkOnChange,
  SyncLinkedCoreMeetingOnBookingChange,
  UpsertBookingCalendarEventLink,
  type CalendarDispatchEventRequest,
  type ICalendarDispatchAdapter,
  type SchedulingBookingCancelledEvent,
  type SchedulingBookingCreatedEvent,
  type SchedulingBookingRescheduledEvent,
} from '../scheduling/index.js';

const HOST_USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_HOST_ID = '11111111-2222-4111-8111-111111111111';
const SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000001';
const BOOKING_ENTITY_ID = '22222222-2222-4222-8222-222222222222';
const BOOKING_ID = '33333333-3333-4333-8333-333333333333';
const CORE_MEETING_ID = '44444444-4444-4444-8444-444444444444';
const LINK_ID = '55555555-5555-4555-8555-555555555555';
const EVENT_TYPE_ID = '66666666-6666-4666-8666-666666666666';
const ACCOUNT_ID = '77777777-7777-4777-8777-777777777777';
const HOST_CONNECTED_ACCOUNT_ID = '77777777-7777-4777-8777-000000000099';

function makeUser(
  id: string = HOST_USER_ID,
  name = 'Alex Morgan',
  options: { isActive?: boolean; type?: 'User' | 'Owner' | 'System' } = {},
): UserInfo {
  const u = new UserInfo();
  u.ID = id;
  u.Name = name;
  u.Email = 'alex@example.test';
  u.Type = options.type ?? 'User';
  u.IsActive = options.isActive ?? true;
  return u;
}

function makeAccount(): MJCalendarAvailabilityAccountEntity {
  return {
    ID: ACCOUNT_ID,
    OwnerUserID: HOST_USER_ID,
    UserConnectedAccountID: HOST_CONNECTED_ACCOUNT_ID,
    ProviderKey: 'MSGraph',
    AccountIdentifier: 'alex@example.test',
    CalendarID: 'primary',
    Status: 'Active',
    ConflictCheckOnly: false,
    BlockTentative: true,
    BlockWorkingElsewhere: true,
  } as unknown as MJCalendarAvailabilityAccountEntity;
}

function makeMJMeetProviderEntity(
  isActive = true,
  publicBaseUrl = 'https://meet.example.test',
): MJMeetingProviderEntity {
  return {
    ID: '88888888-8888-4888-8888-888888888888',
    Code: 'MJMeet',
    Name: 'MJ Meet',
    IsActive: isActive,
    MeetingDriverClass: 'MJMeetProvider',
    DefaultConfiguration: JSON.stringify({ publicBaseUrl }),
  } as unknown as MJMeetingProviderEntity;
}

/** Creates an isolated `ClassFactory` for each test so no private storage or global registrations are mutated (L3). */
function useIsolatedClassFactory(): ClassFactory {
  const factory = new ClassFactory();
  vi.spyOn(MJGlobal.Instance, 'ClassFactory', 'get').mockReturnValue(factory);
  return factory;
}

/** Builds a dynamic future ISO-8601 timestamp so reschedule tests never rot past a fixed calendar year (R4-L1). */
function futureIso(daysFromNow: number, hourUtc = 16, minuteUtc = 0): string {
  const dt = new Date(Date.now() + daysFromNow * 24 * 60 * 60 * 1000);
  dt.setUTCHours(hourUtc, minuteUtc, 0, 0);
  return dt.toISOString();
}

describe('Scheduling → CalendarEventLink + MJMeetProvider + Post-Booking Hooks Bridge', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  describe('ResolveTrustedMeetBaseUrl (H1, R2-H6, R2-L1)', () => {
    it('accepts https origins and loopback http, rejects untrusted http and /book paths when no env fallback is set, and falls back to env cleanly', () => {
      vi.stubEnv('MJ_EXPLORER_PUBLIC_URL', '');
      vi.stubEnv('MJ_EXPLORER_BASE_URL', '');
      expect(ResolveTrustedMeetBaseUrl('https://app.example.test/')).toBe('https://app.example.test');
      expect(ResolveTrustedMeetBaseUrl('https://app.example.test/explorer/')).toBe('https://app.example.test/explorer');
      expect(ResolveTrustedMeetBaseUrl('http://localhost:4201/')).toBe('http://localhost:4201');
      expect(ResolveTrustedMeetBaseUrl('https://app.example.test/book')).toBeNull();
      expect(ResolveTrustedMeetBaseUrl('https://app.example.test/book/host/event')).toBeNull();
      expect(ResolveTrustedMeetBaseUrl('http://evil.example.test/book')).toBeNull();
      expect(ResolveTrustedMeetBaseUrl('javascript:alert(1)')).toBeNull();

      vi.stubEnv('MJ_EXPLORER_PUBLIC_URL', 'https://env-explorer.example.test/');
      expect(ResolveTrustedMeetBaseUrl('http://evil.example.test')).toBe('https://env-explorer.example.test');
    });

    it('refuses MJMeet room provisioning when no trusted absolute base URL is configured (R2-H6)', async () => {
      vi.stubEnv('MJ_EXPLORER_PUBLIC_URL', '');
      vi.stubEnv('MJ_EXPLORER_BASE_URL', '');
      const createMeetingSpy = vi.spyOn(MJMeetProvider.prototype, 'CreateMeeting');
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Users') {
            return { Success: true, Results: [{ ID: HOST_USER_ID, Name: 'Alex', Email: 'alex@example.test', Type: 'User', IsActive: true }] };
          }
          if (params.EntityName === 'MJ: User Roles') {
            return { Success: true, Results: [{ RoleID: 'r1', Role: 'UI' }] };
          }
          if (params.EntityName === 'MJ: Meeting Providers') {
            return { Success: true, Results: [makeMJMeetProviderEntity(true, 'http://untrusted.example.test/book')] };
          }
          return { Success: true, Results: [] };
        }),
      } as unknown as RunView);

      const res = await ProvisionMJMeetRoomForBooking({
        BookingID: BOOKING_ID,
        OrganizerUserID: HOST_USER_ID,
        Title: 'No Absolute Base',
        StartsAt: new Date('2027-02-01T15:00:00.000Z'),
        EndsAt: new Date('2027-02-01T15:30:00.000Z'),
        TimeZone: 'UTC',
        ContextUser: makeUser(),
        Provider: { EntityByName: () => undefined } as unknown as IMetadataProvider,
      });
      expect(res.Success).toBe(false);
      expect(res.ErrorMessage).toContain('trusted absolute public Meet base URL');
      expect(createMeetingSpy).not.toHaveBeenCalled();
    });
  });

  describe('CommunicationEngineCalendarDispatchAdapter.CreateHostOnlyEvent (LocationMode = MJMeet)', () => {
    it('provisions a real MJ: Meetings room via provider-scoped MJMeet config, honors Origin policy (M1), embeds exact JoinUrl (H1), and cancels room if calendar CreateEvent throws (H6)', async () => {
      const hostUser = makeUser();
      const createEventSpy = vi.fn(
        async (_args: { Event: { IsOnlineMeeting?: boolean; Location?: string; Body?: string } }) => ({
          Success: true,
          Event: {
            ExternalEventID: 'graph-evt-101',
            ICalUID: 'ical-uid-101@outlook.com',
            OnlineMeetingUrl: null,
          },
        }),
      );

      vi.spyOn(CommunicationEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
      vi.spyOn(CommunicationEngine.Instance, 'Providers', 'get').mockReturnValue([
        { ID: 'comm-prov-1', Name: 'MS Graph', Status: 'Active', MessageTypes: [] },
      ] as never);
      vi.spyOn(CommunicationEngine.Instance, 'GetProvider').mockReturnValue({
        getSupportedOperations: () => ['CreateEvent', 'UpdateEvent', 'CancelEvent', 'GetEvents'],
        CreateEvent: createEventSpy,
      } as never);
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: HOST_CONNECTED_ACCOUNT_ID,
        AccessToken: 'delegated-token-host',
        ExternalEmail: 'alex@example.test',
        ProviderCode: 'microsoft365',
      } as never);

      const mjMeetEntity = makeMJMeetProviderEntity(true, 'https://meet.example.test');
      const runViewSpy = vi.fn(async (params: RunViewParams) => {
        if (params.EntityName === 'MJ: Users') {
          return {
            Success: true,
            Results: [{ ID: HOST_USER_ID, Name: 'Alex Morgan', Email: 'alex@example.test', Type: 'User', IsActive: true }],
          };
        }
        if (params.EntityName === 'MJ: Meeting Providers') {
          return { Success: true, Results: [mjMeetEntity] };
        }
        if (params.EntityName === 'MJ: Meetings') {
          return {
            Success: true,
            Results: [
              {
                AccessPolicy: 'Open',
                WaitingRoomEnabled: true,
                JoinCode: 'ZXCV234567',
                SourceEntityID: BOOKING_ENTITY_ID,
                SourceRecordID: BOOKING_ID,
              },
            ],
          };
        }
        if (params.EntityName === 'MJ: Communication Providers') {
          return { Success: true, Results: [{ ID: 'comm-prov-1', Name: 'MS Graph', Status: 'Active' }] };
        }
        return { Success: true, Results: [] };
      });
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: runViewSpy,
      } as unknown as RunView);

      const createMeetingSpy = vi.spyOn(MJMeetProvider.prototype, 'CreateMeeting').mockResolvedValue({
        JoinURL: 'https://meet.example.test/meet/ZXCV234567',
        ProviderMeetingID: CORE_MEETING_ID,
        DialInDetails: null,
        StartURL: 'https://meet.example.test/meet/ZXCV234567',
        MeetingProviderID: mjMeetEntity.ID,
        CredentialMode: 'Native',
        HostEmail: hostUser.Email,
      });

      const provider = {
        EntityByName: (name: string) =>
          name === 'MJ: Scheduling Bookings' ? ({ ID: BOOKING_ENTITY_ID, Name: name } as unknown as EntityInfo) : undefined,
      } as unknown as IMetadataProvider;

      const adapter = new CommunicationEngineCalendarDispatchAdapter(provider);
      const result = await adapter.CreateHostOnlyEvent({
        Account: makeAccount(),
        Title: 'Discovery Call — Jane Doe',
        StartAt: new Date('2027-02-01T15:00:00.000Z'),
        EndAt: new Date('2027-02-01T15:30:00.000Z'),
        TimeZone: 'America/Chicago',
        OperationKey: 'op-mjmeet-1',
        LocationMode: 'MJMeet',
        Origin: 'PublicBooking',
        Attendees: [],
        BookingID: BOOKING_ID,
        OrganizerUserID: HOST_USER_ID,
        Provider: provider,
        ContextUser: hostUser,
      });

      expect(createMeetingSpy).toHaveBeenCalledTimes(1);
      const meetInput = createMeetingSpy.mock.calls[0]![1];
      expect(meetInput.SourceEntityID).toBe(BOOKING_ENTITY_ID);
      expect(meetInput.SourceRecordID).toBe(BOOKING_ID);
      expect(meetInput.AccessPolicy).toBe('Open');
      expect(meetInput.WaitingRoomEnabled).toBe(true);

      expect(createEventSpy).toHaveBeenCalledTimes(1);
      const calEvent = createEventSpy.mock.calls[0]![0].Event;
      expect(calEvent.IsOnlineMeeting).toBe(false);
      expect(calEvent.Location).toBe('https://meet.example.test/meet/ZXCV234567');
      expect(calEvent.Location).not.toContain('/book/');
      expect(calEvent.Body).toContain('https://meet.example.test/meet/ZXCV234567');

      expect(result).toEqual({
        ExternalEventID: 'graph-evt-101',
        ExternalEventCreated: true,
        ICalUID: 'ical-uid-101@outlook.com',
        ConferenceURL: 'https://meet.example.test/meet/ZXCV234567',
        ConferenceStatus: 'Provisioned',
        CoreMeetingID: CORE_MEETING_ID,
        CommunicationProviderName: 'MS Graph',
      });

      // M1: Internal direct booking (Origin = AgentAction) does NOT force AccessPolicy='Open'
      await adapter.CreateHostOnlyEvent({
        Account: makeAccount(),
        Title: 'Internal Direct Sync',
        StartAt: new Date('2027-02-01T16:00:00.000Z'),
        EndAt: new Date('2027-02-01T16:30:00.000Z'),
        TimeZone: 'America/Chicago',
        OperationKey: 'op-mjmeet-internal',
        LocationMode: 'MJMeet',
        Origin: 'AgentAction',
        Attendees: [],
        BookingID: BOOKING_ID,
        OrganizerUserID: HOST_USER_ID,
        Provider: provider,
        ContextUser: hostUser,
      });
      const internalMeetInput = createMeetingSpy.mock.calls[1]![1];
      expect(internalMeetInput.AccessPolicy).toBeNull();
      expect(internalMeetInput.WaitingRoomEnabled).toBeNull();
    });

    it('cancels newly provisioned MJMeet room when external calendar CreateEvent fails (H6)', async () => {
      const hostUser = makeUser();
      const roomSave = vi.fn(async () => true);
      const roomRecord = {
        ID: CORE_MEETING_ID,
        HostUserID: HOST_USER_ID,
        SourceEntityID: BOOKING_ENTITY_ID,
        SourceRecordID: BOOKING_ID,
        Status: 'Scheduled',
        Load: vi.fn(async () => true),
        Save: roomSave,
      } as unknown as MJMeetingEntity;

      vi.spyOn(CommunicationEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
      vi.spyOn(CommunicationEngine.Instance, 'Providers', 'get').mockReturnValue([
        { ID: 'comm-prov-1', Name: 'MS Graph', Status: 'Active', MessageTypes: [] },
      ] as never);
      vi.spyOn(CommunicationEngine.Instance, 'GetProvider').mockReturnValue({
        getSupportedOperations: () => ['CreateEvent', 'UpdateEvent', 'CancelEvent', 'GetEvents'],
        CreateEvent: vi.fn(async () => {
          throw new Error('Graph API 503');
        }),
      } as never);
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: HOST_CONNECTED_ACCOUNT_ID,
        AccessToken: 'delegated-token-host',
        ExternalEmail: 'alex@example.test',
        ProviderCode: 'microsoft365',
      } as never);

      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Users') {
            return {
              Success: true,
              Results: [{ ID: HOST_USER_ID, Name: 'Alex Morgan', Email: 'alex@example.test', Type: 'User', IsActive: true }],
            };
          }
          if (params.EntityName === 'MJ: Meeting Providers') {
            return { Success: true, Results: [makeMJMeetProviderEntity(true)] };
          }
          if (params.EntityName === 'MJ: Meetings') {
            return {
              Success: true,
              Results: [{ JoinCode: 'ORPHAN1234', SourceEntityID: BOOKING_ENTITY_ID, SourceRecordID: BOOKING_ID }],
            };
          }
          if (params.EntityName === 'MJ: Communication Providers') {
            return { Success: true, Results: [{ ID: 'comm-prov-1', Name: 'MS Graph', Status: 'Active' }] };
          }
          return { Success: true, Results: [] };
        }),
      } as unknown as RunView);

      vi.spyOn(MJMeetProvider.prototype, 'CreateMeeting').mockResolvedValue({
        JoinURL: 'https://meet.example.test/meet/ORPHAN1234',
        ProviderMeetingID: CORE_MEETING_ID,
        DialInDetails: null,
        StartURL: 'https://meet.example.test/meet/ORPHAN1234',
        MeetingProviderID: '88888888-8888-4888-8888-888888888888',
        CredentialMode: 'Native',
        HostEmail: hostUser.Email,
      });

      const provider = {
        EntityByName: (name: string) =>
          name === 'MJ: Scheduling Bookings' ? ({ ID: BOOKING_ENTITY_ID, Name: name } as unknown as EntityInfo) : undefined,
        GetEntityObject: vi.fn(async () => roomRecord),
      } as unknown as IMetadataProvider;

      const adapter = new CommunicationEngineCalendarDispatchAdapter(provider);
      await expect(
        adapter.CreateHostOnlyEvent({
          Account: makeAccount(),
          Title: 'Failing Calendar Booking',
          StartAt: new Date('2027-02-01T15:00:00.000Z'),
          EndAt: new Date('2027-02-01T15:30:00.000Z'),
          TimeZone: 'UTC',
          OperationKey: 'op-fail-cal',
          LocationMode: 'MJMeet',
          Attendees: [],
          BookingID: BOOKING_ID,
          OrganizerUserID: HOST_USER_ID,
          Provider: provider,
          ContextUser: hostUser,
        }),
      ).rejects.toThrow('Graph API 503');

      expect(roomRecord.Status).toBe('Cancelled');
      expect(roomSave).toHaveBeenCalledTimes(1);
    });

    it('resolves calendar provider BEFORE allocating MJMeet room so provider-discovery errors never orphan a room (R2-H3)', async () => {
      const createMeetingSpy = vi.spyOn(MJMeetProvider.prototype, 'CreateMeeting');
      vi.spyOn(CommunicationEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Communication Providers') {
            throw new Error('Provider table unavailable');
          }
          return { Success: true, Results: [] };
        }),
      } as unknown as RunView);

      const provider = { EntityByName: () => undefined } as unknown as IMetadataProvider;
      const adapter = new CommunicationEngineCalendarDispatchAdapter(provider);
      await expect(
        adapter.CreateHostOnlyEvent({
          Account: makeAccount(),
          Title: 'Provider Discovery Failure',
          StartAt: new Date('2027-02-01T15:00:00.000Z'),
          EndAt: new Date('2027-02-01T15:30:00.000Z'),
          TimeZone: 'UTC',
          OperationKey: 'op-disc-fail',
          LocationMode: 'MJMeet',
          Attendees: [],
          BookingID: BOOKING_ID,
          OrganizerUserID: HOST_USER_ID,
          Provider: provider,
          ContextUser: makeUser(),
        }),
      ).rejects.toThrow('Provider table unavailable');

      expect(createMeetingSpy).not.toHaveBeenCalled();
    });
  });

  describe('Provider & Principal Isolation (H2, H4, H5)', () => {
    it('fails closed when organizer cannot be resolved or is inactive, NEVER substituting system principal (H2)', async () => {
      const systemUser = makeUser(SYSTEM_USER_ID, 'System Admin', { type: 'System' });
      const createMeetingSpy = vi.spyOn(MJMeetProvider.prototype, 'CreateMeeting');

      // 1. Missing organizer row in MJ: Users
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Meeting Providers') {
            return { Success: true, Results: [makeMJMeetProviderEntity(true)] };
          }
          return { Success: true, Results: [] };
        }),
      } as unknown as RunView);

      const missingRes = await ProvisionMJMeetRoomForBooking({
        BookingID: BOOKING_ID,
        OrganizerUserID: HOST_USER_ID,
        Title: 'Missing Organizer',
        StartsAt: new Date('2027-02-01T15:00:00.000Z'),
        EndsAt: new Date('2027-02-01T15:30:00.000Z'),
        TimeZone: 'UTC',
        ContextUser: systemUser,
        Provider: { EntityByName: () => undefined } as unknown as IMetadataProvider,
      });
      expect(missingRes.Success).toBe(false);
      expect(missingRes.CoreMeetingID).toBeNull();
      expect(createMeetingSpy).not.toHaveBeenCalled();

      // 2. Inactive organizer row in MJ: Users
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Users') {
            return {
              Success: true,
              Results: [{ ID: HOST_USER_ID, Name: 'Inactive Host', Email: 'inactive@example.test', Type: 'User', IsActive: false }],
            };
          }
          if (params.EntityName === 'MJ: Meeting Providers') {
            return { Success: true, Results: [makeMJMeetProviderEntity(true)] };
          }
          return { Success: true, Results: [] };
        }),
      } as unknown as RunView);

      const inactiveRes = await ProvisionMJMeetRoomForBooking({
        BookingID: BOOKING_ID,
        OrganizerUserID: HOST_USER_ID,
        Title: 'Inactive Organizer',
        StartsAt: new Date('2027-02-01T15:00:00.000Z'),
        EndsAt: new Date('2027-02-01T15:30:00.000Z'),
        TimeZone: 'UTC',
        ContextUser: systemUser,
        Provider: { EntityByName: () => undefined } as unknown as IMetadataProvider,
      });
      expect(inactiveRes.Success).toBe(false);
      expect(createMeetingSpy).not.toHaveBeenCalled();
    });

    it('isolates MJMeet provider configuration across two distinct metadata providers (H4)', async () => {
      const hostUser = makeUser();
      const providerA = { EntityByName: () => undefined } as unknown as IMetadataProvider;
      const providerB = { EntityByName: () => undefined } as unknown as IMetadataProvider;

      const entityA = makeMJMeetProviderEntity(true, 'https://tenant-a.example.test');
      const entityB = makeMJMeetProviderEntity(false, 'https://tenant-b.example.test');

      vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation((p) => ({
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Users') {
            return {
              Success: true,
              Results: [{ ID: HOST_USER_ID, Name: 'Alex Morgan', Email: 'alex@example.test', Type: 'User', IsActive: true }],
            };
          }
          if (params.EntityName === 'MJ: Meeting Providers') {
            return { Success: true, Results: p === providerA ? [entityA] : [entityB] };
          }
          if (params.EntityName === 'MJ: Meetings') {
            return { Success: true, Results: [{ JoinCode: 'TENANTA123', SourceEntityID: null, SourceRecordID: null }] };
          }
          return { Success: true, Results: [] };
        }),
      }) as unknown as RunView);

      const createMeetingSpy = vi.spyOn(MJMeetProvider.prototype, 'CreateMeeting').mockImplementation(async (provEntity) => ({
        JoinURL: `${JSON.parse(provEntity.DefaultConfiguration ?? '{}').publicBaseUrl}/meet/TENANTA123`,
        ProviderMeetingID: CORE_MEETING_ID,
        DialInDetails: null,
        StartURL: null,
        MeetingProviderID: provEntity.ID,
        CredentialMode: 'Native',
        HostEmail: hostUser.Email,
      }));

      const resA = await ProvisionMJMeetRoomForBooking({
        BookingID: BOOKING_ID,
        OrganizerUserID: HOST_USER_ID,
        Title: 'Tenant A Room',
        StartsAt: new Date('2027-02-01T15:00:00.000Z'),
        EndsAt: new Date('2027-02-01T15:30:00.000Z'),
        TimeZone: 'UTC',
        ContextUser: hostUser,
        Provider: providerA,
      });
      expect(resA.Success).toBe(true);
      expect(resA.JoinUrl).toBe('https://tenant-a.example.test/meet/TENANTA123');

      const resB = await ProvisionMJMeetRoomForBooking({
        BookingID: BOOKING_ID,
        OrganizerUserID: HOST_USER_ID,
        Title: 'Tenant B Inactive Room',
        StartsAt: new Date('2027-02-01T15:00:00.000Z'),
        EndsAt: new Date('2027-02-01T15:30:00.000Z'),
        TimeZone: 'UTC',
        ContextUser: hostUser,
        Provider: providerB,
      });
      expect(resB.Success).toBe(false);
      expect(createMeetingSpy).toHaveBeenCalledTimes(1);
    });

    it('refuses to mutate a Core room owned by a different host or with ambiguous provenance (H5)', async () => {
      const foreignSave = vi.fn(async () => true);
      const foreignRoom = {
        ID: 'foreign-room-1',
        HostUserID: OTHER_HOST_ID,
        JoinCode: 'ABCD234567',
        Status: 'Scheduled',
        Save: foreignSave,
      } as unknown as MJMeetingEntity;

      const provider = {
        EntityByName: (name: string) =>
          name === 'MJ: Scheduling Bookings' ? ({ ID: BOOKING_ENTITY_ID, Name: name } as unknown as EntityInfo) : undefined,
      } as unknown as IMetadataProvider;

      // 1. Returned room belongs to a different host -> refused
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => ({ Success: true, Results: [foreignRoom] })),
      } as unknown as RunView);

      const okForeign = await SyncLinkedCoreMeetingOnBookingChange({
        BookingID: BOOKING_ID,
        OrganizerUserID: HOST_USER_ID,
        ExpectedConferenceURL: 'https://meet.example.test/meet/ABCD234567',
        Operation: 'Cancel',
        ContextUser: makeUser(),
        Provider: provider,
      });
      expect(okForeign).toBe(false);
      expect(foreignSave).not.toHaveBeenCalled();

      // 2. Ambiguous provenance (2 matching rooms) -> refused (fail closed)
      const dupSave = vi.fn(async () => true);
      const dupRoomA = { ID: 'dup-a', HostUserID: HOST_USER_ID, JoinCode: 'ABCD234567', Status: 'Scheduled', Save: dupSave };
      const dupRoomB = { ID: 'dup-b', HostUserID: HOST_USER_ID, JoinCode: 'ABCD234567', Status: 'Scheduled', Save: dupSave };
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => ({ Success: true, Results: [dupRoomA, dupRoomB] })),
      } as unknown as RunView);

      const okAmbiguous = await SyncLinkedCoreMeetingOnBookingChange({
        BookingID: BOOKING_ID,
        OrganizerUserID: HOST_USER_ID,
        ExpectedConferenceURL: 'https://meet.example.test/meet/ABCD234567',
        Operation: 'Cancel',
        ContextUser: makeUser(),
        Provider: provider,
      });
      expect(okAmbiguous).toBe(false);
      expect(dupSave).not.toHaveBeenCalled();
    });

    it('fails closed on role lookup failure (R2-H4) and does not bleed global CommunicationEngine providers across connections (R2-H5)', async () => {
      // R2-H4: Role lookup returns Success=false -> ResolveActiveProviderOrganizerUser MUST return null
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Users') {
            return { Success: true, Results: [{ ID: HOST_USER_ID, Name: 'Alex', Email: 'alex@example.test', Type: 'User', IsActive: true }] };
          }
          if (params.EntityName === 'MJ: User Roles') {
            return { Success: false, Results: [], ErrorMessage: 'Role table denied' };
          }
          return { Success: true, Results: [] };
        }),
      } as unknown as RunView);

      const resolvedUser = await ResolveActiveProviderOrganizerUser(
        HOST_USER_ID,
        makeUser(),
        makeUser(),
        { EntityByName: () => undefined } as unknown as IMetadataProvider,
      );
      expect(resolvedUser).toBeNull();

      // R2-H5: Global CommunicationEngine has 'MS Graph' loaded, but providerB has ZERO active rows -> returns null
      vi.spyOn(CommunicationEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
      vi.spyOn(CommunicationEngine.Instance, 'Providers', 'get').mockReturnValue([
        { ID: 'comm-global-1', Name: 'MS Graph', Status: 'Active', MessageTypes: [] },
      ] as never);
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => ({ Success: true, Results: [] })),
      } as unknown as RunView);

      const provBName = await ResolveCommunicationProviderNameForKeyAsync(
        'MSGraph',
        { EntityByName: () => undefined } as unknown as IMetadataProvider,
        makeUser(),
      );
      expect(provBName).toBeNull();
    });
  });

  describe('UpsertBookingCalendarEventLink & SyncBookingCalendarEventLinkOnChange (M2, M4)', () => {
    it('writes MJ: Calendar Event Links with canonical ICalUID for genuine external events and refuses synthetic mj-pending-* events (M2)', async () => {
      const linkSave = vi.fn(async () => true);
      const fakeLink = {
        ID: LINK_ID,
        ICalUID: 'ical-canonical-99@outlook.com',
        LastSyncedAt: new Date(),
        Save: linkSave,
      } as unknown as MJCalendarEventLinkEntity;

      const attachSpy = vi.spyOn(CalendarEventLinks.prototype, 'AttachExistingEvent').mockResolvedValue({
        Success: true,
        Link: fakeLink,
      });

      const pendingLinkID = await UpsertBookingCalendarEventLink({
        BookingID: BOOKING_ID,
        Account: makeAccount(),
        CommunicationProviderName: 'MS Graph',
        ExternalEventID: 'mj-pending-abc123',
        ExternalEventCreated: false,
        ICalUID: 'pending@memberjunction.org',
        ContextUser: makeUser(),
        Provider: {} as IMetadataProvider,
      });
      expect(pendingLinkID).toBeNull();
      expect(attachSpy).not.toHaveBeenCalled();

      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Communication Providers') {
            return { Success: true, Results: [{ ID: 'comm-prov-1', Name: 'MS Graph', Status: 'Active' }] };
          }
          return { Success: true, Results: [] };
        }),
      } as unknown as RunView);
      vi.spyOn(CommunicationEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
      vi.spyOn(CommunicationEngine.Instance, 'Providers', 'get').mockReturnValue([
        { ID: 'comm-prov-1', Name: 'MS Graph', Status: 'Active', MessageTypes: [] },
      ] as never);

      const linkID = await UpsertBookingCalendarEventLink({
        BookingID: BOOKING_ID,
        Account: makeAccount(),
        CommunicationProviderName: 'MS Graph',
        ExternalEventID: 'graph-evt-99',
        ExternalEventCreated: true,
        ICalUID: 'ical-canonical-99@outlook.com',
        ContextUser: makeUser(),
        Provider: { EntityByName: () => undefined } as unknown as IMetadataProvider,
      });

      expect(linkID).toBe(LINK_ID);
      expect(attachSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          ProviderName: 'MS Graph',
          ExternalEventID: 'graph-evt-99',
          ICalUID: 'ical-canonical-99@outlook.com',
          EntityName: 'MJ: Scheduling Bookings',
          VerifyWithProvider: false,
        }),
        expect.any(UserInfo),
      );
      const passedKey = attachSpy.mock.calls[0]![0].RecordKey as CompositeKey;
      expect(passedKey.ToCompactURLSegment()).toBe(BOOKING_ID);
    });

    it('marks active MJ: Calendar Event Links Cancelled and returns null when Save() fails (M4)', async () => {
      const linkSave = vi.fn(async () => true);
      const activeLink = {
        ID: LINK_ID,
        Status: 'Active',
        LastSyncedAt: null as Date | null,
        Save: linkSave,
      } as unknown as MJCalendarEventLinkEntity;

      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => ({ Success: true, Results: [activeLink] })),
      } as unknown as RunView);

      const provider = {
        EntityByName: (name: string) =>
          name === 'MJ: Scheduling Bookings' ? ({ ID: BOOKING_ENTITY_ID, Name: name } as unknown as EntityInfo) : undefined,
      } as unknown as IMetadataProvider;

      const cancelledID = await SyncBookingCalendarEventLinkOnChange({
        BookingID: BOOKING_ID,
        Operation: 'Cancel',
        ContextUser: makeUser(),
        Provider: provider,
      });

      expect(cancelledID).toBe(LINK_ID);
      expect(activeLink.Status).toBe('Cancelled');
      expect(activeLink.LastSyncedAt).toBeInstanceOf(Date);
      expect(linkSave).toHaveBeenCalledTimes(1);

      // Failed save returns null instead of claiming link was updated
      linkSave.mockResolvedValueOnce(false);
      const failedID = await SyncBookingCalendarEventLinkOnChange({
        BookingID: BOOKING_ID,
        Operation: 'Cancel',
        ContextUser: makeUser(),
        Provider: provider,
      });
      expect(failedID).toBeNull();

      // R2-M4: Ambiguous active links (>1 row) fail closed without modifying either link
      const saveA = vi.fn(async () => true);
      const saveB = vi.fn(async () => true);
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => ({
          Success: true,
          Results: [
            { ID: 'link-a', Status: 'Active', Save: saveA },
            { ID: 'link-b', Status: 'Active', Save: saveB },
          ],
        })),
      } as unknown as RunView);
      const ambigID = await SyncBookingCalendarEventLinkOnChange({
        BookingID: BOOKING_ID,
        Operation: 'Cancel',
        ContextUser: makeUser(),
        Provider: provider,
      });
      expect(ambigID).toBeNull();
      expect(saveA).not.toHaveBeenCalled();
      expect(saveB).not.toHaveBeenCalled();

      // R2-M3: Provider-name resolution throwing inside UpsertBookingCalendarEventLink is caught cleanly
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => {
          throw new Error('Comm provider DB offline');
        }),
      } as unknown as RunView);
      const safeNull = await UpsertBookingCalendarEventLink({
        BookingID: BOOKING_ID,
        Account: makeAccount(),
        ExternalEventID: 'graph-evt-99',
        ExternalEventCreated: true,
        ICalUID: 'ical-99@outlook.com',
        ContextUser: makeUser(),
        Provider: provider,
      });
      expect(safeNull).toBeNull();
    });
  });

  describe('Post-Booking Hooks & BookingTransactionService End-to-End (H3, H7, H8, M4, M5, M6, L2)', () => {
    it('publishes minimal PII-free non-replayable MJGlobal notice (H3), runs handlers in priority order with bounded timeout (M6), and only counts implemented optional hooks (L2)', async () => {
      const factory = useIsolatedClassFactory();
      const callOrder: string[] = [];
      const globalEvents: MJEvent[] = [];
      const sub = MJGlobal.Instance.GetEventListener(false).subscribe((ev) => {
        if (ev.eventCode === SCHEDULING_BOOKING_CREATED_EVENT_CODE) {
          globalEvents.push(ev);
        }
      });

      // Verify all scheduling event codes are excluded from 30s replay buffer (H3)
      expect(MJGlobal.NonReplayableEventCodes.has(SCHEDULING_BOOKING_CREATED_EVENT_CODE)).toBe(true);
      expect(MJGlobal.NonReplayableEventCodes.has(SCHEDULING_BOOKING_RESCHEDULED_EVENT_CODE)).toBe(true);
      expect(MJGlobal.NonReplayableEventCodes.has(SCHEDULING_BOOKING_CANCELLED_EVENT_CODE)).toBe(true);

      class LowPriorityHandler extends BaseSchedulingBookingCreatedHandler {
        public override async OnBookingCreated(ev: SchedulingBookingCreatedEvent): Promise<void> {
          callOrder.push(`low:${ev.BookingID}:${ev.Title}:${ev.StartsAt.toISOString()}`);
        }
      }
      class FailingMiddleHandler extends BaseSchedulingBookingCreatedHandler {
        public override async OnBookingCreated(): Promise<void> {
          callOrder.push('fail');
          throw new Error('Downstream handler simulated failure');
        }
      }
      class HungTimeoutHandler extends BaseSchedulingBookingCreatedHandler {
        public override async OnBookingCreated(): Promise<void> {
          callOrder.push('hung');
          await new Promise<void>(() => undefined); // never settles
        }
      }
      class HighPriorityHandler extends BaseSchedulingBookingCreatedHandler {
        public override async OnBookingCreated(ev: SchedulingBookingCreatedEvent): Promise<void> {
          callOrder.push(`high:${ev.CoreMeetingID}`);
          // R2-M13: Attempt to mutate event fields & Date — must NOT affect later handlers or caller!
          ev.Title = 'MUTATED_BY_HIGH';
          ev.StartsAt.setUTCFullYear(2099);
        }
      }
      factory.Register(BaseSchedulingBookingCreatedHandler, LowPriorityHandler, 'LowPriorityHandler', 10);
      factory.Register(BaseSchedulingBookingCreatedHandler, FailingMiddleHandler, 'FailingMiddleHandler', 50);
      factory.Register(BaseSchedulingBookingCreatedHandler, HungTimeoutHandler, 'HungTimeoutHandler', 75);
      factory.Register(BaseSchedulingBookingCreatedHandler, HighPriorityHandler, 'HighPriorityHandler', 100);

      const payload: SchedulingBookingCreatedEvent = {
        BookingID: BOOKING_ID,
        EventTypeID: EVENT_TYPE_ID,
        ICalUID: 'ical-hook-1@memberjunction.org',
        ExternalEventID: 'ext-hook-1',
        CoreMeetingID: CORE_MEETING_ID,
        CalendarEventLinkID: LINK_ID,
        OrganizerUserID: HOST_USER_ID,
        AssignedHostUserIDs: [HOST_USER_ID],
        Title: 'Executive Discovery',
        StartsAt: new Date('2027-02-01T15:00:00.000Z'),
        EndsAt: new Date('2027-02-01T15:30:00.000Z'),
        TimeZone: 'America/Chicago',
        LocationMode: 'MJMeet',
        Attendees: [{ Email: 'jane@acme.example', Name: 'Jane Doe' }],
        JoinUrl: 'https://meet.example.test/meet/ZXCV234567',
        Origin: 'PublicBooking',
        Revision: 1,
      };

      try {
        const result = await DispatchSchedulingBookingCreated(payload, makeUser(), {} as IMetadataProvider, {
          HandlerTimeoutMs: 30,
        });
        expect(callOrder).toEqual([
          `high:${CORE_MEETING_ID}`,
          'hung',
          'fail',
          `low:${BOOKING_ID}:Executive Discovery:2027-02-01T15:00:00.000Z`,
        ]);
        expect(payload.StartsAt.toISOString()).toBe('2027-02-01T15:00:00.000Z');
        expect(result.HandledCount).toBe(2);
        expect(result.Errors).toHaveLength(2);
        expect(result.Errors.some((e) => e.includes('timed out'))).toBe(true);
        expect(result.Errors.some((e) => e.includes('Downstream handler simulated failure'))).toBe(true);

        // H3 & R2-M1: Global event payload MUST match exact internal-ID-only allowlist!
        expect(globalEvents).toHaveLength(1);
        expect(Object.keys(globalEvents[0]!.args as Record<string, unknown>).sort()).toEqual([
          'BookingID',
          'CalendarEventLinkID',
          'CoreMeetingID',
          'EventTypeID',
          'OrganizerUserID',
          'Revision',
        ]);
        expect(globalEvents[0]!.args).not.toHaveProperty('Attendees');
        expect(globalEvents[0]!.args).not.toHaveProperty('JoinUrl');
        expect(globalEvents[0]!.args).not.toHaveProperty('Title');
        expect(globalEvents[0]!.args).not.toHaveProperty('ExternalEventID');
        expect(globalEvents[0]!.args).not.toHaveProperty('ICalUID');
        expect(globalEvents[0]!.args).not.toHaveProperty('Origin');

        // L2: None of the handlers implement OnBookingCancelled -> HandledCount MUST be 0
        const cancelResult = await DispatchSchedulingBookingCancelled(
          {
            BookingID: BOOKING_ID,
            ICalUID: 'ical-hook-1@memberjunction.org',
            ExternalEventID: 'ext-hook-1',
            CalendarEventLinkID: LINK_ID,
            OrganizerUserID: HOST_USER_ID,
            Revision: 2,
            Reason: 'Test',
          },
          makeUser(),
          {} as IMetadataProvider,
        );
        expect(cancelResult.HandledCount).toBe(0);
      } finally {
        sub.unsubscribe();
      }
    });

    it('BookingTransactionService.DispatchDirectBooking writes CalendarEventLink, links CoreMeetingID, fires BookingCreated hook, and replays idempotently before live free/busy (M5)', async () => {
      const factory = useIsolatedClassFactory();
      const receivedEvents: SchedulingBookingCreatedEvent[] = [];

      class CaptureBookingHook extends BaseSchedulingBookingCreatedHandler {
        public override async OnBookingCreated(ev: SchedulingBookingCreatedEvent): Promise<void> {
          receivedEvents.push(ev);
        }
      }
      factory.Register(BaseSchedulingBookingCreatedHandler, CaptureBookingHook, 'CaptureBookingHook', 100);

      const attachSpy = vi.spyOn(CalendarEventLinks.prototype, 'AttachExistingEvent').mockResolvedValue({
        Success: true,
        Link: { ID: LINK_ID, ICalUID: 'ical-direct-1@memberjunction.org', Save: vi.fn(async () => true) } as unknown as MJCalendarEventLinkEntity,
      });

      const coreMeetingRecord = {
        ID: CORE_MEETING_ID,
        HostUserID: HOST_USER_ID,
        SourceEntityID: null as string | null,
        SourceRecordID: null as string | null,
        Load: vi.fn(async () => true),
        Save: vi.fn(async () => true),
      } as unknown as MJMeetingEntity;

      let committedBookingSaved = false;
      const bookingRecord: Record<string, unknown> = {
        ID: BOOKING_ID,
        Status: 'Confirmed',
        Revision: 1,
        OrganizerUserID: HOST_USER_ID,
        AssignedHostUserIDsJSON: JSON.stringify([HOST_USER_ID]),
        Title: 'MJ Meet Discovery',
        StartAt: new Date('2027-02-01T16:00:00.000Z'),
        EndAt: new Date('2027-02-01T16:30:00.000Z'),
        AnchorTimeZone: 'America/Chicago',
        InviteeName: 'Jane Doe',
        InviteeEmail: 'jane@acme.example',
        Origin: 'AgentAction',
        ExternalEventID: 'ext-direct-1',
        ICalUID: 'ical-direct-1@memberjunction.org',
        ConferenceURL: 'https://meet.example.test/meet/DIRECT1234',
        ConferenceStatus: 'Provisioned',
        Load: vi.fn(async () => true),
        Save: vi.fn(async () => {
          committedBookingSaved = true;
          return true;
        }),
      };

      const account = makeAccount();
      const mockProvider = {
        EntityByName: (name: string) =>
          name === 'MJ: Scheduling Bookings' ? ({ ID: BOOKING_ENTITY_ID, Name: name } as unknown as EntityInfo) : undefined,
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Users') {
            return { Success: true, Results: [{ ID: HOST_USER_ID, Name: 'Alex Morgan', Email: 'alex@example.test', Type: 'User', IsActive: true }] };
          }
          if (params.EntityName === 'MJ: User Roles') {
            return { Success: true, Results: [{ RoleID: 'r1', Role: 'UI' }] };
          }
          if (params.EntityName === 'MJ: Calendar Availability Accounts') {
            return { Success: true, Results: [account] };
          }
          if (params.EntityName === 'MJ: Meetings' && committedBookingSaved) {
            return { Success: true, Results: [{ ...coreMeetingRecord, JoinCode: 'DIRECT1234' }] };
          }
          if (params.EntityName === 'MJ: Scheduling Bookings' && committedBookingSaved && typeof params.ExtraFilter === 'string') {
            if (params.ExtraFilter.includes('OperationKey=')) {
              return { Success: true, Results: [bookingRecord] };
            }
            if (params.ExtraFilter.includes(`ID='${BOOKING_ID}'`)) {
              return { Success: true, Results: [{ Status: 'Confirmed', Revision: 1 }] };
            }
          }
          if (params.EntityName === 'MJ: Calendar Event Links' && committedBookingSaved) {
            return { Success: true, Results: [{ ID: LINK_ID }] };
          }
          return { Success: true, Results: [] };
        }),
        GetEntityObject: vi.fn(async (entityName: string) => {
          if (entityName === 'MJ: Meetings') {
            return coreMeetingRecord;
          }
          return bookingRecord;
        }),
      } as unknown as IMetadataProvider;

      const verifyFreeBusySpy = vi.fn(async (): Promise<{ Free: boolean; Reason?: string }> => ({ Free: true }));
      const adapter: ICalendarDispatchAdapter = {
        VerifyLiveFreeBusy: verifyFreeBusySpy,
        CreateHostOnlyEvent: vi.fn(async (_req: CalendarDispatchEventRequest) => ({
          ExternalEventID: 'ext-direct-1',
          ExternalEventCreated: true,
          ICalUID: 'ical-direct-1@memberjunction.org',
          ConferenceURL: 'https://meet.example.test/meet/DIRECT1234',
          ConferenceStatus: 'Provisioned' as const,
          CoreMeetingID: CORE_MEETING_ID,
          CommunicationProviderName: 'MS Graph',
        })),
        PatchEventAttendees: vi.fn(async () => undefined),
        UpdateOrCancelEvent: vi.fn(async () => undefined),
      };

      const svc = new BookingTransactionService(mockProvider, adapter);
      const out = await svc.DispatchDirectBooking(
        {
          Title: 'MJ Meet Discovery',
          StartAtIso: '2027-02-01T16:00:00.000Z',
          DurationMinutes: 30,
          InviteeName: 'Jane Doe',
          InviteeEmail: 'jane@acme.example',
          AnchorTimeZone: 'America/Chicago',
          LocationMode: 'MJMeet',
          Origin: 'AgentAction',
          OperationKey: 'idemp-direct-1',
        },
        makeUser(),
      );

      expect(out.Success).toBe(true);
      expect(out.CoreMeetingID).toBe(CORE_MEETING_ID);
      expect(out.CalendarEventLinkID).toBe(LINK_ID);
      expect(out.ConferenceURL).toBe('https://meet.example.test/meet/DIRECT1234');
      expect(attachSpy).toHaveBeenCalledTimes(1);
      expect(coreMeetingRecord.SourceEntityID).toBe(BOOKING_ENTITY_ID);
      expect(coreMeetingRecord.SourceRecordID).toBe(BOOKING_ID);
      expect(receivedEvents).toHaveLength(1);
      expect(receivedEvents[0]).toMatchObject({
        BookingID: BOOKING_ID,
        ICalUID: 'ical-direct-1@memberjunction.org',
        CoreMeetingID: CORE_MEETING_ID,
        CalendarEventLinkID: LINK_ID,
        OrganizerUserID: HOST_USER_ID,
        Revision: 1,
      });

      // M5: Idempotent replay returns persisted CalendarEventLinkID WITHOUT re-calling VerifyLiveFreeBusy!
      verifyFreeBusySpy.mockResolvedValueOnce({ Free: false, Reason: 'Own event now occupies slot' });
      const replayOut = await svc.DispatchDirectBooking(
        {
          Title: 'MJ Meet Discovery',
          StartAtIso: '2027-02-01T16:00:00.000Z',
          DurationMinutes: 30,
          InviteeName: 'Jane Doe',
          InviteeEmail: 'jane@acme.example',
          AnchorTimeZone: 'America/Chicago',
          LocationMode: 'MJMeet',
          Origin: 'AgentAction',
          OperationKey: 'idemp-direct-1',
        },
        makeUser(),
      );
      expect(replayOut.Success).toBe(true);
      expect(replayOut.BookingID).toBe(BOOKING_ID);
      expect(replayOut.CoreMeetingID).toBe(CORE_MEETING_ID);
      expect(replayOut.CalendarEventLinkID).toBe(LINK_ID);
      expect(verifyFreeBusySpy).toHaveBeenCalledTimes(1);
    });

    it('compensates external calendar event AND Core room when Save() throws OR transaction Commit() rejects (H7)', async () => {
      const makeCompFixture = (mode: 'throw-save' | 'reject-commit') => {
        const roomSave = vi.fn(async () => true);
        const coreRoom = {
          ID: CORE_MEETING_ID,
          HostUserID: HOST_USER_ID,
          Status: 'Scheduled',
          Load: vi.fn(async () => true),
          Save: roomSave,
        } as unknown as MJMeetingEntity;

        const bookingRecord: Record<string, unknown> = {
          ID: BOOKING_ID,
          Save: vi.fn(async () => {
            if (mode === 'throw-save') {
              throw new Error('Database save failed');
            }
            return true;
          }),
        };

        const mockProvider = {
          EntityByName: () => undefined,
          SupportsEntityTransactions: true,
          BeginEntityTransaction: vi.fn(async () => ({
            Commit: vi.fn(async () => {
              if (mode === 'reject-commit') {
                throw new Error('Transaction commit failed');
              }
            }),
            Rollback: vi.fn(async () => undefined),
          })),
          RunView: vi.fn(async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Calendar Availability Accounts') {
              return { Success: true, Results: [makeAccount()] };
            }
            return { Success: true, Results: [] };
          }),
          GetEntityObject: vi.fn(async (entityName: string) =>
            entityName === 'MJ: Meetings' ? coreRoom : bookingRecord,
          ),
        } as unknown as IMetadataProvider;

        const updateOrCancelSpy = vi.fn(async () => undefined);
        const adapter: ICalendarDispatchAdapter = {
          VerifyLiveFreeBusy: vi.fn(async () => ({ Free: true })),
          CreateHostOnlyEvent: vi.fn(async () => ({
            ExternalEventID: 'ext-direct-comp-1',
            ExternalEventCreated: true,
            ICalUID: 'ical-comp-1@memberjunction.org',
            ConferenceURL: 'https://meet.example.test/meet/COMP123456',
            ConferenceStatus: 'Provisioned' as const,
            CoreMeetingID: CORE_MEETING_ID,
            CommunicationProviderName: 'MS Graph',
          })),
          PatchEventAttendees: vi.fn(async () => undefined),
          UpdateOrCancelEvent: updateOrCancelSpy,
        };

        return { svc: new BookingTransactionService(mockProvider, adapter), updateOrCancelSpy, coreRoom, roomSave };
      };

      // Case 1: Save() throws
      const throwCase = makeCompFixture('throw-save');
      await expect(
        throwCase.svc.DispatchDirectBooking(
          {
            Title: 'Thrown Save',
            StartAtIso: '2027-02-01T16:00:00.000Z',
            DurationMinutes: 30,
            InviteeName: 'Jane Doe',
            InviteeEmail: 'jane@acme.example',
            AnchorTimeZone: 'UTC',
            LocationMode: 'MJMeet',
            Origin: 'AgentAction',
          },
          makeUser(),
        ),
      ).rejects.toThrow('Database save failed');

      expect(throwCase.updateOrCancelSpy).toHaveBeenCalledWith(
        expect.objectContaining({ Operation: 'Cancel', ExternalEventID: 'ext-direct-comp-1' }),
      );
      expect(throwCase.coreRoom.Status).toBe('Cancelled');
      expect(throwCase.roomSave).toHaveBeenCalledTimes(1);

      // Case 2: Commit() rejects
      const commitCase = makeCompFixture('reject-commit');
      await expect(
        commitCase.svc.DispatchDirectBooking(
          {
            Title: 'Rejected Commit',
            StartAtIso: '2027-02-01T16:00:00.000Z',
            DurationMinutes: 30,
            InviteeName: 'Jane Doe',
            InviteeEmail: 'jane@acme.example',
            AnchorTimeZone: 'UTC',
            LocationMode: 'MJMeet',
            Origin: 'AgentAction',
          },
          makeUser(),
        ),
      ).rejects.toThrow('Transaction commit failed');

      expect(commitCase.updateOrCancelSpy).toHaveBeenCalledWith(
        expect.objectContaining({ Operation: 'Cancel', ExternalEventID: 'ext-direct-comp-1' }),
      );
      expect(commitCase.coreRoom.Status).toBe('Cancelled');
      expect(commitCase.roomSave).toHaveBeenCalledTimes(1);
    });

    it('drops stale BookingCreated link & hook and cancels orphaned room when booking is already Cancelled before post-commit finalization (H8)', async () => {
      const factory = useIsolatedClassFactory();
      const createdEvents: SchedulingBookingCreatedEvent[] = [];

      class RaceCaptureHook extends BaseSchedulingBookingCreatedHandler {
        public override async OnBookingCreated(ev: SchedulingBookingCreatedEvent): Promise<void> {
          createdEvents.push(ev);
        }
      }
      factory.Register(BaseSchedulingBookingCreatedHandler, RaceCaptureHook, 'RaceCaptureHook', 100);

      const attachSpy = vi.spyOn(CalendarEventLinks.prototype, 'AttachExistingEvent');
      const roomSave = vi.fn(async () => true);
      const coreRoom = {
        ID: CORE_MEETING_ID,
        HostUserID: HOST_USER_ID,
        SourceEntityID: null as string | null,
        SourceRecordID: null as string | null,
        Status: 'Scheduled',
        Load: vi.fn(async () => true),
        Save: roomSave,
      } as unknown as MJMeetingEntity;

      const bookingRecord: Record<string, unknown> = {
        ID: BOOKING_ID,
        Status: 'Confirmed',
        Revision: 1,
        OrganizerUserID: HOST_USER_ID,
        Load: vi.fn(async () => true),
        Save: vi.fn(async () => true),
      };

      const mockProvider = {
        EntityByName: (name: string) =>
          name === 'MJ: Scheduling Bookings' ? ({ ID: BOOKING_ENTITY_ID, Name: name } as unknown as EntityInfo) : undefined,
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Calendar Availability Accounts') {
            return { Success: true, Results: [makeAccount()] };
          }
          // Simulate concurrent cancellation moving DB booking to Cancelled @ Revision 2 before finalization!
          if (
            params.EntityName === 'MJ: Scheduling Bookings' &&
            typeof params.ExtraFilter === 'string' &&
            params.ExtraFilter.includes(`ID='${BOOKING_ID}'`)
          ) {
            return { Success: true, Results: [{ Status: 'Cancelled', Revision: 2 }] };
          }
          return { Success: true, Results: [] };
        }),
        GetEntityObject: vi.fn(async (entityName: string) =>
          entityName === 'MJ: Meetings' ? coreRoom : bookingRecord,
        ),
      } as unknown as IMetadataProvider;

      const adapter: ICalendarDispatchAdapter = {
        VerifyLiveFreeBusy: vi.fn(async () => ({ Free: true })),
        CreateHostOnlyEvent: vi.fn(async () => ({
          ExternalEventID: 'ext-raced-1',
          ExternalEventCreated: true,
          ICalUID: 'ical-raced-1@memberjunction.org',
          ConferenceURL: 'https://meet.example.test/meet/RACE123456',
          ConferenceStatus: 'Provisioned' as const,
          CoreMeetingID: CORE_MEETING_ID,
          CommunicationProviderName: 'MS Graph',
        })),
        PatchEventAttendees: vi.fn(async () => undefined),
        UpdateOrCancelEvent: vi.fn(async () => undefined),
      };

      const svc = new BookingTransactionService(mockProvider, adapter);
      const out = await svc.DispatchDirectBooking(
        {
          Title: 'Raced Confirmation',
          StartAtIso: '2027-02-01T16:00:00.000Z',
          DurationMinutes: 30,
          InviteeName: 'Jane Doe',
          InviteeEmail: 'jane@acme.example',
          AnchorTimeZone: 'UTC',
          LocationMode: 'MJMeet',
          Origin: 'AgentAction',
        },
        makeUser(),
      );

      expect(out.Success).toBe(true);
      expect(out.CalendarEventLinkID).toBeNull();
      expect(attachSpy).not.toHaveBeenCalled();
      expect(createdEvents).toHaveLength(0);
      expect(coreRoom.Status).toBe('Cancelled');
    });

    it('preserves provisioned MJMeet room when revision is SupersededConfirmed (rev 2) OR revision lookup is Unavailable (R2-H1)', async () => {
      for (const mode of ['superseded-confirmed', 'unavailable'] as const) {
        const roomSave = vi.fn(async () => true);
        const coreRoom = {
          ID: CORE_MEETING_ID,
          HostUserID: HOST_USER_ID,
          SourceEntityID: BOOKING_ENTITY_ID,
          SourceRecordID: BOOKING_ID,
          Status: 'Scheduled',
          Load: vi.fn(async () => true),
          Save: roomSave,
        } as unknown as MJMeetingEntity;

        const bookingRecord: Record<string, unknown> = {
          ID: BOOKING_ID,
          Status: 'Confirmed',
          Revision: 1,
          OrganizerUserID: HOST_USER_ID,
          Load: vi.fn(async () => true),
          Save: vi.fn(async () => true),
        };

        const mockProvider = {
          EntityByName: (name: string) =>
            name === 'MJ: Scheduling Bookings' ? ({ ID: BOOKING_ENTITY_ID, Name: name } as unknown as EntityInfo) : undefined,
          RunView: vi.fn(async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Calendar Availability Accounts') {
              return { Success: true, Results: [makeAccount()] };
            }
            if (params.EntityName === 'MJ: Scheduling Bookings' && typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes(`ID='${BOOKING_ID}'`)) {
              return mode === 'superseded-confirmed'
                ? { Success: true, Results: [{ Status: 'Confirmed', Revision: 2 }] }
                : { Success: false, Results: [], ErrorMessage: 'Transient DB read timeout' };
            }
            return { Success: true, Results: [] };
          }),
          GetEntityObject: vi.fn(async (entityName: string) =>
            entityName === 'MJ: Meetings' ? coreRoom : bookingRecord,
          ),
        } as unknown as IMetadataProvider;

        const adapter: ICalendarDispatchAdapter = {
          VerifyLiveFreeBusy: vi.fn(async () => ({ Free: true })),
          CreateHostOnlyEvent: vi.fn(async () => ({
            ExternalEventID: 'ext-preserve-1',
            ExternalEventCreated: true,
            ICalUID: 'ical-preserve-1@memberjunction.org',
            ConferenceURL: 'https://meet.example.test/meet/PRES123456',
            ConferenceStatus: 'Provisioned' as const,
            CoreMeetingID: CORE_MEETING_ID,
            CommunicationProviderName: 'MS Graph',
          })),
          PatchEventAttendees: vi.fn(async () => undefined),
          UpdateOrCancelEvent: vi.fn(async () => undefined),
        };

        const svc = new BookingTransactionService(mockProvider, adapter);
        const out = await svc.DispatchDirectBooking(
          {
            Title: `Preserve Room (${mode})`,
            StartAtIso: '2027-02-01T16:00:00.000Z',
            DurationMinutes: 30,
            InviteeName: 'Jane Doe',
            InviteeEmail: 'jane@acme.example',
            AnchorTimeZone: 'UTC',
            LocationMode: 'MJMeet',
            Origin: 'AgentAction',
          },
          makeUser(),
        );
        expect(out.Success).toBe(true);
        expect(coreRoom.Status).toBe('Scheduled');
        if (mode === 'superseded-confirmed') {
          // R3-H5: Reconciles room schedule times against the newer confirmed booking without cancelling it!
          expect(roomSave).toHaveBeenCalledTimes(1);
        } else {
          // Unavailable read preserves room untouched for later reconciliation
          expect(roomSave).not.toHaveBeenCalled();
        }
      }
    });

    it('serializes overlapping reschedules per booking so hooks NEVER fire out of revision order [3, 2] (R2-H2)', async () => {
      const factory = useIsolatedClassFactory();
      const observedRevisions: number[] = [];

      class OrderCaptureHook extends BaseSchedulingBookingCreatedHandler {
        public override async OnBookingCreated(): Promise<void> {}
        public override async OnBookingRescheduled(ev: SchedulingBookingRescheduledEvent): Promise<void> {
          observedRevisions.push(ev.Revision);
        }
      }
      factory.Register(BaseSchedulingBookingCreatedHandler, OrderCaptureHook, 'OrderCaptureHook', 100);

      let dbRevision = 1;
      let releaseRev2Cal: () => void = () => undefined;
      const rev2CalStarted = new Promise<void>((resolve) => {
        // resolved when rev 2 enters UpdateOrCancelEvent
        void resolve;
      });
      void rev2CalStarted;
      let notifyRev2CalEntered: () => void = () => undefined;
      const rev2CalEnteredPromise = new Promise<void>((r) => {
        notifyRev2CalEntered = r;
      });

      const baseStart = new Date(futureIso(10, 16, 0));
      const baseEnd = new Date(futureIso(10, 16, 30));
      const makeBookingSnapshot = () => {
        const snap = {
          ID: BOOKING_ID,
          EventTypeID: null,
          OrganizerUserID: HOST_USER_ID,
          AssignedHostUserIDsJSON: JSON.stringify([HOST_USER_ID]),
          WriteAvailabilityAccountID: null,
          Title: 'Sync',
          StartAt: baseStart,
          EndAt: baseEnd,
          ProtectedStartAt: baseStart,
          ProtectedEndAt: baseEnd,
          AnchorTimeZone: 'America/Chicago',
          DurationMinutes: 30,
          Status: 'Confirmed',
          Revision: dbRevision,
          ExternalEventID: 'ext-race-1',
          ICalUID: 'ical-race-1@memberjunction.org',
          ConferenceURL: null,
          ConferenceStatus: 'NotApplicable',
          Load: vi.fn(async () => {
            snap.Revision = dbRevision;
            return true;
          }),
          Save: vi.fn(async () => {
            dbRevision = snap.Revision;
            return true;
          }),
        };
        return snap as unknown as MJSchedulingBookingEntity;
      };

      const mockProvider = {
        EntityByName: (name: string) =>
          name === 'MJ: Scheduling Bookings' ? ({ ID: BOOKING_ENTITY_ID, Name: name } as unknown as EntityInfo) : undefined,
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Users') {
            return { Success: true, Results: [{ ID: HOST_USER_ID, Name: 'Alex', Email: 'alex@example.test', Type: 'User', IsActive: true }] };
          }
          if (params.EntityName === 'MJ: User Roles') {
            return { Success: true, Results: [{ RoleID: 'r1', Role: 'UI' }] };
          }
          if (params.EntityName === 'MJ: Scheduling Bookings' && typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes(`ID='${BOOKING_ID}'`)) {
            return { Success: true, Results: [{ Status: 'Confirmed', Revision: dbRevision }] };
          }
          return { Success: true, Results: [] };
        }),
        GetEntityObject: vi.fn(async () => makeBookingSnapshot()),
      } as unknown as IMetadataProvider;

      let calCall = 0;
      const adapter: ICalendarDispatchAdapter = {
        VerifyLiveFreeBusy: vi.fn(async () => ({ Free: true })),
        CreateHostOnlyEvent: vi.fn(),
        PatchEventAttendees: vi.fn(async () => undefined),
        UpdateOrCancelEvent: vi.fn(async () => {
          calCall++;
          if (calCall === 1) {
            notifyRev2CalEntered();
            await new Promise<void>((res) => {
              releaseRev2Cal = res;
            });
          }
        }),
      };

      const svc = new BookingTransactionService(mockProvider, adapter);
      const pRev2 = svc.RescheduleOrCancelBooking({
        BookingID: BOOKING_ID,
        Operation: 'Reschedule',
        NewStartAtIso: futureIso(11, 17, 0),
        Reason: 'Rev 2',
        ContextUser: makeUser(),
      });
      await rev2CalEnteredPromise;

      // Start Rev 3 while Rev 2 is blocked inside post-commit calendar sync!
      const pRev3 = svc.RescheduleOrCancelBooking({
        BookingID: BOOKING_ID,
        Operation: 'Reschedule',
        NewStartAtIso: futureIso(12, 18, 0),
        Reason: 'Rev 3',
        ContextUser: makeUser(),
      });
      // Allow Rev 3 to commit its DB revision (dbRevision -> 3)
      await vi.waitFor(() => expect(dbRevision).toBe(3));
      // Now unblock Rev 2 -> Rev 2 MUST detect it is superseded by Rev 3 and skip its stale hook, then Rev 3 fires cleanly!
      releaseRev2Cal();
      await Promise.all([pRev2, pRev3]);

      expect(observedRevisions).toEqual([3]);
    });

    it('serializes overlapping reschedules across TWO independent request-scoped providers (R3-H1) and validates snapshot immediately before hook dispatch (R3-H4)', async () => {
      const factory = useIsolatedClassFactory();
      const observedEvents: Array<{ Revision: number; Reason: string | null }> = [];

      class DualProviderOrderHook extends BaseSchedulingBookingCreatedHandler {
        public override async OnBookingCreated(): Promise<void> {}
        public override async OnBookingRescheduled(ev: SchedulingBookingRescheduledEvent): Promise<void> {
          observedEvents.push({ Revision: ev.Revision, Reason: ev.Reason });
        }
      }
      factory.Register(BaseSchedulingBookingCreatedHandler, DualProviderOrderHook, 'DualProviderOrderHook', 100);

      let dbRevision = 1;
      let releaseRev2OrganizerLookup: () => void = () => undefined;
      let notifyRev2AtOrganizer: () => void = () => undefined;
      const rev2AtOrganizer = new Promise<void>((r) => {
        notifyRev2AtOrganizer = r;
      });
      let userLookupCount = 0;

      const dualBaseStart = new Date(futureIso(15, 16, 0));
      const dualBaseEnd = new Date(futureIso(15, 16, 30));
      const makeProviderDouble = (): IMetadataProvider => {
        const makeSnap = () => {
          const snap = {
            ID: BOOKING_ID,
            EventTypeID: null,
            OrganizerUserID: HOST_USER_ID,
            AssignedHostUserIDsJSON: JSON.stringify([HOST_USER_ID]),
            WriteAvailabilityAccountID: null,
            Title: 'Cross-Provider Sync',
            StartAt: dualBaseStart,
            EndAt: dualBaseEnd,
            ProtectedStartAt: dualBaseStart,
            ProtectedEndAt: dualBaseEnd,
            AnchorTimeZone: 'America/Chicago',
            DurationMinutes: 30,
            Status: 'Confirmed',
            Revision: dbRevision,
            ExternalEventID: 'ext-dual-1',
            ICalUID: 'ical-dual-1@memberjunction.org',
            ConferenceURL: null,
            ConferenceStatus: 'NotApplicable',
            Load: vi.fn(async () => {
              snap.Revision = dbRevision;
              return true;
            }),
            Save: vi.fn(async () => {
              dbRevision = snap.Revision;
              return true;
            }),
          };
          return snap as unknown as MJSchedulingBookingEntity;
        };
        return {
          EntityByName: (name: string) =>
            name === 'MJ: Scheduling Bookings' ? ({ ID: BOOKING_ENTITY_ID, Name: name } as unknown as EntityInfo) : undefined,
          RunView: vi.fn(async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Users') {
              userLookupCount++;
              if (userLookupCount === 1) {
                notifyRev2AtOrganizer();
                await new Promise<void>((res) => {
                  releaseRev2OrganizerLookup = res;
                });
              }
              return { Success: true, Results: [{ ID: HOST_USER_ID, Name: 'Alex', Email: 'alex@example.test', Type: 'User', IsActive: true }] };
            }
            if (params.EntityName === 'MJ: User Roles') {
              return { Success: true, Results: [{ RoleID: 'r1', Role: 'UI' }] };
            }
            if (params.EntityName === 'MJ: Scheduling Bookings' && typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes(`ID='${BOOKING_ID}'`)) {
              return { Success: true, Results: [{ Status: 'Confirmed', Revision: dbRevision }] };
            }
            return { Success: true, Results: [] };
          }),
          GetEntityObject: vi.fn(async () => makeSnap()),
        } as unknown as IMetadataProvider;
      };

      const adapter: ICalendarDispatchAdapter = {
        VerifyLiveFreeBusy: vi.fn(async () => ({ Free: true })),
        CreateHostOnlyEvent: vi.fn(),
        PatchEventAttendees: vi.fn(async () => undefined),
        UpdateOrCancelEvent: vi.fn(async () => undefined),
      };

      // TWO distinct provider instances sharing the same underlying DB state!
      const svc1 = new BookingTransactionService(makeProviderDouble(), adapter);
      const svc2 = new BookingTransactionService(makeProviderDouble(), adapter);

      const pRev2 = svc1.RescheduleOrCancelBooking({
        BookingID: BOOKING_ID,
        Operation: 'Reschedule',
        NewStartAtIso: futureIso(16, 17, 0),
        Reason: 'Rev 2 reason',
        ContextUser: makeUser(),
      });
      await rev2AtOrganizer;

      const pRev3 = svc2.RescheduleOrCancelBooking({
        BookingID: BOOKING_ID,
        Operation: 'Reschedule',
        NewStartAtIso: futureIso(17, 18, 0),
        Reason: 'Rev 3 reason',
        ContextUser: makeUser(),
      });
      await vi.waitFor(() => expect(dbRevision).toBe(3));
      releaseRev2OrganizerLookup();
      await Promise.all([pRev2, pRev3]);

      // Must emit ONLY Rev 3 with Rev 3's reason — NEVER [3, 3] with Rev 2's reason or [3, 2]!
      expect(observedEvents).toEqual([{ Revision: 3, Reason: 'Rev 3 reason' }]);
    });

    it('suppresses BookingCreated hook when organizer-scoped Load() fails (R3-H2) and respects Provider on unbound adapter UpdateOrCancelEvent (R3-H3)', async () => {
      const factory = useIsolatedClassFactory();
      const receivedEvents: SchedulingBookingCreatedEvent[] = [];

      class PrivateDataHook extends BaseSchedulingBookingCreatedHandler {
        public override async OnBookingCreated(ev: SchedulingBookingCreatedEvent): Promise<void> {
          receivedEvents.push(ev);
        }
      }
      factory.Register(BaseSchedulingBookingCreatedHandler, PrivateDataHook, 'PrivateDataHook', 100);

      // R3-H2: Initial save succeeds, but organizer-scoped Load() returns false -> hook MUST NOT fire!
      let callIdx = 0;
      const committedBooking: Record<string, unknown> = {
        ID: BOOKING_ID,
        Status: 'Confirmed',
        Revision: 1,
        OrganizerUserID: HOST_USER_ID,
        InviteeName: 'Secret VIP',
        InviteeEmail: 'vip@confidential.example',
        Save: vi.fn(async () => true),
      };
      const deniedScopedBooking: Record<string, unknown> = {
        Load: vi.fn(async () => false),
      };
      const mockProvider = {
        EntityByName: (name: string) =>
          name === 'MJ: Scheduling Bookings' ? ({ ID: BOOKING_ENTITY_ID, Name: name } as unknown as EntityInfo) : undefined,
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Users') {
            return { Success: true, Results: [{ ID: HOST_USER_ID, Name: 'Alex', Email: 'alex@example.test', Type: 'User', IsActive: true }] };
          }
          if (params.EntityName === 'MJ: User Roles') {
            return { Success: true, Results: [{ RoleID: 'r1', Role: 'UI' }] };
          }
          if (params.EntityName === 'MJ: Scheduling Bookings' && typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes(`ID='${BOOKING_ID}'`)) {
            return { Success: true, Results: [{ Status: 'Confirmed', Revision: 1 }] };
          }
          return { Success: true, Results: [] };
        }),
        GetEntityObject: vi.fn(async () => {
          callIdx++;
          return callIdx === 1 ? committedBooking : deniedScopedBooking;
        }),
      } as unknown as IMetadataProvider;

      const adapter: ICalendarDispatchAdapter = {
        VerifyLiveFreeBusy: vi.fn(async () => ({ Free: true })),
        CreateHostOnlyEvent: vi.fn(async () => ({
          ExternalEventID: 'ext-secret-1',
          ExternalEventCreated: true,
          ICalUID: 'ical-secret-1@memberjunction.org',
          ConferenceURL: null,
          ConferenceStatus: 'NotApplicable' as const,
          CoreMeetingID: null,
          CommunicationProviderName: null,
        })),
        PatchEventAttendees: vi.fn(async () => undefined),
        UpdateOrCancelEvent: vi.fn(async () => undefined),
      };

      const svc = new BookingTransactionService(mockProvider, adapter);
      await svc.DispatchDirectBooking(
        {
          Title: 'Confidential VIP',
          StartAtIso: '2027-02-01T16:00:00.000Z',
          DurationMinutes: 30,
          InviteeName: 'Secret VIP',
          InviteeEmail: 'vip@confidential.example',
          AnchorTimeZone: 'UTC',
          LocationMode: 'Custom',
          Origin: 'AgentAction',
        },
        makeUser(),
      );
      expect(receivedEvents).toHaveLength(0);

      // R3-H3 & R4-H1: Unbound CommunicationEngineCalendarDispatchAdapter respects explicit params.Provider
      // EVEN when CommunicationProviderName is explicitly provided (Provider B has NO active MS Graph -> Provider A driver NOT invoked!)
      const cancelEventSpy = vi.fn(async () => ({ Success: true }));
      const updateEventSpy = vi.fn(async () => ({ Success: true }));
      vi.spyOn(CommunicationEngine.Instance, 'Loaded', 'get').mockReturnValue(true);
      vi.spyOn(CommunicationEngine.Instance, 'GetProvider').mockReturnValue({
        getSupportedOperations: () => ['CancelEvent', 'UpdateEvent'],
        CancelEvent: cancelEventSpy,
        UpdateEvent: updateEventSpy,
      } as never);
      const providerB = { EntityByName: () => undefined } as unknown as IMetadataProvider;
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async () => ({ Success: true, Results: [] })),
      } as unknown as RunView);

      const unboundAdapter = new CommunicationEngineCalendarDispatchAdapter();
      await unboundAdapter.UpdateOrCancelEvent({
        Account: makeAccount(),
        ExternalEventID: 'ext-prov-b-1',
        Operation: 'Cancel',
        CommunicationProviderName: 'MS Graph',
        Provider: providerB,
        ContextUser: makeUser(),
      });
      await unboundAdapter.PatchEventAttendees({
        Account: makeAccount(),
        ExternalEventID: 'ext-prov-b-1',
        Attendees: [{ Email: 'jane@acme.example', Name: 'Jane Doe' }],
        CommunicationProviderName: 'MS Graph',
        Provider: providerB,
        ContextUser: makeUser(),
      });
      expect(cancelEventSpy).not.toHaveBeenCalled();
      expect(updateEventSpy).not.toHaveBeenCalled();
    });

    it('BookingTransactionService.RescheduleOrCancelBooking fires OnBookingRescheduled / OnBookingCancelled and skips CalendarEventLink cancel when external calendar cancel fails (M4)', async () => {
      const factory = useIsolatedClassFactory();
      const cancelledEvents: SchedulingBookingCancelledEvent[] = [];
      const rescheduledEvents: SchedulingBookingRescheduledEvent[] = [];

      class LifecycleCaptureHook extends BaseSchedulingBookingCreatedHandler {
        public override async OnBookingCreated(): Promise<void> {}
        public override async OnBookingRescheduled(ev: SchedulingBookingRescheduledEvent): Promise<void> {
          rescheduledEvents.push(ev);
        }
        public override async OnBookingCancelled(ev: SchedulingBookingCancelledEvent): Promise<void> {
          cancelledEvents.push(ev);
        }
      }
      factory.Register(BaseSchedulingBookingCreatedHandler, LifecycleCaptureHook, 'LifecycleCaptureHook', 100);

      const linkSave = vi.fn(async () => true);
      const activeLink = {
        ID: LINK_ID,
        Status: 'Active',
        LastSyncedAt: null as Date | null,
        Save: linkSave,
      } as unknown as MJCalendarEventLinkEntity;

      const lifecycleStart = new Date(futureIso(20, 16, 0));
      const lifecycleEnd = new Date(futureIso(20, 16, 30));
      const activeBooking = {
        ID: BOOKING_ID,
        EventTypeID: null,
        OrganizerUserID: HOST_USER_ID,
        AssignedHostUserIDsJSON: JSON.stringify([HOST_USER_ID]),
        WriteAvailabilityAccountID: null,
        Title: 'Sync',
        StartAt: lifecycleStart,
        EndAt: lifecycleEnd,
        ProtectedStartAt: lifecycleStart,
        ProtectedEndAt: lifecycleEnd,
        AnchorTimeZone: 'America/Chicago',
        DurationMinutes: 30,
        Status: 'Confirmed',
        Revision: 1,
        ExternalEventID: 'ext-1',
        ICalUID: 'ical-1@memberjunction.org',
        ConferenceURL: 'https://meet.example.test/meet/ABCD123456',
        ConferenceStatus: 'Provisioned',
        Load: vi.fn(async () => true),
        Save: vi.fn(async () => true),
      } as unknown as MJSchedulingBookingEntity;

      const mockProvider = {
        EntityByName: (name: string) =>
          name === 'MJ: Scheduling Bookings' ? ({ ID: BOOKING_ENTITY_ID, Name: name } as unknown as EntityInfo) : undefined,
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Users') {
            return { Success: true, Results: [{ ID: HOST_USER_ID, Name: 'Alex', Email: 'alex@example.test', Type: 'User', IsActive: true }] };
          }
          if (params.EntityName === 'MJ: User Roles') {
            return { Success: true, Results: [{ RoleID: 'r1', Role: 'UI' }] };
          }
          if (params.EntityName === 'MJ: Scheduling Bookings' && typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes(`ID='${BOOKING_ID}'`)) {
            return { Success: true, Results: [{ Status: activeBooking.Status, Revision: activeBooking.Revision }] };
          }
          if (params.EntityName === 'MJ: Calendar Event Links') {
            return { Success: true, Results: [activeLink] };
          }
          return { Success: true, Results: [] };
        }),
        GetEntityObject: vi.fn(async () => activeBooking),
      } as unknown as IMetadataProvider;

      const updateOrCancelSpy = vi.fn(async () => undefined);
      const adapter: ICalendarDispatchAdapter = {
        VerifyLiveFreeBusy: vi.fn(async () => ({ Free: true })),
        CreateHostOnlyEvent: vi.fn(),
        PatchEventAttendees: vi.fn(async () => undefined),
        UpdateOrCancelEvent: updateOrCancelSpy,
      };

      const svc = new BookingTransactionService(mockProvider, adapter);
      const resched = await svc.RescheduleOrCancelBooking({
        BookingID: BOOKING_ID,
        Operation: 'Reschedule',
        NewStartAtIso: futureIso(21, 17, 0),
        Reason: 'Moved by host',
        ContextUser: makeUser(),
      });
      expect(resched.Success).toBe(true);
      expect(resched.CalendarEventLinkID).toBe(LINK_ID);
      expect(rescheduledEvents).toHaveLength(1);
      expect(rescheduledEvents[0]).toMatchObject({
        BookingID: BOOKING_ID,
        ICalUID: 'ical-1@memberjunction.org',
        Revision: 2,
        Reason: 'Moved by host',
      });

      // M4: Simulate external provider failure on Cancel -> link MUST stay Active (not falsely marked Cancelled)
      updateOrCancelSpy.mockRejectedValueOnce(new Error('Provider timeout'));
      const cancel = await svc.RescheduleOrCancelBooking({
        BookingID: BOOKING_ID,
        Operation: 'Cancel',
        Reason: 'No longer needed',
        ContextUser: makeUser(),
      });
      expect(cancel.Success).toBe(true);
      expect(cancel.CalendarEventLinkID).toBeNull();
      expect(activeLink.Status).toBe('Active');
      expect(cancelledEvents).toHaveLength(1);
      expect(cancelledEvents[0]).toMatchObject({
        BookingID: BOOKING_ID,
        ICalUID: 'ical-1@memberjunction.org',
        Revision: 3,
        Reason: 'No longer needed',
      });
    });

    it('fails closed on PublicBooking MJMeet provisioning when WaitingRoomEnabled is FLS-denied or persisted false (R5-H1)', async () => {
      const mjMeetEntity = makeMJMeetProviderEntity(true, 'https://meet.example.test');
      const createMeetingSpy = vi.spyOn(MJMeetProvider.prototype, 'CreateMeeting').mockResolvedValue({
        JoinURL: 'https://meet.example.test/meet/OPENNO0001',
        ProviderMeetingID: CORE_MEETING_ID,
        DialInDetails: null,
        StartURL: 'https://meet.example.test/meet/OPENNO0001',
        MeetingProviderID: mjMeetEntity.ID,
        CredentialMode: 'Native',
        HostEmail: 'alex@example.test',
      });

      const baseRunView = vi.fn(async (params: RunViewParams) => {
        if (params.EntityName === 'MJ: Users') {
          return { Success: true, Results: [{ ID: HOST_USER_ID, Name: 'Alex', Email: 'alex@example.test', Type: 'User', IsActive: true }] };
        }
        if (params.EntityName === 'MJ: User Roles') {
          return { Success: true, Results: [{ RoleID: 'r1', Role: 'UI' }] };
        }
        if (params.EntityName === 'MJ: Meeting Providers') {
          return { Success: true, Results: [mjMeetEntity] };
        }
        if (params.EntityName === 'MJ: Meetings') {
          // Simulate silent FLS suppression leaving WaitingRoomEnabled=false on DB default!
          return {
            Success: true,
            Results: [
              {
                AccessPolicy: 'Open',
                WaitingRoomEnabled: false,
                JoinCode: 'OPENNO0001',
                SourceEntityID: null as string | null,
                SourceRecordID: null as string | null,
              },
            ],
          };
        }
        return { Success: true, Results: [] };
      });
      vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: baseRunView,
      } as unknown as RunView);

      // Case 1: Pre-create EntityInfo check refuses when WaitingRoomEnabled is not creatable
      const deniedProvider = {
        EntityByName: (name: string) =>
          name === 'MJ: Meetings'
            ? ({
                ID: 'mtg-entity-id',
                Name: name,
                IsFieldCreatableByUser: (field: string) => field !== 'WaitingRoomEnabled',
              } as unknown as EntityInfo)
            : undefined,
      } as unknown as IMetadataProvider;
      const preDenied = await ProvisionMJMeetRoomForBooking({
        BookingID: BOOKING_ID,
        OrganizerUserID: HOST_USER_ID,
        Title: 'Public Blocked Pre-Create',
        StartsAt: new Date(futureIso(30, 15, 0)),
        EndsAt: new Date(futureIso(30, 15, 30)),
        TimeZone: 'UTC',
        Origin: 'PublicBooking',
        ContextUser: makeUser(),
        Provider: deniedProvider,
      });
      expect(preDenied.Success).toBe(false);
      expect(preDenied.ErrorMessage).toContain('WaitingRoomEnabled');
      expect(createMeetingSpy).not.toHaveBeenCalled();

      // Case 2: Post-create verification catches WaitingRoomEnabled=false, cancels room, and refuses to publish JoinUrl
      const roomSave = vi.fn(async () => true);
      const roomRecord = {
        ID: CORE_MEETING_ID,
        HostUserID: HOST_USER_ID,
        SourceEntityID: null,
        SourceRecordID: null,
        Status: 'Scheduled',
        Load: vi.fn(async () => true),
        Save: roomSave,
      } as unknown as MJMeetingEntity;
      const postMismatchProvider = {
        EntityByName: () => undefined,
        GetEntityObject: vi.fn(async () => roomRecord),
      } as unknown as IMetadataProvider;

      const postDenied = await ProvisionMJMeetRoomForBooking({
        BookingID: BOOKING_ID,
        OrganizerUserID: HOST_USER_ID,
        Title: 'Public Blocked Post-Create',
        StartsAt: new Date(futureIso(30, 16, 0)),
        EndsAt: new Date(futureIso(30, 16, 30)),
        TimeZone: 'UTC',
        Origin: 'PublicBooking',
        ContextUser: makeUser(),
        Provider: postMismatchProvider,
      });
      expect(postDenied.Success).toBe(false);
      expect(postDenied.JoinUrl).toBeNull();
      expect(postDenied.ErrorMessage).toContain('WaitingRoomEnabled');
      expect(roomRecord.Status).toBe('Cancelled');
      expect(roomSave).toHaveBeenCalledTimes(1);

      // R6-M2 & R7-M2: Persisted room with PARTIAL provenance (SourceEntityID set, SourceRecordID dropped to null)
      // MUST STILL be rejected, cancelled cleanly, and JoinUrl withheld!
      baseRunView.mockImplementation(async (params: RunViewParams) => {
        if (params.EntityName === 'MJ: Users') {
          return { Success: true, Results: [{ ID: HOST_USER_ID, Name: 'Alex', Email: 'alex@example.test', Type: 'User', IsActive: true }] };
        }
        if (params.EntityName === 'MJ: User Roles') {
          return { Success: true, Results: [{ RoleID: 'r1', Role: 'UI' }] };
        }
        if (params.EntityName === 'MJ: Meeting Providers') {
          return { Success: true, Results: [mjMeetEntity] };
        }
        if (params.EntityName === 'MJ: Meetings') {
          return {
            Success: true,
            Results: [{ AccessPolicy: 'Open', WaitingRoomEnabled: true, JoinCode: 'OPENNO0001', SourceEntityID: BOOKING_ENTITY_ID, SourceRecordID: null }],
          };
        }
        return { Success: true, Results: [] };
      });
      const provRoomSave = vi.fn(async () => true);
      const provRoom = {
        ID: CORE_MEETING_ID,
        HostUserID: HOST_USER_ID,
        SourceEntityID: BOOKING_ENTITY_ID,
        SourceRecordID: null,
        Status: 'Scheduled',
        Load: vi.fn(async () => true),
        Save: provRoomSave,
      } as unknown as MJMeetingEntity;
      const provenanceProvider = {
        EntityByName: (name: string) =>
          name === 'MJ: Scheduling Bookings' ? ({ ID: BOOKING_ENTITY_ID, Name: name } as unknown as EntityInfo) : undefined,
        GetEntityObject: vi.fn(async () => provRoom),
      } as unknown as IMetadataProvider;
      const provDenied = await ProvisionMJMeetRoomForBooking({
        BookingID: BOOKING_ID,
        OrganizerUserID: HOST_USER_ID,
        Title: 'Partial Provenance',
        StartsAt: new Date(futureIso(30, 17, 0)),
        EndsAt: new Date(futureIso(30, 17, 30)),
        TimeZone: 'UTC',
        Origin: 'PublicBooking',
        ContextUser: makeUser(),
        Provider: provenanceProvider,
      });
      expect(provDenied.Success).toBe(false);
      expect(provDenied.JoinUrl).toBeNull();
      expect(provDenied.ErrorMessage).toContain('provenance');
      expect(provDenied.ErrorMessage).toContain('room cancelled');
      expect(provRoom.Status).toBe('Cancelled');
      expect(provRoomSave).toHaveBeenCalledTimes(1);
    });

    it('repairs cross-replica superseded external calendar writes and fails closed when pre-write revision is Unavailable (R5-H2)', async () => {
      const factory = useIsolatedClassFactory();
      const rescheduledEvents: SchedulingBookingRescheduledEvent[] = [];
      class RepairCheckHook extends BaseSchedulingBookingCreatedHandler {
        public override async OnBookingCreated(): Promise<void> {}
        public override async OnBookingRescheduled(ev: SchedulingBookingRescheduledEvent): Promise<void> {
          rescheduledEvents.push(ev);
        }
      }
      factory.Register(BaseSchedulingBookingCreatedHandler, RepairCheckHook, 'RepairCheckHook', 100);

      const rev1Start = new Date(futureIso(40, 15, 0));
      const rev1End = new Date(futureIso(40, 15, 30));
      const rev2StartIso = futureIso(41, 16, 0);
      const rev3Start = new Date(futureIso(42, 18, 0));
      const rev3End = new Date(futureIso(42, 18, 30));

      let revCheckCalls = 0;
      const latestRev3Booking = {
        ID: BOOKING_ID,
        OrganizerUserID: HOST_USER_ID,
        AssignedHostUserIDsJSON: JSON.stringify([HOST_USER_ID]),
        WriteAvailabilityAccountID: null,
        Title: 'Cross-Replica Repair',
        StartAt: rev3Start,
        EndAt: rev3End,
        AnchorTimeZone: 'UTC',
        Status: 'Confirmed',
        Revision: 3,
        ExternalEventID: 'ext-replica-1',
        Load: vi.fn(async () => true),
      } as unknown as MJSchedulingBookingEntity;

      const workingBooking = {
        ID: BOOKING_ID,
        EventTypeID: null,
        OrganizerUserID: HOST_USER_ID,
        AssignedHostUserIDsJSON: JSON.stringify([HOST_USER_ID]),
        WriteAvailabilityAccountID: null,
        Title: 'Cross-Replica Repair',
        StartAt: rev1Start,
        EndAt: rev1End,
        ProtectedStartAt: rev1Start,
        ProtectedEndAt: rev1End,
        AnchorTimeZone: 'UTC',
        DurationMinutes: 30,
        Status: 'Confirmed',
        Revision: 1,
        ExternalEventID: 'ext-replica-1',
        ICalUID: 'ical-replica-1@memberjunction.org',
        ConferenceURL: null,
        ConferenceStatus: 'NotApplicable',
        Load: vi.fn(async () => true),
        Save: vi.fn(async () => true),
      } as unknown as MJSchedulingBookingEntity;

      let getEntityCall = 0;
      const mockProvider = {
        EntityByName: () => undefined,
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Scheduling Bookings' && typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes(`ID='${BOOKING_ID}'`)) {
            revCheckCalls++;
            // Call 1 (pre-write): Current rev 2; Call 2 (post-write): another replica committed rev 3!
            return revCheckCalls === 1
              ? { Success: true, Results: [{ Status: 'Confirmed', Revision: 2 }] }
              : { Success: true, Results: [{ Status: 'Confirmed', Revision: 3 }] };
          }
          return { Success: true, Results: [] };
        }),
        GetEntityObject: vi.fn(async () => {
          getEntityCall++;
          // Calls 1 & 2 load/mutate rev 1 -> rev 2; Call 3 is the post-write repair load returning rev 3!
          return getEntityCall >= 3 ? latestRev3Booking : workingBooking;
        }),
      } as unknown as IMetadataProvider;

      const updateCalls: Array<{ Operation: string; NewStartAt?: Date }> = [];
      const adapter: ICalendarDispatchAdapter = {
        VerifyLiveFreeBusy: vi.fn(async () => ({ Free: true })),
        CreateHostOnlyEvent: vi.fn(),
        PatchEventAttendees: vi.fn(async () => undefined),
        UpdateOrCancelEvent: vi.fn(async (req) => {
          updateCalls.push({ Operation: req.Operation, NewStartAt: req.NewStartAt });
        }),
      };

      const svc = new BookingTransactionService(mockProvider, adapter);
      const res = await svc.RescheduleOrCancelBooking({
        BookingID: BOOKING_ID,
        Operation: 'Reschedule',
        NewStartAtIso: rev2StartIso,
        ContextUser: makeUser(),
      });
      expect(res.Success).toBe(true);
      // Must have written rev 2 AND immediately issued a repair write with rev 3's start time, while suppressing stale rev 2 hook!
      expect(updateCalls).toHaveLength(2);
      expect(updateCalls[1]!.NewStartAt?.toISOString()).toBe(rev3Start.toISOString());
      expect(rescheduledEvents).toHaveLength(0);

      // R6-L1, R6-M1 & R7-M1: Verify BOTH pre-write Unavailable (skips external calendar write + persists PendingRetry via 2nd Save)
      // AND post-write Unavailable (persists PendingRetry via 2nd Save), PLUS Save()=false restores prior ConferenceStatus!
      for (const mode of ['pre-unavailable', 'post-unavailable', 'post-save-false'] as const) {
        const unavailUpdateSpy = vi.fn(async () => undefined);
        const savedStatuses: string[] = [];
        const saveSpy = vi.fn(async () => {
          if (mode === 'post-save-false' && savedStatuses.length >= 1) {
            return false;
          }
          savedStatuses.push(unavailBooking.ConferenceStatus);
          return true;
        });
        const unavailBooking = {
          ID: BOOKING_ID,
          EventTypeID: null,
          OrganizerUserID: HOST_USER_ID,
          AssignedHostUserIDsJSON: JSON.stringify([HOST_USER_ID]),
          WriteAvailabilityAccountID: null,
          Title: `Unavailable (${mode})`,
          StartAt: rev1Start,
          EndAt: rev1End,
          ProtectedStartAt: rev1Start,
          ProtectedEndAt: rev1End,
          AnchorTimeZone: 'UTC',
          DurationMinutes: 30,
          Status: 'Confirmed',
          Revision: 1,
          ExternalEventID: 'ext-unavail-1',
          ICalUID: 'ical-unavail-1@memberjunction.org',
          ConferenceURL: null,
          ConferenceStatus: 'Provisioned',
          Load: vi.fn(async () => true),
          Save: saveSpy,
        } as unknown as MJSchedulingBookingEntity;

        let checkIdx = 0;
        const unavailProvider = {
          EntityByName: () => undefined,
          RunView: vi.fn(async (params: RunViewParams) => {
            if (params.EntityName === 'MJ: Scheduling Bookings' && typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes(`ID='${BOOKING_ID}'`)) {
              checkIdx++;
              if (mode === 'pre-unavailable') {
                return { Success: false, Results: [], ErrorMessage: 'Pre-write DB read failed' };
              }
              return checkIdx === 1
                ? { Success: true, Results: [{ Status: 'Confirmed', Revision: 2 }] }
                : { Success: false, Results: [], ErrorMessage: 'Post-write DB read failed' };
            }
            return { Success: true, Results: [] };
          }),
          GetEntityObject: vi.fn(async () => unavailBooking),
        } as unknown as IMetadataProvider;

        const unavailSvc = new BookingTransactionService(unavailProvider, {
          VerifyLiveFreeBusy: vi.fn(async () => ({ Free: true })),
          CreateHostOnlyEvent: vi.fn(),
          PatchEventAttendees: vi.fn(async () => undefined),
          UpdateOrCancelEvent: unavailUpdateSpy,
        });
        const unavailRes = await unavailSvc.RescheduleOrCancelBooking({
          BookingID: BOOKING_ID,
          Operation: 'Reschedule',
          NewStartAtIso: rev2StartIso,
          ContextUser: makeUser(),
        });
        expect(unavailRes.Success).toBe(true);
        // Must invoke Save() a second time specifically to persist PendingRetry!
        expect(saveSpy).toHaveBeenCalledTimes(2);
        if (mode === 'post-save-false') {
          // When 2nd Save() returns false, in-memory ConferenceStatus MUST be restored to 'Provisioned' (not falsely 'PendingRetry')
          expect(unavailBooking.ConferenceStatus).toBe('Provisioned');
        } else {
          expect(unavailBooking.ConferenceStatus).toBe('PendingRetry');
          expect(savedStatuses).toEqual(['Provisioned', 'PendingRetry']);
        }
        if (mode === 'pre-unavailable') {
          expect(unavailUpdateSpy).not.toHaveBeenCalled();
        } else {
          expect(unavailUpdateSpy).toHaveBeenCalledTimes(1);
        }
      }
    });

    it('derives CancellationReason from organizer-scoped snapshot (R5-H3) and survives post-commit FLS InviteeEmail errors (R4-M1)', async () => {
      const factory = useIsolatedClassFactory();
      const cancelledEvents: SchedulingBookingCancelledEvent[] = [];
      class FlsCancelHook extends BaseSchedulingBookingCreatedHandler {
        public override async OnBookingCreated(): Promise<void> {}
        public override async OnBookingCancelled(ev: SchedulingBookingCancelledEvent): Promise<void> {
          cancelledEvents.push(ev);
        }
      }
      factory.Register(BaseSchedulingBookingCreatedHandler, FlsCancelHook, 'FlsCancelHook', 100);

      // R5-H3: Organizer-scoped snapshot denies read of CancellationReason -> hook must receive Reason=null, NOT raw options.Reason!
      const writeBooking = {
        ID: BOOKING_ID,
        EventTypeID: null,
        OrganizerUserID: HOST_USER_ID,
        AssignedHostUserIDsJSON: JSON.stringify([HOST_USER_ID]),
        WriteAvailabilityAccountID: null,
        Title: 'FLS Cancel',
        StartAt: new Date(futureIso(50, 15, 0)),
        EndAt: new Date(futureIso(50, 15, 30)),
        AnchorTimeZone: 'UTC',
        DurationMinutes: 30,
        Status: 'Confirmed',
        Revision: 1,
        ExternalEventID: null,
        ICalUID: 'ical-fls-cancel@memberjunction.org',
        ConferenceURL: null,
        CancellationReason: null as string | null,
        Load: vi.fn(async () => true),
        Save: vi.fn(async () => true),
      } as unknown as MJSchedulingBookingEntity;

      const organizerScopedBooking: Record<string, unknown> = {
        ID: BOOKING_ID,
        OrganizerUserID: HOST_USER_ID,
        Status: 'Cancelled',
        Revision: 2,
        ExternalEventID: null,
        ICalUID: 'ical-fls-cancel@memberjunction.org',
        Load: vi.fn(async () => true),
      };
      Object.defineProperty(organizerScopedBooking, 'CancellationReason', {
        get() {
          throw new Error('FieldSecurityError: CancellationReason is denied');
        },
      });

      let objCall = 0;
      const cancelProvider = {
        EntityByName: () => undefined,
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Users') {
            return { Success: true, Results: [{ ID: HOST_USER_ID, Name: 'Alex', Email: 'alex@example.test', Type: 'User', IsActive: true }] };
          }
          if (params.EntityName === 'MJ: User Roles') {
            return { Success: true, Results: [{ RoleID: 'r1', Role: 'UI' }] };
          }
          return { Success: true, Results: [] };
        }),
        GetEntityObject: vi.fn(async () => {
          objCall++;
          return objCall >= 3 ? organizerScopedBooking : writeBooking;
        }),
      } as unknown as IMetadataProvider;

      const adapter: ICalendarDispatchAdapter = {
        VerifyLiveFreeBusy: vi.fn(async () => ({ Free: true })),
        CreateHostOnlyEvent: vi.fn(async () => ({
          ExternalEventID: 'ext-fls-1',
          ExternalEventCreated: true,
          ICalUID: 'ical-fls-1@memberjunction.org',
          ConferenceURL: null,
          ConferenceStatus: 'NotApplicable' as const,
          CoreMeetingID: null,
          CommunicationProviderName: null,
        })),
        PatchEventAttendees: vi.fn(async () => undefined),
        UpdateOrCancelEvent: vi.fn(async () => undefined),
      };

      const cancelSvc = new BookingTransactionService(cancelProvider, adapter);
      const cancelRes = await cancelSvc.RescheduleOrCancelBooking({
        BookingID: BOOKING_ID,
        Operation: 'Cancel',
        Reason: 'Confidential HR reason',
        ContextUser: makeUser(),
      });
      expect(cancelRes.Success).toBe(true);
      expect(cancelledEvents).toHaveLength(1);
      expect(cancelledEvents[0]!.Reason).toBeNull();

      // R4-M1: DispatchDirectBooking with post-commit FieldSecurityError on InviteeEmail still succeeds cleanly!
      const flsDirectBooking: Record<string, unknown> = {
        ID: BOOKING_ID,
        Status: 'Confirmed',
        Revision: 1,
        OrganizerUserID: HOST_USER_ID,
        ExternalEventID: 'ext-fls-1',
        ICalUID: 'ical-fls-1@memberjunction.org',
        ConferenceURL: null,
        ConferenceStatus: 'NotApplicable',
        Save: vi.fn(async () => true),
      };
      Object.defineProperty(flsDirectBooking, 'InviteeEmail', {
        set() {
          // Writable on create, unreadable on read
        },
        get() {
          throw new Error('FieldSecurityError: InviteeEmail read denied');
        },
      });
      const directProvider = {
        EntityByName: () => undefined,
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Scheduling Bookings' && typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes(`ID='${BOOKING_ID}'`)) {
            return { Success: true, Results: [{ Status: 'Confirmed', Revision: 1 }] };
          }
          return { Success: true, Results: [] };
        }),
        GetEntityObject: vi.fn(async () => flsDirectBooking),
      } as unknown as IMetadataProvider;

      const directSvc = new BookingTransactionService(directProvider, adapter);
      const directRes = await directSvc.DispatchDirectBooking(
        {
          Title: 'FLS Post-Commit Guard',
          StartAtIso: futureIso(55, 16, 0),
          DurationMinutes: 30,
          InviteeName: 'Jane Doe',
          InviteeEmail: 'jane@acme.example',
          AnchorTimeZone: 'UTC',
          LocationMode: 'Custom',
          Origin: 'AgentAction',
        },
        makeUser(),
      );
      expect(directRes.Success).toBe(true);
    });

    it('dispatches OnBookingCreated for UI-role hosts under server-mediated Scheduling Bookings policy while enforcing host ownership and organizer FLS', async () => {
      const factory = useIsolatedClassFactory();
      const sysUser = makeUser(SYSTEM_USER_ID, 'System', { type: 'System' });
      vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
      const createdEvents: SchedulingBookingCreatedEvent[] = [];
      class UiHostHook extends BaseSchedulingBookingCreatedHandler {
        public override async OnBookingCreated(ev: SchedulingBookingCreatedEvent): Promise<void> {
          createdEvents.push(ev);
        }
      }
      factory.Register(BaseSchedulingBookingCreatedHandler, UiHostHook, 'UiHostHook', 100);

      const bookingStart = new Date(futureIso(60, 15, 0));
      const bookingEnd = new Date(futureIso(60, 15, 30));
      const persistedBooking: Record<string, unknown> = {
        ID: BOOKING_ID,
        EventTypeID: null,
        OrganizerUserID: HOST_USER_ID,
        AssignedHostUserIDsJSON: JSON.stringify([HOST_USER_ID]),
        Title: 'UI Host Discovery',
        StartAt: bookingStart,
        EndAt: bookingEnd,
        AnchorTimeZone: 'UTC',
        InviteeName: 'Jane Doe',
        InviteeEmail: 'jane@acme.example',
        AdditionalGuestsJSON: null,
        Origin: 'AgentAction',
        Status: 'Confirmed',
        Revision: 1,
        ExternalEventID: 'ext-ui-host-1',
        ICalUID: 'ical-ui-host-1@memberjunction.org',
        ConferenceURL: null,
        ConferenceStatus: 'NotApplicable',
        Load: vi.fn(async () => true),
        Save: vi.fn(async () => true),
      };

      const flsCheckedPrincipals: string[] = [];
      let permsMode: 'deny-ui' | 'null-error' = 'deny-ui';
      const uiRoleBookingEntity = {
        ID: BOOKING_ENTITY_ID,
        Name: 'MJ: Scheduling Bookings',
        FieldLevelSecurityApplies: true,
        // Mirrors shipped .unified-scheduling-entities.json: UI role has CanRead=false on MJ: Scheduling Bookings
        GetUserPermisions: (u: UserInfo) =>
          permsMode === 'null-error' ? null : { CanRead: u.Type === 'System' || u.Type === 'Owner' },
        // Organizer FLS denies InviteeEmail but allows Title/StartAt/etc., verifying principal identity!
        IsFieldReadableByUser: (field: string, u: UserInfo) => {
          flsCheckedPrincipals.push(u.ID);
          return field !== 'InviteeEmail';
        },
      } as unknown as EntityInfo;

      const provider = {
        EntityByName: (name: string) => (name === 'MJ: Scheduling Bookings' ? uiRoleBookingEntity : undefined),
        RunView: vi.fn(async (params: RunViewParams) => {
          if (params.EntityName === 'MJ: Users') {
            return { Success: true, Results: [{ ID: HOST_USER_ID, Name: 'Claire', Email: 'claire@example.test', Type: 'User', IsActive: true }] };
          }
          if (params.EntityName === 'MJ: User Roles') {
            return { Success: true, Results: [{ RoleID: 'ui-role-id', Role: 'UI' }] };
          }
          if (params.EntityName === 'MJ: Scheduling Bookings' && typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes(`ID='${BOOKING_ID}'`)) {
            return { Success: true, Results: [{ Status: 'Confirmed', Revision: 1 }] };
          }
          return { Success: true, Results: [] };
        }),
        GetEntityObject: vi.fn(async (_entityName: string, user?: UserInfo) => {
          // Verify the UI user (CanRead=false) was NEVER passed directly to GetEntityObject.Load(); server principal loads instead!
          if (user && user.Type !== 'System' && user.Type !== 'Owner') {
            return {
              ...persistedBooking,
              Load: vi.fn(async () => {
                throw new Error('User Does NOT have permission to Read MJ: Scheduling Bookings records.');
              }),
            };
          }
          return persistedBooking;
        }),
      } as unknown as IMetadataProvider;

      const adapter: ICalendarDispatchAdapter = {
        VerifyLiveFreeBusy: vi.fn(async () => ({ Free: true })),
        CreateHostOnlyEvent: vi.fn(async () => ({
          ExternalEventID: 'ext-ui-host-1',
          ExternalEventCreated: true,
          ICalUID: 'ical-ui-host-1@memberjunction.org',
          ConferenceURL: null,
          ConferenceStatus: 'NotApplicable' as const,
          CoreMeetingID: null,
          CommunicationProviderName: null,
        })),
        PatchEventAttendees: vi.fn(async () => undefined),
        UpdateOrCancelEvent: vi.fn(async () => undefined),
      };

      const svc = new BookingTransactionService(provider, adapter);
      const res = await svc.DispatchDirectBooking(
        {
          Title: 'UI Host Discovery',
          StartAtIso: bookingStart.toISOString(),
          DurationMinutes: 30,
          InviteeName: 'Jane Doe',
          InviteeEmail: 'jane@acme.example',
          AnchorTimeZone: 'UTC',
          LocationMode: 'Custom',
          Origin: 'AgentAction',
        },
        makeUser(HOST_USER_ID, 'Claire', { type: 'User' }),
      );
      expect(res.Success).toBe(true);
      expect(createdEvents).toHaveLength(1);
      expect(createdEvents[0]!.BookingID).toBe(BOOKING_ID);
      expect(createdEvents[0]!.OrganizerUserID).toBe(HOST_USER_ID);
      // Organizer FLS denied InviteeEmail and was evaluated strictly against HOST_USER_ID (not System)!
      expect(createdEvents[0]!.Attendees).toEqual([]);
      expect(flsCheckedPrincipals.length).toBeGreaterThan(0);
      expect(flsCheckedPrincipals.every((id) => id === HOST_USER_ID)).toBe(true);

      // R11-M1: GetUserPermisions() returning null MUST fail closed (never elevate to server-mediated path)!
      createdEvents.length = 0;
      permsMode = 'null-error';
      await svc.DispatchDirectBooking(
        {
          Title: 'Null Perms Fail Closed',
          StartAtIso: bookingStart.toISOString(),
          DurationMinutes: 30,
          InviteeName: 'Jane Doe',
          InviteeEmail: 'jane@acme.example',
          AnchorTimeZone: 'UTC',
          LocationMode: 'Custom',
          Origin: 'AgentAction',
        },
        makeUser(HOST_USER_ID, 'Claire', { type: 'User' }),
      );
      expect(createdEvents).toHaveLength(0);

      // R11-L1: Mismatched persisted OrganizerUserID MUST fail closed (never dispatch hook for another host's booking)!
      permsMode = 'deny-ui';
      const origLoad = persistedBooking['Load'] as () => Promise<boolean>;
      persistedBooking['Load'] = vi.fn(async () => {
        persistedBooking['OrganizerUserID'] = OTHER_HOST_ID;
        return origLoad();
      });
      await svc.DispatchDirectBooking(
        {
          Title: 'Mismatched Owner Fail Closed',
          StartAtIso: bookingStart.toISOString(),
          DurationMinutes: 30,
          InviteeName: 'Jane Doe',
          InviteeEmail: 'jane@acme.example',
          AnchorTimeZone: 'UTC',
          LocationMode: 'Custom',
          Origin: 'AgentAction',
        },
        makeUser(HOST_USER_ID, 'Claire', { type: 'User' }),
      );
      expect(createdEvents).toHaveLength(0);
    });
  });
});
