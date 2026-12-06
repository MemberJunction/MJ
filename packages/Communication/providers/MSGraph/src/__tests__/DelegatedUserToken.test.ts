import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ProcessedMessage } from '@memberjunction/communication-types';

const { shared, calls, setResponse, mockGraphApi, mockInitWithMiddleware, mockClientSecretCtor } = await vi.hoisted(
    async () => {
        const shared = await import('./graph-mocks');
        const calls: Array<{
            path: string;
            method?: string;
            body?: unknown;
        }> = [];
        const state: { response: unknown } = { response: { value: [] } };
        const setResponse = (response: unknown) => {
            state.response = response;
        };

        const mockGraphApi = vi.fn().mockImplementation((path: string) => {
            const call: { path: string; method?: string; body?: unknown } = { path };
            calls.push(call);
            const chain = {
                header: () => chain,
                query: () => chain,
                orderby: () => chain,
                filter: () => chain,
                expand: () => chain,
                select: () => chain,
                search: () => chain,
                top: () => chain,
                get: async () => {
                    call.method = 'GET';
                    return state.response;
                },
                post: async (body?: unknown) => {
                    call.method = 'POST';
                    call.body = body;
                    return state.response;
                },
                patch: async (body?: unknown) => {
                    call.method = 'PATCH';
                    call.body = body;
                    return state.response;
                },
            };
            return chain;
        });

        const mockInitWithMiddleware = vi.fn().mockReturnValue({ api: mockGraphApi });
        const mockClientSecretCtor = vi.fn();

        return { shared, calls, setResponse, mockGraphApi, mockInitWithMiddleware, mockClientSecretCtor };
    }
);

vi.mock('@memberjunction/communication-types', () => ({
    ...shared.communicationTypesMock(),
    CombineFilterClauses: (clauses: (string | null | undefined)[], op: string) =>
        clauses.filter((c): c is string => Boolean(c && c.trim())).join(op),
}));
vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});
vi.mock('@memberjunction/core', () => ({ LogError: vi.fn(), LogStatus: vi.fn() }));
vi.mock('env-var', () => shared.envVarMock());
vi.mock('@microsoft/microsoft-graph-client', () => ({
    Client: { initWithMiddleware: mockInitWithMiddleware },
}));
vi.mock('@azure/identity', () => ({
    ClientSecretCredential: mockClientSecretCtor,
}));
vi.mock('@microsoft/microsoft-graph-client/authProviders/azureTokenCredentials/index.js', () => ({
    TokenCredentialAuthenticationProvider: vi.fn().mockImplementation(function () {
        return {};
    }),
}));

import { MSGraphProvider } from '../MSGraphProvider';

