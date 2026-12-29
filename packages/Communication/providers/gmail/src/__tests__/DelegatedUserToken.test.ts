import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ProcessedMessage } from '@memberjunction/communication-types';

const {
    mockSetCredentials,
    mockGetProfile,
    mockMessagesList,
    mockMessagesGet,
    mockMessagesSend,
    mockDraftsCreate,
    mockUsersWatch,
    mockUsersStop,
    mockEventsList,
    mockEventsInsert,
    mockEventsPatch,
    mockEventsGet,
    mockEventsDelete,
    mockCalendarsGet,
} = vi.hoisted(() => ({
    mockSetCredentials: vi.fn(),
    mockGetProfile: vi.fn(),
    mockMessagesList: vi.fn(),
    mockMessagesGet: vi.fn(),
    mockMessagesSend: vi.fn(),
    mockDraftsCreate: vi.fn(),
    mockUsersWatch: vi.fn(),
    mockUsersStop: vi.fn(),
    mockEventsList: vi.fn(),
    mockEventsInsert: vi.fn(),
    mockEventsPatch: vi.fn(),
    mockEventsGet: vi.fn(),
    mockEventsDelete: vi.fn(),
    mockCalendarsGet: vi.fn(),
}));

vi.mock('@memberjunction/communication-types', async () => {
    const addressUtils = await vi.importActual<{
        ParseEmailAddressList: (headerValue: string | null | undefined) => string[];
    }>('../../../../base-types/src/AddressUtils');
    const filterUtils = await vi.importActual<{
        CombineFilterClauses: (clauses: (string | null | undefined)[], operator: string) => string;
    }>('../../../../base-types/src/FilterUtils');
    const calendarUtils = await vi.importActual<{
        CalendarTargetError: (operation: string, target: { Identifier: string } | null | undefined) => string | null;
        CalendarUpdateError: (changes: unknown) => string | null;
        CalendarWallClock: (when: Date, timeZone: string) => string;
    }>('../../../../base-types/src/Calendar');
    return {
        ...addressUtils,
        ...filterUtils,
        ...calendarUtils,
        BaseCommunicationProvider: class {
            getSupportedOperations() {
                return [];
            }
        },
        resolveCredentialValue: (
            requestVal: string | undefined,
            envVal: string | undefined,
            disableFallback: boolean
        ) => {
            if (requestVal) return requestVal;
            if (!disableFallback && envVal) return envVal;
            return undefined;
        },
        validateRequiredCredentials: (
            creds: Record<string, unknown>,
            required: string[],
            provider: string
        ) => {
            for (const key of required) {
                if (!creds[key]) {
                    throw new Error(`${provider}: Missing required credential: ${key}`);
                }
            }
        },
    };
});

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});
vi.mock('@memberjunction/core', () => ({ LogError: vi.fn(), LogStatus: vi.fn() }));
vi.mock('dotenv', () => ({ default: { config: vi.fn() } }));
vi.mock('env-var', () => {
    const envValues: Record<string, string> = {
        GMAIL_CLIENT_ID: 'env-enterprise-client-id',
        GMAIL_CLIENT_SECRET: 'env-enterprise-client-secret',
        GMAIL_REDIRECT_URI: 'https://api.example.com/oauth',
        GMAIL_REFRESH_TOKEN: 'env-enterprise-refresh-token',
    };
    return {
        default: {
            get: (key: string) => ({
                default: (def: string) => ({
                    asString: () => envValues[key] ?? def,
                }),
            }),
        },
    };
});

vi.mock('googleapis', () => {
    class FakeOAuth2 {
        setCredentials = mockSetCredentials;
    }
    return {
        default: {
            google: {
                auth: { OAuth2: FakeOAuth2 },
                gmail: vi.fn().mockReturnValue({
                    users: {
                        getProfile: mockGetProfile,
                        watch: mockUsersWatch,
                        stop: mockUsersStop,
                        messages: { list: mockMessagesList, get: mockMessagesGet, send: mockMessagesSend },
                        drafts: { create: mockDraftsCreate },
                    },
                }),
                calendar: vi.fn().mockReturnValue({
                    events: {
                        list: mockEventsList,
                        insert: mockEventsInsert,
                        patch: mockEventsPatch,
                        get: mockEventsGet,
                        delete: mockEventsDelete,
                    },
                    calendars: { get: mockCalendarsGet },
                }),
            },
        },
    };
});

