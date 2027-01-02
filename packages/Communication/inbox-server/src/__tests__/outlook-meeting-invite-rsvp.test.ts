import { describe, it, expect, vi, afterEach } from 'vitest';
import { BaseEntity, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
} from '@memberjunction/core-entities';
import type { InboxMeetingInviteModel } from '@memberjunction/inbox-core';
import {
  FormatGraphRecurrenceSummary,
  InboxRespondToMeetingInviteServerOperation,
  InboxService,
  IsOutlookEventMessageSource,
  OutlookGraphInboxProvider,
  ParseOutlookGraphEventMessage,
  type InboxChannelProviderContext,
} from '../index.js';

const USER_CLAIRE_ID = '11111111-1111-4111-8111-111111111111';
const CT_OUTLOOK_ID = '33333333-3333-4333-8333-333333333331';
const ACCT_OUTLOOK_ID = '44444444-4444-4444-8444-444444444441';
const THR_INVITE_ID = '55555555-5555-4555-8555-555555555551';
const MSG_INVITE_ID = '66666666-6666-4666-8666-666666666661';
const TEST_HMAC_SECRET = 'icf-test-hmac-secret-for-meeting-rsvp-2026';

function makeUser(id: string, name: string, email: string): UserInfo {
  return {
    ID: id,
    Name: name,
    Email: email,
    Type: 'User',
    UserRoles: [],
  } as unknown as UserInfo;
}

function makeOutlookContext(): InboxChannelProviderContext {
  const user = makeUser(USER_CLAIRE_ID, 'Claire Dubois', 'claire@cheese-federation.org');
  return {
    Provider: {
      EntityByName: () => undefined,
      CurrentUser: user,
    } as unknown as IMetadataProvider,
    Principal: { UserID: USER_CLAIRE_ID, ContextUser: user, IsSystem: false },
    ChannelType: {
      ID: CT_OUTLOOK_ID,
      Name: 'OutlookGraph',
      DriverClass: 'OutlookGraph',
      IsActive: true,
    } as unknown as MJInboxChannelTypeEntity,
    Account: {
      ID: ACCT_OUTLOOK_ID,
      ChannelTypeID: CT_OUTLOOK_ID,
      OwnerUserID: USER_CLAIRE_ID,
      DisplayLabel: 'Claire Outlook',
      AddressOrHandle: 'claire@cheese-federation.org',
      AccountScope: 'Personal',
      UserConnectedAccountID: 'uca-icf-outlook',
      IsActive: true,
    } as unknown as MJInboxAccountEntity,
    HmacSecret: TEST_HMAC_SECRET,
    InternalDomains: ['cheese-federation.org'],
  };
}

function createEntityStub<T extends Record<string, unknown>>(row: T): T & {
  GetAll: () => Record<string, unknown>;
  Save: () => Promise<boolean>;
  LatestResult?: { CompleteMessage?: string };
} {
  return Object.assign(row, {
    GetAll: () => ({ ...row }),
    Save: async () => true,
  });
}

