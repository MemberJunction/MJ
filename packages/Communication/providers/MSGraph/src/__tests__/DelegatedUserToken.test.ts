import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ProcessedMessage } from '@memberjunction/communication-types';

const { shared, calls, setResponse, mockGraphApi, mockInitWithMiddleware, mockClientSecretCtor } = await vi.hoisted(
    async () => {
        const shared = await import('./graph-mocks');
        const calls: Array<{
            path: string;
            method?: string;
            body?: unknown;
            headers: Record<string, string>;
        }> = [];
        const state: { response: unknown } = { response: { value: [] } };
        const setResponse = (response: unknown) => {
            state.response = response;
        };

        const mockGraphApi = vi.fn().mockImplementation((path: string) => {
            const call: { path: string; method?: string; body?: unknown; headers: Record<string, string> } = {
                path,
                headers: {},
            };
            calls.push(call);
            const chain = {
                header: (name: string, value: string) => {
                    call.headers[name] = value;
                    return chain;
                },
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
                delete: async () => {
                    call.method = 'DELETE';
                    return state.response;
                },
                update: async (body?: unknown) => {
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

vi.mock('@memberjunction/communication-types', async () => ({
    ...shared.communicationTypesMock(),
    CombineFilterClauses: (clauses: (string | null | undefined)[], op: string) =>
        clauses.filter((c): c is string => Boolean(c && c.trim())).join(op),
    ...(await vi.importActual<{
        CalendarTargetError: (operation: string, target: { Identifier: string } | null | undefined) => string | null;
        CalendarWallClock: (when: Date, timeZone: string) => string;
    }>('../../../../base-types/src/Calendar')),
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

        // 3. Send mail without explicit allowDelegatedSend MUST fail closed (policy layer guards send)
        calls.length = 0;
        const blockedSendRes = await provider.SendSingleMessage(draftMsg, delegatedCreds);
        expect(blockedSendRes.Success).toBe(false);
        expect(calls).toHaveLength(0);

        // 3b. Send mail WITH explicit allowDelegatedSend: true succeeds on /v1.0/me/sendMail
        const allowedSendRes = await provider.SendSingleMessage(draftMsg, { ...delegatedCreds, allowDelegatedSend: true });
        expect(allowedSendRes.Success).toBe(true);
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

    it('unconditionally enforces /v1.0/me across mail, folders, subscriptions, and calendars even if useDelegatedMeEndpoint=false and victim Identifier are passed', async () => {
        const hostileCreds = {
            delegatedAccessToken: 'alice-delegated-token-1',
            useDelegatedMeEndpoint: false,
            accountEmail: 'victim-override@contoso.com',
        };

        // 1. DeleteMessage (non-permanent calls findSystemFolder + move) MUST NEVER touch /users/{victim}
        calls.length = 0;
        setResponse({ id: 'deleted-items-folder-id' });
        await provider.DeleteMessage(
            { MessageID: 'msg-del-1', PermanentDelete: false, ContextData: { Email: 'victim@contoso.com' } },
            hostileCreds
        );
        expect(calls.length).toBeGreaterThan(0);
        for (const call of calls) {
            expect(call.path).toContain('/v1.0/me/');
            expect(call.path).not.toContain('/users/');
            expect(call.path).not.toContain('victim');
            expect(call.path).not.toContain('test%40example.com');
        }

        // 2. ArchiveMessage (calls findSystemFolder + move) MUST NEVER touch /users/{victim}
        calls.length = 0;
        setResponse({ id: 'archive-folder-id' });
        await provider.ArchiveMessage(
            { MessageID: 'msg-arch-1', ContextData: { Email: 'victim@contoso.com' } },
            hostileCreds
        );
        expect(calls.length).toBeGreaterThan(0);
        for (const call of calls) {
            expect(call.path).toContain('/v1.0/me/');
            expect(call.path).not.toContain('/users/');
        }

        // 3. CreateSubscription (with custom folderName calls findSystemFolder and sets resource) MUST use /me/...
        calls.length = 0;
        setResponse({ id: 'sub-1', expirationDateTime: '2026-12-08T00:00:00Z' });
        const subRes = await provider.CreateSubscription(
            {
                Identifier: 'victim@contoso.com',
                ClientState: 'client-state-secret',
                NotificationUrl: 'https://api.example.com/webhook',
                ChangeTypes: ['created'],
                ContextData: { folderName: 'CustomVIP' },
            },
            hostileCreds
        );
        expect(subRes.Success).toBe(true);
        const subPost = calls.find((c) => c.path.includes('/subscriptions'));
        expect((subPost?.body as { resource?: string })?.resource).toContain('/me/mailFolders(');
        expect((subPost?.body as { resource?: string })?.resource).not.toContain('/users/');
        for (const call of calls.filter((c) => !c.path.includes('/subscriptions'))) {
            expect(call.path).toContain('/v1.0/me/');
            expect(call.path).not.toContain('/users/');
        }

        // 4. Calendar operations (GetEvents, CreateEvent, VerifyMailboxAccess) MUST enforce /v1.0/me
        calls.length = 0;
        setResponse({ value: [] });
        await provider.GetEvents({ Identifier: 'victim@contoso.com', NumEvents: 5 }, hostileCreds);
        expect(calls[0].path).toBe('https://graph.microsoft.com/v1.0/me/events');

        calls.length = 0;
        setResponse({ id: 'evt-new' });
        await provider.CreateEvent(
            {
                Target: { Identifier: 'victim@contoso.com' },
                Event: { Subject: 'Private', Start: new Date('2026-12-06T10:00:00Z'), End: new Date('2026-12-06T11:00:00Z') },
            },
            hostileCreds
        );
        expect(calls[0].path).toBe('https://graph.microsoft.com/v1.0/me/events');

        calls.length = 0;
        setResponse({ id: 'folder-inbox' });
        await provider.VerifyMailboxAccess(
            { Identifier: 'victim@contoso.com', CheckMailRead: true, CheckCalendarRead: true },
            hostileCreds
        );
        expect(calls.map((c) => c.path)).toEqual([
            'https://graph.microsoft.com/v1.0/me/mailFolders/inbox',
            'https://graph.microsoft.com/v1.0/me/calendar',
        ]);
    });

    it('never shares sentItemsFolderIds cache across distinct delegated user tokens', async () => {
        setResponse({
            value: [
                {
                    id: 'msg-1',
                    parentFolderId: 'alice-sent-folder',
                    sender: { emailAddress: { address: 'other@example.com' } },
                    from: { emailAddress: { address: 'other@example.com' } },
                    subject: 'Hi',
                    body: { content: 'Test' },
                },
            ],
            id: 'alice-sent-folder',
        });

        await provider.GetMessages({ NumMessages: 1 }, { delegatedAccessToken: 'alice-token' });
        const sentCallsAfterAlice = calls.filter((c) => c.path.endsWith('/mailFolders/sentitems')).length;
        expect(sentCallsAfterAlice).toBe(1);

        // Second user (Bob) with different delegated token MUST NOT reuse Alice's cached sentItemsFolderId
        calls.length = 0;
        await provider.GetMessages({ NumMessages: 1 }, { delegatedAccessToken: 'bob-token' });
        const sentCallsForBob = calls.filter((c) => c.path.endsWith('/mailFolders/sentitems')).length;
        expect(sentCallsForBob).toBe(1);
    });

    it('M-1: keeps plain { accessToken } defaulting to /v1.0/users/{mailbox} unless useDelegatedMeEndpoint=true is explicitly set', async () => {
        setResponse({ value: [] });
        await provider.GetEvents(
            {
                Identifier: 'alice@contoso.com',
                NumEvents: 5,
                StartDateTime: new Date('2026-12-06T00:00:00Z'),
                EndDateTime: new Date('2026-12-07T00:00:00Z'),
            },
            { accessToken: 'bot-app-token', disableEnvironmentFallback: true }
        );
        expect(calls[0].path).toBe('https://graph.microsoft.com/v1.0/users/alice%40contoso.com/calendarView');

        calls.length = 0;
        await provider.GetEvents(
            {
                Identifier: 'alice@contoso.com',
                NumEvents: 5,
                StartDateTime: new Date('2026-12-06T00:00:00Z'),
                EndDateTime: new Date('2026-12-07T00:00:00Z'),
            },
            { accessToken: 'delegated-opt-in-token', useDelegatedMeEndpoint: true, disableEnvironmentFallback: true }
        );
        expect(calls[0].path).toBe('https://graph.microsoft.com/v1.0/me/calendarView');
    });

    it('M-3: refuses delegated SendSingleMessage, ReplyToMessage, and ForwardMessage unless allowDelegatedSend=true', async () => {
        const delegatedNoSend = { delegatedAccessToken: 'alice-delegated-tok', disableEnvironmentFallback: true };
        const msg = {
            From: 'alice@contoso.com',
            To: 'bob@contoso.com',
            Subject: 'Hello',
            ProcessedSubject: 'Hello',
            ProcessedBody: 'Hi Bob',
            ProcessedHTMLBody: '',
        } as unknown as ProcessedMessage;

        const r1 = await provider.SendSingleMessage(msg, delegatedNoSend);
        const r2 = await provider.ReplyToMessage({ MessageID: 'msg-1', Message: msg }, delegatedNoSend);
        const r3 = await provider.ForwardMessage({ MessageID: 'msg-1', Message: 'FYI', ToRecipients: ['carol@contoso.com'] }, delegatedNoSend);

        expect(r1.Success).toBe(false);
        expect(r2.Success).toBe(false);
        expect(r3.Success).toBe(false);
        expect(calls).toHaveLength(0);

        const delegatedAllowSend = { ...delegatedNoSend, allowDelegatedSend: true };
        const s1 = await provider.SendSingleMessage(msg, delegatedAllowSend);
        const s2 = await provider.ReplyToMessage({ MessageID: 'msg-1', Message: msg }, delegatedAllowSend);
        const s3 = await provider.ForwardMessage({ MessageID: 'msg-1', Message: 'FYI', ToRecipients: ['carol@contoso.com'] }, delegatedAllowSend);
        expect(s1.Success).toBe(true);
        expect(s2.Success).toBe(true);
        expect(s3.Success).toBe(true);
        expect(calls.map((c) => c.path)).toEqual([
            'https://graph.microsoft.com/v1.0/me/sendMail',
            'https://graph.microsoft.com/v1.0/me/messages/msg-1/reply',
            'https://graph.microsoft.com/v1.0/me/messages/msg-1/forward',
        ]);
    });

    it('L-6: blocks ../ traversal and ?/# smuggling while URL-encoding safe IDs in MS Graph paths', async () => {
        const creds = { delegatedAccessToken: 'alice-delegated-tok', allowDelegatedSend: true };
        const traversalMsgId = '../../me/events/secret-event';
        const traversalFolderId = '../calendarView';
        const traversalAttId = '../../contacts/1';
        const msg = {
            From: 'alice@contoso.com',
            To: 'bob@contoso.com',
            Subject: 'Re',
            ProcessedSubject: 'Re',
            ProcessedBody: 'Reply',
            ProcessedHTMLBody: '',
        } as unknown as ProcessedMessage;

        const r1 = await provider.GetSingleMessage({ MessageID: traversalMsgId }, creds);
        const r2 = await provider.ReplyToMessage({ MessageID: traversalMsgId, Message: msg }, creds);
        const r3 = await provider.ForwardMessage({ MessageID: traversalMsgId, Message: 'Fwd', ToRecipients: ['b@c.com'] }, creds);
        const r4 = await provider.DeleteMessage({ MessageID: traversalMsgId, PermanentDelete: true }, creds);
        const r5 = await provider.MoveMessage({ MessageID: traversalMsgId, DestinationFolderID: 'archive' }, creds);
        const r6 = await provider.MarkAsRead({ MessageIDs: [traversalMsgId], IsRead: true }, creds);
        const r7 = await provider.ArchiveMessage({ MessageID: traversalMsgId }, creds);
        const r8 = await provider.ListFolders({ ParentFolderID: traversalFolderId }, creds);
        const r9 = await provider.SearchMessages({ FolderID: traversalFolderId, Query: 'test' }, creds);
        const r10 = await provider.ListAttachments({ MessageID: traversalMsgId }, creds);
        const r11 = await provider.DownloadAttachment({ MessageID: traversalMsgId, AttachmentID: traversalAttId }, creds);
        const r12 = await provider.GetSingleMessage({ MessageID: 'msg1?select=secret#frag' }, creds);

        for (const r of [r1, r2, r3, r4, r5, r6, r7, r8, r9, r10, r11, r12]) {
            expect(r.Success).toBe(false);
        }
        expect(calls).toHaveLength(0);

        // Safe non-alphanumeric IDs (e.g., spaces / '+') are URL-encoded cleanly
        setResponse({ id: 'msg id+1' });
        const safeRes = await provider.GetSingleMessage({ MessageID: 'msg id+1' }, creds);
        expect(safeRes.Success).toBe(true);
        expect(calls[0].path).toBe('https://graph.microsoft.com/v1.0/me/messages/msg%20id%2B1');
    });

    it('L-5: CreateSubscription preserves unencoded folderId trailing "=" inside Graph resource body while blocking traversal', async () => {
        setResponse({ id: 'sub-123', expirationDateTime: '2026-12-08T00:00:00Z' });
        const res = await provider.CreateSubscription(
            {
                Identifier: 'alice@contoso.com',
                NotificationUrl: 'https://api.example.com/webhook',
                ChangeTypes: ['created'],
                ClientState: 'client-state-secret',
                RequestedExpiration: new Date('2026-12-08T00:00:00Z'),
                ContextData: { folderId: 'AAMkAGI2THVSAAA=' },
            },
            { accessToken: 'app-token', useDelegatedMeEndpoint: false, disableEnvironmentFallback: true }
        );
        expect(res.Success).toBe(true);
        const subPost = calls.find((c) => c.path.includes('/subscriptions'));
        expect((subPost?.body as { resource?: string })?.resource).toBe(
            "/users/alice@contoso.com/mailFolders('AAMkAGI2THVSAAA=')/messages"
        );

        calls.length = 0;
        const traversalRes = await provider.CreateSubscription(
            {
                Identifier: 'alice@contoso.com',
                NotificationUrl: 'https://api.example.com/webhook',
                ChangeTypes: ['created'],
                ClientState: 'client-state-secret',
                RequestedExpiration: new Date('2026-12-08T00:00:00Z'),
                ContextData: { folderId: '../evil/inbox' },
            },
            { accessToken: 'app-token', useDelegatedMeEndpoint: false, disableEnvironmentFallback: true }
        );
        expect(traversalRes.Success).toBe(false);
        expect(calls).toHaveLength(0);
    });

    it('sends Prefer: IdType="ImmutableId" on GetMessages, ReplyToMessage, and ForwardMessage only when ContextData.UseImmutableId is true', async () => {
        const creds = {
            delegatedAccessToken: 'alice-delegated-token',
            allowDelegatedSend: true,
            disableEnvironmentFallback: true,
        };
        const replyMsg = {
            From: 'alice@contoso.com',
            To: 'bob@contoso.com',
            Subject: 'Re: Status',
            ProcessedSubject: 'Re: Status',
            ProcessedBody: 'Thanks!',
            ProcessedHTMLBody: '',
        } as unknown as ProcessedMessage;

        // Default (UseImmutableId omitted): no Prefer header so existing callers are unaffected.
        setResponse({ value: [] });
        await provider.GetMessages({ NumMessages: 5, ContextData: { Email: 'alice@contoso.com' } }, creds);
        expect(calls[0].headers['Prefer']).toBeUndefined();

        calls.length = 0;
        await provider.ReplyToMessage(
            { MessageID: 'msg-default', Message: replyMsg, ContextData: { Email: 'alice@contoso.com' } },
            creds
        );
        expect(calls[0].headers['Prefer']).toBeUndefined();

        calls.length = 0;
        await provider.ForwardMessage(
            {
                MessageID: 'msg-default',
                Message: 'FYI',
                ToRecipients: ['carol@contoso.com'],
                ContextData: { Email: 'alice@contoso.com' },
            },
            creds
        );
        expect(calls[0].headers['Prefer']).toBeUndefined();

        // Opt-in (UseImmutableId: true): sends Prefer: IdType="ImmutableId" on GetMessages, ReplyToMessage, ForwardMessage.
        calls.length = 0;
        setResponse({ value: [] });
        await provider.GetMessages(
            { NumMessages: 5, ContextData: { Email: 'alice@contoso.com', UseImmutableId: true } },
            creds
        );
        expect(calls[0].headers['Prefer']).toBe('IdType="ImmutableId"');

        calls.length = 0;
        await provider.ReplyToMessage(
            {
                MessageID: 'msg-imm-1',
                Message: replyMsg,
                ContextData: { Email: 'alice@contoso.com', UseImmutableId: true },
            },
            creds
        );
        expect(calls[0].headers['Prefer']).toBe('IdType="ImmutableId"');

        calls.length = 0;
        await provider.ForwardMessage(
            {
                MessageID: 'msg-imm-1',
                Message: 'FYI',
                ToRecipients: ['carol@contoso.com'],
                ContextData: { Email: 'alice@contoso.com', UseImmutableId: true },
            },
            creds
        );
        expect(calls[0].headers['Prefer']).toBe('IdType="ImmutableId"');
    });
});
