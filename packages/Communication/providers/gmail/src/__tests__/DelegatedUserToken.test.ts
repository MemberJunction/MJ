import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ProcessedMessage } from '@memberjunction/communication-types';

const {
    mockSetCredentials,
    mockGetProfile,
    mockMessagesList,
    mockMessagesGet,
    mockDraftsCreate,
    mockEventsList,
    mockCalendarsGet,
} = vi.hoisted(() => ({
    mockSetCredentials: vi.fn(),
    mockGetProfile: vi.fn(),
    mockMessagesList: vi.fn(),
    mockMessagesGet: vi.fn(),
    mockDraftsCreate: vi.fn(),
    mockEventsList: vi.fn(),
    mockCalendarsGet: vi.fn(),
}));

vi.mock('@memberjunction/communication-types', async () => {
    const addressUtils = await vi.importActual<{
        ParseEmailAddressList: (headerValue: string | null | undefined) => string[];
    }>('../../../../base-types/src/AddressUtils');
    const filterUtils = await vi.importActual<{
        CombineFilterClauses: (clauses: (string | null | undefined)[], operator: string) => string;
    }>('../../../../base-types/src/FilterUtils');
    return {
        ...addressUtils,
        ...filterUtils,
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
vi.mock('env-var', () => ({
    default: {
        get: () => ({
            default: () => ({
                asString: () => '',
            }),
        }),
    },
}));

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
                        messages: { list: mockMessagesList, get: mockMessagesGet },
                        drafts: { create: mockDraftsCreate },
                    },
                }),
                calendar: vi.fn().mockReturnValue({
                    events: { list: mockEventsList },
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
        mockEventsList.mockResolvedValue({ data: { items: [] } });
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
});