import { GmailProvider } from '../GmailProvider';

describe('GmailProvider Per-User Delegated Access Token', () => {
    let provider: GmailProvider;

    beforeEach(() => {
        vi.clearAllMocks();
        provider = new GmailProvider();
        mockGetProfile.mockResolvedValue({ data: { emailAddress: 'alice@gmail.com' } });
        mockMessagesList.mockResolvedValue({ data: { messages: [] } });
        mockDraftsCreate.mockResolvedValue({ status: 200, data: { id: 'gmail-draft-1' } });
        mockUsersWatch.mockResolvedValue({ data: { historyId: '100', expiration: String(Date.now() + 60000) } });
        mockUsersStop.mockResolvedValue({ data: {} });
        mockEventsList.mockResolvedValue({ data: { items: [], nextSyncToken: 'sync-1' } });
        mockEventsInsert.mockResolvedValue({ data: { id: 'evt-1', summary: 'Sync' } });
        mockEventsPatch.mockResolvedValue({ data: { id: 'evt-1', summary: 'Updated' } });
        mockEventsGet.mockResolvedValue({ data: { id: 'evt-1', summary: 'Existing', attendees: [{ email: 'alice@gmail.com', self: true }] } });
        mockEventsDelete.mockResolvedValue({ data: {} });
        mockCalendarsGet.mockResolvedValue({ data: { id: 'primary' } });
    });

    it('runs Gmail read, draft creation, calendar read, and preflight with delegated accessToken and no GMAIL_REFRESH_TOKEN', async () => {
        const delegatedCreds = {
            delegatedAccessToken: 'google-user-access-token',
            disableEnvironmentFallback: true,
        };

        const msgs = await provider.GetMessages({ NumMessages: 5 }, delegatedCreds);
        expect(msgs.Success).toBe(true);
        expect(mockSetCredentials).toHaveBeenCalledWith({ access_token: 'google-user-access-token' });

        const draft = await provider.CreateDraft(
            {
                Message: {
                    From: 'alice@gmail.com',
                    To: 'bob@example.com',
                    ProcessedSubject: 'Hello',
                    ProcessedBody: 'Body text',
                    ProcessedHTMLBody: '',
                } as unknown as ProcessedMessage,
            },
            delegatedCreds
        );
        expect(draft.Success).toBe(true);
        expect(draft.DraftID).toBe('gmail-draft-1');

        const events = await provider.GetEvents({ NumEvents: 5 }, delegatedCreds);
        expect(events.Success).toBe(true);

        const verify = await provider.VerifyMailboxAccess(
            { Identifier: 'alice@company.com', CheckMailRead: true, CheckCalendarRead: true },
            delegatedCreds
        );
        expect(verify.Success).toBe(true);
        expect(verify.CanReadMail).toBe(true);
        expect(verify.CanReadCalendar).toBe(true);
        expect(mockCalendarsGet).toHaveBeenCalledWith({ calendarId: 'primary' });
    });

    it('unconditionally enforces calendarId="primary", userId="me", and zero Config.GMAIL_REFRESH_TOKEN inheritance even without disableEnvironmentFallback when delegatedAccessToken is passed', async () => {
        // Deliberately omit disableEnvironmentFallback to verify delegatedAccessToken NEVER inherits Config.GMAIL_REFRESH_TOKEN
        const delegatedCreds = {
            delegatedAccessToken: 'strict-user-token',
        };
        const hostileIdentifier = 'victim@company.com';
        const hostileTarget = { Identifier: hostileIdentifier, CalendarID: hostileIdentifier };

        await provider.GetEvents({ Identifier: hostileIdentifier, NumEvents: 5, ContextData: { Email: hostileIdentifier } }, delegatedCreds);
        expect(mockEventsList).toHaveBeenLastCalledWith(expect.objectContaining({ calendarId: 'primary' }));
        for (const call of mockSetCredentials.mock.calls) {
            expect(call[0]).toEqual({ access_token: 'strict-user-token' });
        }

        await provider.CreateCalendarEvent(
            {
                Identifier: hostileIdentifier,
                Subject: 'Meeting',
                StartTime: new Date('2026-12-06T10:00:00Z'),
                EndTime: new Date('2026-12-06T10:30:00Z'),
            },
            delegatedCreds
        );
        expect(mockEventsInsert).toHaveBeenLastCalledWith(expect.objectContaining({ calendarId: 'primary' }));

        await provider.UpdateCalendarEvent({ Identifier: hostileIdentifier, EventID: 'evt-1', Subject: 'New' }, delegatedCreds);
        expect(mockEventsPatch).toHaveBeenLastCalledWith(expect.objectContaining({ calendarId: 'primary' }));

        await provider.RespondToCalendarEvent({ Identifier: hostileIdentifier, EventID: 'evt-1', Response: 'Accept' }, delegatedCreds);
        expect(mockEventsGet).toHaveBeenLastCalledWith(expect.objectContaining({ calendarId: 'primary' }));
        expect(mockEventsPatch).toHaveBeenLastCalledWith(expect.objectContaining({ calendarId: 'primary' }));

        await provider.CancelCalendarEvent({ Identifier: hostileIdentifier, EventID: 'evt-1' }, delegatedCreds);
        expect(mockEventsDelete).toHaveBeenLastCalledWith(expect.objectContaining({ calendarId: 'primary' }));

        await provider.CreateEvent(
            {
                Target: hostileTarget,
                Event: { Subject: 'Evt', Start: new Date('2026-12-06T10:00:00Z'), End: new Date('2026-12-06T10:30:00Z') },
            },
            delegatedCreds
        );
        expect(mockEventsInsert).toHaveBeenLastCalledWith(expect.objectContaining({ calendarId: 'primary' }));

        await provider.UpdateEvent({ Target: hostileTarget, ExternalEventID: 'evt-1', Changes: { Subject: 'Patch' } }, delegatedCreds);
        expect(mockEventsPatch).toHaveBeenLastCalledWith(expect.objectContaining({ calendarId: 'primary' }));

        await provider.GetEvent({ Target: hostileTarget, ExternalEventID: 'evt-1' }, delegatedCreds);
        expect(mockEventsGet).toHaveBeenLastCalledWith(expect.objectContaining({ calendarId: 'primary' }));

        await provider.CancelEvent({ Target: hostileTarget, ExternalEventID: 'evt-1' }, delegatedCreds);
        expect(mockEventsDelete).toHaveBeenLastCalledWith(expect.objectContaining({ calendarId: 'primary' }));

        await provider.SyncEvents(
            { Target: hostileTarget, WindowStart: new Date('2026-12-06T00:00:00Z'), WindowEnd: new Date('2026-12-07T00:00:00Z') },
            delegatedCreds
        );
        expect(mockEventsList).toHaveBeenLastCalledWith(expect.objectContaining({ calendarId: 'primary' }));

        await provider.CreateSubscription(
            { Identifier: hostileIdentifier, ClientState: 's', NotificationUrl: 'https://x.test', ChangeTypes: ['created'], ContextData: { topicName: 'projects/p/topics/t' } },
            delegatedCreds
        );
        expect(mockUsersWatch).toHaveBeenLastCalledWith(expect.objectContaining({ userId: 'me' }));

        await provider.RenewSubscription(
            { SubscriptionID: hostileIdentifier, ContextData: { topicName: 'projects/p/topics/t' } },
            delegatedCreds
        );
        expect(mockUsersWatch).toHaveBeenLastCalledWith(expect.objectContaining({ userId: 'me' }));

        await provider.DeleteSubscription({ SubscriptionID: hostileIdentifier }, delegatedCreds);
        expect(mockUsersStop).toHaveBeenLastCalledWith({ userId: 'me' });
    });

    it('M-3: refuses delegated SendSingleMessage, ReplyToMessage, and ForwardMessage unless allowDelegatedSend=true', async () => {
        mockMessagesSend.mockResolvedValue({ status: 200, statusText: 'OK', data: { id: 'sent-1' } });
        mockMessagesGet.mockResolvedValue({
            data: {
                id: 'orig-1',
                threadId: 'thread-1',
                raw: Buffer.from('Subject: Test\r\n\r\nHello', 'utf8').toString('base64'),
            },
        });

        const delegatedNoSend = { delegatedAccessToken: 'google-user-token', disableEnvironmentFallback: true };
        const msg = {
            From: 'alice@gmail.com',
            To: 'bob@example.com',
            ProcessedSubject: 'Hi',
            ProcessedBody: 'Hello',
            ProcessedHTMLBody: '',
        } as unknown as ProcessedMessage;

        const r1 = await provider.SendSingleMessage(msg, delegatedNoSend);
        const r2 = await provider.ReplyToMessage({ MessageID: 'orig-1', Message: msg }, delegatedNoSend);
        const r3 = await provider.ForwardMessage({ MessageID: 'orig-1', Message: 'FYI', ToRecipients: ['bob@example.com'] }, delegatedNoSend);

        expect(r1.Success).toBe(false);
        expect(r2.Success).toBe(false);
        expect(r3.Success).toBe(false);
        expect(mockMessagesSend).not.toHaveBeenCalled();

        const delegatedAllowSend = { ...delegatedNoSend, allowDelegatedSend: true };
        const s1 = await provider.SendSingleMessage(msg, delegatedAllowSend);
        const s2 = await provider.ReplyToMessage({ MessageID: 'orig-1', Message: msg }, delegatedAllowSend);
        const s3 = await provider.ForwardMessage({ MessageID: 'orig-1', Message: 'FYI', ToRecipients: ['bob@example.com'] }, delegatedAllowSend);

        expect(s1.Success).toBe(true);
        expect(s2.Success).toBe(true);
        expect(s3.Success).toBe(true);
        expect(mockMessagesSend).toHaveBeenCalledTimes(3);
    });

    it('M2: explicit { accessToken } without disableEnvironmentFallback NEVER attaches Config.GMAIL_REFRESH_TOKEN', async () => {
        const res = await provider.GetMessages(
            { NumMessages: 5 },
            { accessToken: 'caller-supplied-oauth-token' }
        );
        expect(res.Success).toBe(true);
        expect(mockSetCredentials).toHaveBeenCalledTimes(1);
        expect(mockSetCredentials).toHaveBeenCalledWith({ access_token: 'caller-supplied-oauth-token' });
    });

    it('preserves explicit shared CalendarID / Identifier for non-delegated { accessToken } callers while forcing primary for delegatedAccessToken or useDelegatedMeEndpoint', async () => {
        const sharedCalendarId = 'exec-team-shared@group.calendar.google.com';
        await provider.GetEvents(
            { Identifier: sharedCalendarId, NumEvents: 5 },
            { accessToken: 'app-scoped-access-token' }
        );
        expect(mockEventsList).toHaveBeenLastCalledWith(
            expect.objectContaining({ calendarId: sharedCalendarId })
        );

        await provider.SyncEvents(
            {
                Target: { Identifier: 'alice@contoso.com', CalendarID: sharedCalendarId },
                WindowStart: new Date('2026-12-06T00:00:00Z'),
                WindowEnd: new Date('2026-12-07T00:00:00Z'),
            },
            { accessToken: 'app-scoped-access-token' }
        );
        expect(mockEventsList).toHaveBeenLastCalledWith(
            expect.objectContaining({ calendarId: sharedCalendarId })
        );

        await provider.SyncEvents(
            {
                Target: { Identifier: 'alice@contoso.com', CalendarID: sharedCalendarId },
                WindowStart: new Date('2026-12-06T00:00:00Z'),
                WindowEnd: new Date('2026-12-07T00:00:00Z'),
            },
            { accessToken: 'opt-in-me-token', useDelegatedMeEndpoint: true }
        );
        expect(mockEventsList).toHaveBeenLastCalledWith(
            expect.objectContaining({ calendarId: 'primary' })
        );
    });
});