describe('Outlook Graph Meeting Invite Parser & RSVP Pipeline', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('IsOutlookEventMessageSource & ParseOutlookGraphEventMessage', () => {
    it('detects Graph eventMessage subtypes and ignores plain email messages', () => {
      expect(IsOutlookEventMessageSource({ '@odata.type': '#microsoft.graph.eventMessageRequest' })).toBe(true);
      expect(IsOutlookEventMessageSource({ '@odata.type': '#microsoft.graph.eventMessageResponse' })).toBe(true);
      expect(IsOutlookEventMessageSource({ meetingMessageType: 'meetingRequest' })).toBe(true);
      expect(IsOutlookEventMessageSource({ '@odata.type': '#microsoft.graph.message', subject: 'Hello' })).toBe(false);
      expect(IsOutlookEventMessageSource({ meetingMessageType: 'none' })).toBe(false);
    });

    it('normalizes an expanded Graph eventMessage into InboxMeetingInviteModel', () => {
      const invite = ParseOutlookGraphEventMessage(
        {
          '@odata.type': '#microsoft.graph.eventMessageRequest',
          meetingMessageType: 'meetingRequest',
          meetingRequestType: 'newMeetingRequest',
          event: {
            id: 'AAMk-evt-icf-01',
            iCalUId: '040000008200E000@cheese-federation.org',
            subject: 'Gruyère Reserve Standards Call',
            start: { dateTime: '2026-12-29T14:00:00.0000000', timeZone: 'Central Standard Time' },
            end: { dateTime: '2026-12-29T15:00:00.0000000', timeZone: 'Central Standard Time' },
            isAllDay: false,
            location: { displayName: 'Microsoft Teams Meeting' },
            onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/icf-gruyere' },
            organizer: { emailAddress: { name: 'Marco Bellini', address: 'marco@cheese-federation.org' } },
            attendees: [
              {
                type: 'required',
                status: { response: 'notResponded' },
                emailAddress: { name: 'Claire Dubois', address: 'claire@cheese-federation.org' },
              },
              {
                type: 'optional',
                status: { response: 'accepted' },
                emailAddress: { name: 'Sofia Rossi', address: 'sofia@parma-guild.example' },
              },
            ],
            responseStatus: { response: 'notResponded' },
            recurrence: {
              pattern: { type: 'weekly', interval: 1, daysOfWeek: ['tuesday'] },
            },
          },
        },
        { SelfEmail: 'claire@cheese-federation.org' },
      );

      expect(invite).not.toBeNull();
      expect(invite?.EventID).toBe('AAMk-evt-icf-01');
      expect(invite?.Title).toBe('Gruyère Reserve Standards Call');
      expect(invite?.StartISO).toBe('2026-12-29T20:00:00.000Z');
      expect(invite?.EndISO).toBe('2026-12-29T21:00:00.000Z');
      expect(invite?.JoinUrl).toBe('https://teams.microsoft.com/l/meetup-join/icf-gruyere');
      expect(invite?.JoinProvider).toBe('Teams');
      expect(invite?.RecurrenceSummary).toBe('Every Tuesday');
      expect(invite?.MyResponseStatus).toBe('NotResponded');
      expect(invite?.MeetingMessageType).toBe('Request');
      expect(invite?.CanRespond).toBe(true);
      expect(invite?.Attendees).toHaveLength(2);
    });

    it('gracefully parses base eventMessage fields when $expand=event is unavailable', () => {
      const invite = ParseOutlookGraphEventMessage(
        {
          meetingMessageType: 'meetingCancelled',
          startDateTime: { dateTime: '2026-12-29T18:00:00.0000000', timeZone: 'UTC' },
          endDateTime: { dateTime: '2026-12-29T18:30:00.0000000', timeZone: 'UTC' },
          location: { displayName: 'Basel Tasting Room' },
          from: { emailAddress: { name: 'Marco Bellini', address: 'marco@cheese-federation.org' } },
        },
        { FallbackSubject: 'Cancelled: Basel Cellar Sync' },
      );

      expect(invite).not.toBeNull();
      expect(invite?.Title).toBe('Cancelled: Basel Cellar Sync');
      expect(invite?.MeetingMessageType).toBe('Cancellation');
      expect(invite?.CanRespond).toBe(false);
      expect(invite?.Location).toBe('Basel Tasting Room');
      expect(FormatGraphRecurrenceSummary({ pattern: { type: 'weekly', interval: 2, daysOfWeek: ['monday', 'wednesday'] } })).toBe(
        'Every 2 weeks on Monday, Wednesday',
      );
    });

    it('attributes Responder and ResponseVerb on meetingAccepted/TentativelyAccepted/Declined without misattributing msg.from as Organizer', () => {
      // Case 1: $expand=event unavailable — msg.from is the responder (Shankar), Organizer MUST stay undefined
      const acceptedWithoutEvent = ParseOutlookGraphEventMessage(
        {
          '@odata.type': '#microsoft.graph.eventMessageResponse',
          subject: 'Accepted: Chief of Staff and MJ Inbox - First Testing Group - Setup Call',
          meetingMessageType: 'meetingAccepted',
          responseType: 'accepted',
          startDateTime: { dateTime: '2026-12-29T18:00:00.0000000', timeZone: 'UTC' },
          endDateTime: { dateTime: '2026-12-29T18:30:00.0000000', timeZone: 'UTC' },
          from: { emailAddress: { name: 'Shankar Sundarajan', address: 'shankar@example.com' } },
        },
        { SelfEmail: 'amith@example.com' },
      );
      expect(acceptedWithoutEvent).not.toBeNull();
      expect(acceptedWithoutEvent?.MeetingMessageType).toBe('Response');
      expect(acceptedWithoutEvent?.ResponseVerb).toBe('Accepted');
      expect(acceptedWithoutEvent?.Responder).toEqual({
        Name: 'Shankar Sundarajan',
        Email: 'shankar@example.com',
      });
      expect(acceptedWithoutEvent?.Organizer).toBeUndefined();
      expect(acceptedWithoutEvent?.CanRespond).toBe(false);

      // Case 2: $expand=event present — Organizer is actual event organizer (Amith), Responder is Shankar
      const declinedWithEvent = ParseOutlookGraphEventMessage(
        {
          '@odata.type': '#microsoft.graph.eventMessageResponse',
          meetingMessageType: 'meetingDeclined',
          from: { emailAddress: { name: 'Shankar Sundarajan', address: 'shankar@example.com' } },
          event: {
            id: 'AAMk-evt-setup-01',
            iCalUId: 'uid-setup-01@example.com',
            subject: 'Chief of Staff and MJ Inbox - First Testing Group - Setup Call',
            start: { dateTime: '2026-12-29T18:00:00.0000000', timeZone: 'UTC' },
            end: { dateTime: '2026-12-29T18:30:00.0000000', timeZone: 'UTC' },
            organizer: { emailAddress: { name: 'Amith Nagarajan', address: 'amith@example.com' } },
            responseStatus: { response: 'organizer' },
          },
        },
        { SelfEmail: 'amith@example.com' },
      );
      expect(declinedWithEvent?.MeetingMessageType).toBe('Response');
      expect(declinedWithEvent?.ResponseVerb).toBe('Declined');
      expect(declinedWithEvent?.Organizer).toEqual({
        Name: 'Amith Nagarajan',
        Email: 'amith@example.com',
      });
      expect(declinedWithEvent?.Responder).toEqual({
        Name: 'Shankar Sundarajan',
        Email: 'shankar@example.com',
      });
      expect(declinedWithEvent?.CanRespond).toBe(false);

      // Case 3: Graph's documented enum typo `meetingTenativelyAccepted` on a raw list payload WITHOUT @odata.type or responseType
      const tentativeTypoRaw = ParseOutlookGraphEventMessage(
        {
          meetingMessageType: 'meetingTenativelyAccepted',
          startDateTime: { dateTime: '2026-12-29T18:00:00.0000000', timeZone: 'UTC' },
          endDateTime: { dateTime: '2026-12-29T18:30:00.0000000', timeZone: 'UTC' },
          from: { emailAddress: { name: 'Shankar Sundarajan', address: 'shankar@example.com' } },
        },
        { SelfEmail: 'amith@example.com' },
      );
      expect(tentativeTypoRaw?.MeetingMessageType).toBe('Response');
      expect(tentativeTypoRaw?.ResponseVerb).toBe('Tentative');
      expect(tentativeTypoRaw?.Responder).toEqual({
        Name: 'Shankar Sundarajan',
        Email: 'shankar@example.com',
      });
      expect(tentativeTypoRaw?.Organizer).toBeUndefined();
      expect(tentativeTypoRaw?.CanRespond).toBe(false);

      // Case 4: `meetingTentativelyAccepted` spelling with FallbackFrom when Graph omits from
      const tentativeResponse = ParseOutlookGraphEventMessage(
        {
          '@odata.type': '#microsoft.graph.eventMessageResponse',
          meetingMessageType: 'meetingTentativelyAccepted',
          startDateTime: { dateTime: '2026-12-29T18:00:00.0000000', timeZone: 'UTC' },
          endDateTime: { dateTime: '2026-12-29T18:30:00.0000000', timeZone: 'UTC' },
        },
        {
          SelfEmail: 'amith@example.com',
          FallbackFrom: { Name: 'Shankar Sundarajan', Email: 'shankar@example.com' },
        },
      );
      expect(tentativeResponse?.MeetingMessageType).toBe('Response');
      expect(tentativeResponse?.ResponseVerb).toBe('Tentative');
      expect(tentativeResponse?.Responder?.Name).toBe('Shankar Sundarajan');
      expect(tentativeResponse?.Organizer).toBeUndefined();
      expect(tentativeResponse?.CanRespond).toBe(false);
    });
  });

  describe('OutlookGraphInboxProvider.RespondToCalendarEvent', () => {
    it('POSTs accept / tentativelyAccept / decline to Graph /me/events/{eventId} with sendResponse: true', async () => {
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: 'uca-icf-outlook',
        AccessToken: 'delegated-token-123',
        ExternalEmail: 'claire@cheese-federation.org',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(null, { status: 202, statusText: 'Accepted' }),
      );

      const provider = new OutlookGraphInboxProvider();
      const ctx = makeOutlookContext();

      const res = await provider.RespondToCalendarEvent(ctx, {
        ThreadProviderID: 'conv-1',
        EventID: 'AAMk-evt-icf-01',
        Response: 'TentativelyAccept',
        Comment: 'May join 5 minutes late.',
      });

      expect(res.Success).toBe(true);
      expect(res.EventID).toBe('AAMk-evt-icf-01');
      expect(res.Response).toBe('TentativelyAccept');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [calledUrl, init] = fetchSpy.mock.calls[0]!;
      expect(String(calledUrl)).toBe(
        'https://graph.microsoft.com/v1.0/me/events/AAMk-evt-icf-01/tentativelyAccept',
      );
      expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toEqual({
        sendResponse: true,
        comment: 'May join 5 minutes late.',
      });
    });

    it('returns an actionable Calendars.ReadWrite error on Graph HTTP 403', async () => {
      vi.spyOn(
        DefaultUserDelegatedOAuthTokenResolver.prototype,
        'ResolveTokenForCommunicationProvider',
      ).mockResolvedValue({
        ConnectedAccountID: 'uca-icf-outlook',
        AccessToken: 'delegated-token-123',
        ExternalEmail: 'claire@cheese-federation.org',
      } as Awaited<ReturnType<DefaultUserDelegatedOAuthTokenResolver['ResolveTokenForCommunicationProvider']>>);

      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response('Access is denied', { status: 403, statusText: 'Forbidden' }),
      );

      const provider = new OutlookGraphInboxProvider();
      const res = await provider.RespondToCalendarEvent(makeOutlookContext(), {
        ThreadProviderID: 'conv-1',
        EventID: 'AAMk-evt-icf-01',
        Response: 'Accept',
      });

      expect(res.Success).toBe(false);
      expect(res.ErrorMessage).toContain('Calendars.ReadWrite');
    });
  });

  describe('InboxService.RespondToMeetingInvite', () => {
    it('persists updated MyResponseStatus + matching attendee status while preserving existing MetadataJSON keys', async () => {
      const user = makeUser(USER_CLAIRE_ID, 'Claire Dubois', 'claire@cheese-federation.org');
      const initialInvite: InboxMeetingInviteModel = {
        EventID: 'AAMk-evt-icf-01',
        Title: 'ICF Board Tasting',
        StartISO: '2026-12-29T20:00:00.000Z',
        EndISO: '2026-12-29T20:30:00.000Z',
        Organizer: { Name: 'Marco Bellini', Email: 'marco@cheese-federation.org' },
        Attendees: [
          { Name: 'Claire Dubois', Email: 'claire@cheese-federation.org', Type: 'Required', ResponseStatus: 'NotResponded' },
        ],
        MyResponseStatus: 'NotResponded',
        MeetingMessageType: 'Request',
        CanRespond: true,
      };

      const msgEntity = createEntityStub({
        ID: MSG_INVITE_ID,
        ThreadID: THR_INVITE_ID,
        AccountID: ACCT_OUTLOOK_ID,
        ProviderMessageID: 'graph-msg-1',
        IsDraft: false,
        MetadataJSON: JSON.stringify({
          internetMessageId: '<icf-msg-1@cheese-federation.org>',
          meetingInvite: initialInvite,
        }),
      });
      const thrEntity = createEntityStub({
        ID: THR_INVITE_ID,
        AccountID: ACCT_OUTLOOK_ID,
        OwnerUserID: USER_CLAIRE_ID,
        ProviderThreadID: 'conv-icf-1',
      });
      const acctEntity = createEntityStub({
        ID: ACCT_OUTLOOK_ID,
        ChannelTypeID: CT_OUTLOOK_ID,
        OwnerUserID: USER_CLAIRE_ID,
        DisplayLabel: 'Claire Outlook',
        AddressOrHandle: 'claire@cheese-federation.org',
        AccountScope: 'Personal',
        IsActive: true,
      });
      const ctEntity = createEntityStub({
        ID: CT_OUTLOOK_ID,
        Name: 'OutlookGraph',
        DriverClass: 'OutlookGraph',
        IsActive: true,
      });

      const mockProvider = {
        CurrentUser: user,
        EntityByName: () => undefined,
        RunView: vi.fn(async (params: { EntityName: string }) => {
          if (params.EntityName === 'MJ: Inbox Messages') return { Success: true, Results: [msgEntity] };
          if (params.EntityName === 'MJ: Inbox Threads') return { Success: true, Results: [thrEntity] };
          if (params.EntityName === 'MJ: Inbox Accounts') return { Success: true, Results: [acctEntity] };
          if (params.EntityName === 'MJ: Inbox Channel Types') return { Success: true, Results: [ctEntity] };
          return { Success: true, Results: [] };
        }),
      } as unknown as IMetadataProvider;

      const service = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
      const respondSpy = vi.fn(async () => ({
        Success: true,
        EventID: 'AAMk-evt-icf-01',
        Response: 'Accept' as const,
      }));
      vi.spyOn(service.ChannelRegistry, 'ResolveDriver').mockReturnValue({
        DriverClass: 'OutlookGraph',
        RespondToCalendarEvent: respondSpy,
      } as unknown as ReturnType<InboxService['ChannelRegistry']['ResolveDriver']>);
      vi.spyOn(
        service as unknown as {
          loadThreadWithAgentBinding: () => Promise<{
            Status: 'ok';
            Thread: Record<string, unknown>;
            IsSharedGrant: boolean;
            Account: Record<string, unknown>;
          }>;
        },
        'loadThreadWithAgentBinding',
      ).mockResolvedValue({
        Status: 'ok',
        Thread: thrEntity,
        IsSharedGrant: false,
        Account: acctEntity,
      });

      const res = await service.RespondToMeetingInvite(mockProvider, user, {
        MessageID: MSG_INVITE_ID,
        Response: 'Accept',
      });

      expect(res.Success).toBe(true);
      expect(res.PropagatedToSource).toBe(true);
      expect(res.MeetingInvite?.MyResponseStatus).toBe('Accepted');
      expect(res.MeetingInvite?.Attendees[0]?.ResponseStatus).toBe('Accepted');
      expect(respondSpy).toHaveBeenCalledTimes(1);

      const savedMeta = JSON.parse(msgEntity.MetadataJSON) as {
        internetMessageId: string;
        meetingInvite: InboxMeetingInviteModel;
      };
      expect(savedMeta.internetMessageId).toBe('<icf-msg-1@cheese-federation.org>');
      expect(savedMeta.meetingInvite.MyResponseStatus).toBe('Accepted');
    });

    it('rejects invalid RSVP actions cleanly inside Inbox.RespondToMeetingInvite remote operation', async () => {
      const op = new InboxRespondToMeetingInviteServerOperation();
      const user = makeUser(USER_CLAIRE_ID, 'Claire Dubois', 'claire@cheese-federation.org');
      const mockProvider = { CurrentUser: user } as unknown as IMetadataProvider;
      const result = await (op as unknown as {
        InternalExecute: (input: unknown, provider: IMetadataProvider, user: UserInfo) => Promise<{ Success: boolean; ErrorMessage?: string }>;
      }).InternalExecute(
        { MessageID: MSG_INVITE_ID, Response: 'MaybeLater' },
        mockProvider,
        user,
      );
      expect(result.Success).toBe(false);
      expect(result.ErrorMessage).toContain('Invalid CalendarResponse');
    });

    it('blocks visibility-only shared non-owners from RSVPing on a personal mailbox', async () => {
      const nonOwnerUser = makeUser('11111111-1111-4111-8111-111111111999', 'Henrik Lindqvist', 'henrik@cheese-federation.org');
      const initialInvite: InboxMeetingInviteModel = {
        EventID: 'AAMk-evt-icf-personal-02',
        Title: 'Claire 1:1 Tasting Calibration',
        StartISO: '2026-12-29T20:00:00.000Z',
        EndISO: '2026-12-29T20:30:00.000Z',
        Attendees: [],
        MyResponseStatus: 'NotResponded',
        MeetingMessageType: 'Request',
        CanRespond: true,
      };
      const msgEntity = createEntityStub({
        ID: MSG_INVITE_ID,
        ThreadID: THR_INVITE_ID,
        AccountID: ACCT_OUTLOOK_ID,
        ProviderMessageID: 'graph-msg-2',
        IsDraft: false,
        MetadataJSON: JSON.stringify({ meetingInvite: initialInvite }),
      });
      const thrEntity = createEntityStub({
        ID: THR_INVITE_ID,
        AccountID: ACCT_OUTLOOK_ID,
        OwnerUserID: USER_CLAIRE_ID,
        ProviderThreadID: 'conv-icf-2',
      });
      const acctEntity = createEntityStub({
        ID: ACCT_OUTLOOK_ID,
        ChannelTypeID: CT_OUTLOOK_ID,
        OwnerUserID: USER_CLAIRE_ID,
        DisplayLabel: 'Claire Personal Outlook',
        AddressOrHandle: 'claire@cheese-federation.org',
        AccountScope: 'Personal',
        IsActive: true,
      });
      const mockProvider = {
        CurrentUser: nonOwnerUser,
        EntityByName: () => undefined,
        RunView: vi.fn(async (params: { EntityName: string }) => {
          if (params.EntityName === 'MJ: Inbox Messages') return { Success: true, Results: [msgEntity] };
          if (params.EntityName === 'MJ: Inbox Accounts') return { Success: true, Results: [acctEntity] };
          return { Success: true, Results: [] };
        }),
      } as unknown as IMetadataProvider;

      const service = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
      const respondSpy = vi.fn();
      vi.spyOn(service.ChannelRegistry, 'ResolveDriver').mockReturnValue({
        DriverClass: 'OutlookGraph',
        RespondToCalendarEvent: respondSpy,
      } as unknown as ReturnType<InboxService['ChannelRegistry']['ResolveDriver']>);
      vi.spyOn(
        service as unknown as {
          loadThreadWithAgentBinding: () => Promise<{
            Status: 'ok';
            Thread: Record<string, unknown>;
            IsSharedGrant: boolean;
            Account: Record<string, unknown>;
          }>;
        },
        'loadThreadWithAgentBinding',
      ).mockResolvedValue({
        Status: 'ok',
        Thread: thrEntity,
        IsSharedGrant: true,
        Account: acctEntity,
      });

      const res = await service.RespondToMeetingInvite(mockProvider, nonOwnerUser, {
        MessageID: MSG_INVITE_ID,
        Response: 'Accept',
      });

      expect(res.Success).toBe(false);
      expect(res.PropagatedToSource).toBe(false);
      expect(respondSpy).not.toHaveBeenCalled();
    });

    it('returns Success with Warning (not failure rollback) when provider RSVP succeeds but local Save fails', async () => {
      const user = makeUser(USER_CLAIRE_ID, 'Claire Dubois', 'claire@cheese-federation.org');
      const initialInvite: InboxMeetingInviteModel = {
        EventID: 'AAMk-evt-icf-savefail-03',
        Title: 'ICF Packaging Board',
        StartISO: '2026-12-29T20:00:00.000Z',
        EndISO: '2026-12-29T20:30:00.000Z',
        Attendees: [
          { Name: 'Claire Dubois', Email: 'claire@cheese-federation.org', Type: 'Required', ResponseStatus: 'NotResponded' },
        ],
        MyResponseStatus: 'NotResponded',
        MeetingMessageType: 'Request',
        CanRespond: true,
      };
      const msgEntity = createEntityStub({
        ID: MSG_INVITE_ID,
        ThreadID: THR_INVITE_ID,
        AccountID: ACCT_OUTLOOK_ID,
        ProviderMessageID: 'graph-msg-3',
        IsDraft: false,
        MetadataJSON: JSON.stringify({ meetingInvite: initialInvite }),
      });
      msgEntity.Save = vi.fn(async () => false);
      msgEntity.LatestResult = { CompleteMessage: 'Transient DB deadlock' };
      const thrEntity = createEntityStub({
        ID: THR_INVITE_ID,
        AccountID: ACCT_OUTLOOK_ID,
        OwnerUserID: USER_CLAIRE_ID,
        ProviderThreadID: 'conv-icf-3',
      });
      const acctEntity = createEntityStub({
        ID: ACCT_OUTLOOK_ID,
        ChannelTypeID: CT_OUTLOOK_ID,
        OwnerUserID: USER_CLAIRE_ID,
        DisplayLabel: 'Claire Outlook',
        AddressOrHandle: 'claire@cheese-federation.org',
        AccountScope: 'Personal',
        IsActive: true,
      });
      const ctEntity = createEntityStub({
        ID: CT_OUTLOOK_ID,
        Name: 'OutlookGraph',
        DriverClass: 'OutlookGraph',
        IsActive: true,
      });
      const mockProvider = {
        CurrentUser: user,
        EntityByName: () => undefined,
        RunView: vi.fn(async (params: { EntityName: string }) => {
          if (params.EntityName === 'MJ: Inbox Messages') return { Success: true, Results: [msgEntity] };
          if (params.EntityName === 'MJ: Inbox Accounts') return { Success: true, Results: [acctEntity] };
          if (params.EntityName === 'MJ: Inbox Channel Types') return { Success: true, Results: [ctEntity] };
          return { Success: true, Results: [] };
        }),
      } as unknown as IMetadataProvider;

      const service = new InboxService({ HmacSecret: TEST_HMAC_SECRET });
      vi.spyOn(service.ChannelRegistry, 'ResolveDriver').mockReturnValue({
        DriverClass: 'OutlookGraph',
        RespondToCalendarEvent: vi.fn(async () => ({
          Success: true,
          EventID: 'AAMk-evt-icf-savefail-03',
          Response: 'Accept' as const,
        })),
      } as unknown as ReturnType<InboxService['ChannelRegistry']['ResolveDriver']>);
      vi.spyOn(
        service as unknown as {
          loadThreadWithAgentBinding: () => Promise<{
            Status: 'ok';
            Thread: Record<string, unknown>;
            IsSharedGrant: boolean;
            Account: Record<string, unknown>;
          }>;
        },
        'loadThreadWithAgentBinding',
      ).mockResolvedValue({
        Status: 'ok',
        Thread: thrEntity,
        IsSharedGrant: false,
        Account: acctEntity,
      });

      const res = await service.RespondToMeetingInvite(mockProvider, user, {
        MessageID: MSG_INVITE_ID,
        Response: 'Accept',
      });

      expect(res.Success).toBe(true);
      expect(res.PropagatedToSource).toBe(true);
      expect(res.MeetingInvite?.MyResponseStatus).toBe('Accepted');
      expect(res.Warning).toContain('local cache sync failed');
    });
  });
});