describe('MSGraphProvider Per-User Delegated Access Token (/me)', () => {
    let provider: MSGraphProvider;

    beforeEach(() => {
        calls.length = 0;
        mockInitWithMiddleware.mockClear();
        mockClientSecretCtor.mockClear();
        setResponse({ value: [] });
        provider = new MSGraphProvider();
    });

    it('authenticates with static Bearer token (no ClientSecretCredential) and routes mail/draft/send/calendar/preflight to /v1.0/me', async () => {
        const delegatedCreds = {
            delegatedAccessToken: 'user-delegated-jwt-token',
            disableEnvironmentFallback: true,
        };

        // 1. Mail read
        setResponse({ value: [{ id: 'msg-1', subject: 'Q4 Review', body: { content: 'Hi' } }] });
        const msgRes = await provider.GetMessages({ NumMessages: 5 }, delegatedCreds);
        expect(msgRes.Success).toBe(true);
        expect(calls.some((c) => c.path === 'https://graph.microsoft.com/v1.0/me/messages' && c.method === 'GET')).toBe(
            true
        );

        // Verify Bearer auth provider returns exact user token without constructing ClientSecretCredential
        expect(mockClientSecretCtor).not.toHaveBeenCalled();
        const initArgs = mockInitWithMiddleware.mock.calls[0][0] as {
            authProvider: { getAccessToken: () => Promise<string> };
        };
        await expect(initArgs.authProvider.getAccessToken()).resolves.toBe('user-delegated-jwt-token');

        // 2. Draft creation
        calls.length = 0;
        setResponse({ id: 'draft-123' });
        const draftMsg = {
            From: 'alice@contoso.com',
            To: 'bob@contoso.com',
            Subject: 'Draft',
            ProcessedSubject: 'Draft',
            ProcessedBody: 'Draft body',
            ProcessedHTMLBody: '',
        } as unknown as ProcessedMessage;
        const draftRes = await provider.CreateDraft({ Message: draftMsg }, delegatedCreds);
        expect(draftRes.Success).toBe(true);
        expect(draftRes.DraftID).toBe('draft-123');
        expect(calls[0].path).toBe('https://graph.microsoft.com/v1.0/me/messages');
        expect(calls[0].method).toBe('POST');

        // 3. Send mail
        calls.length = 0;
        const sendRes = await provider.SendSingleMessage(draftMsg, delegatedCreds);
        expect(sendRes.Success).toBe(true);
        expect(calls[0].path).toBe('https://graph.microsoft.com/v1.0/me/sendMail');
        expect(calls[0].method).toBe('POST');

        // 4. Calendar read
        calls.length = 0;
        setResponse({ value: [] });
        const calRes = await provider.GetEvents(
            {
                NumEvents: 10,
                StartDateTime: new Date('2026-12-06T00:00:00Z'),
                EndDateTime: new Date('2026-12-07T00:00:00Z'),
            },
            delegatedCreds
        );
        expect(calRes.Success).toBe(true);
        expect(calls[0].path).toBe('https://graph.microsoft.com/v1.0/me/calendarView');

        // 5. Calendar create & update
        calls.length = 0;
        setResponse({ id: 'evt-1', subject: 'Sync' });
        const createCalRes = await provider.CreateCalendarEvent(
            {
                Subject: 'Sync',
                StartTime: new Date('2026-12-06T14:00:00Z'),
                EndTime: new Date('2026-12-06T14:30:00Z'),
            },
            delegatedCreds
        );
        expect(createCalRes.Success).toBe(true);
        expect(calls[0].path).toBe('https://graph.microsoft.com/v1.0/me/events');

        calls.length = 0;
        const updateCalRes = await provider.UpdateCalendarEvent(
            { EventID: 'evt-1', Subject: 'Updated Sync' },
            delegatedCreds
        );
        expect(updateCalRes.Success).toBe(true);
        expect(calls[0].path).toBe('https://graph.microsoft.com/v1.0/me/events/evt-1');
        expect(calls[0].method).toBe('PATCH');

        // 6. VerifyMailboxAccess
        calls.length = 0;
        setResponse({ id: 'folder-inbox' });
        const verifyRes = await provider.VerifyMailboxAccess(
            { Identifier: 'alice@contoso.com', CheckMailRead: true, CheckCalendarRead: true },
            delegatedCreds
        );
        expect(verifyRes.Success).toBe(true);
        expect(verifyRes.CanReadMail).toBe(true);
        expect(verifyRes.CanReadCalendar).toBe(true);
        expect(calls.map((c) => c.path)).toEqual([
            'https://graph.microsoft.com/v1.0/me/mailFolders/inbox',
            'https://graph.microsoft.com/v1.0/me/calendar',
        ]);
        expect(mockClientSecretCtor).not.toHaveBeenCalled();
    });

    it('preserves ClientSecretCredential and /v1.0/users/{mailbox} routing when no delegated token is provided', async () => {
        setResponse({ id: 'folder-inbox' });
        const res = await provider.VerifyMailboxAccess(
            { Identifier: 'alice@contoso.com', CheckMailRead: true, CheckCalendarRead: false },
            {
                tenantId: 'tenant-custom',
                clientId: 'client-custom',
                clientSecret: 'secret-custom',
                disableEnvironmentFallback: true,
            }
        );

        expect(res.Success).toBe(true);
        expect(mockClientSecretCtor).toHaveBeenCalledWith('tenant-custom', 'client-custom', 'secret-custom');
        expect(calls[0].path).toBe('https://graph.microsoft.com/v1.0/users/alice%40contoso.com/mailFolders/inbox');
    });
});
