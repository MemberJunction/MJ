import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ClientToolMetadata, ClientToolResponse } from '@memberjunction/ai-core-plus';
import type { ClientToolRequestNotificationPayload } from '@memberjunction/ai-agents';
import type { AppContext } from '../types.js';

/**
 * Tests ClientToolRequestResolver's authentication, session/request ownership checks,
 * media/JSON validation, and oversized/malformed tool definition handling across all
 * three operations: ClientToolRequest subscription filter, RespondToClientToolRequest,
 * and UpdateClientToolDefinitions.
 */
const h = vi.hoisted(() => ({
    receiveResponse: vi.fn((_response: ClientToolResponse, _callerUserID?: string): boolean => true),
    getRequestOwner: vi.fn((_requestID: string): string | undefined => undefined),
    getSessionOwner: vi.fn((_sessionID: string): string | undefined => undefined),
    setSessionTools: vi.fn((_sessionID: string, _tools: ClientToolMetadata[], _ownerUserID?: string): boolean => true),
    logError: vi.fn(),
    logStatus: vi.fn(),
}));

// The resolver's GraphQL decorators read TypeScript type metadata that the test transform does not
// emit, so they become no-ops; the suite calls the resolver methods and exported filter directly.
vi.mock('type-graphql', () => {
    const noopDecorator = () => () => undefined;
    const decorators = [
        'Resolver', 'Query', 'Mutation', 'Subscription', 'Arg', 'Args', 'ArgsType', 'Ctx', 'Root', 'Info', 'Field',
        'FieldResolver', 'ObjectType', 'InputType', 'InterfaceType', 'Authorized', 'UseMiddleware', 'Extensions',
        'Directive', 'PubSub',
    ];
    return {
        ...Object.fromEntries(decorators.map((name) => [name, noopDecorator])),
        Float: class {},
        Int: class {},
        ID: class {},
        PubSubEngine: class {},
        AuthorizationError: class AuthorizationError extends Error {},
        registerEnumType: () => undefined,
        createUnionType: () => class {},
    };
});

// Replace the agent package singleton so the resolver test does not load the full @memberjunction/ai-agents graph,
// while reusing the real pure owner-key helpers directly from ClientToolRequestManager.ts to prevent drift.
vi.mock('@memberjunction/ai-agents', async () => {
    const actual = await vi.importActual<typeof import('../../../AI/Agents/src/ClientToolRequestManager.js')>(
        '../../../AI/Agents/src/ClientToolRequestManager.js'
    );
    return {
        ResolveClientToolOwnerKey: actual.ResolveClientToolOwnerKey,
        ClientToolOwnersMatch: actual.ClientToolOwnersMatch,
        ClientToolRequestManager: {
            MAX_TOOLS_PER_SESSION: 200,
            Instance: {
                ReceiveResponse: h.receiveResponse,
                GetRequestOwner: h.getRequestOwner,
                GetSessionOwner: h.getSessionOwner,
                SetSessionTools: h.setSessionTools,
            },
        },
        CLIENT_TOOL_REQUEST_TOPIC: 'CLIENT_TOOL_REQUEST',
    };
});

// Keep the resolver's logs out of the test output, and observable.
vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, LogError: h.logError, LogStatus: h.logStatus };
});

import {
    ClientToolRequestFilter,
    ClientToolRequestResolver,
    MAX_CLIENT_TOOL_DEFINITIONS_JSON_BYTES,
    ResolveClientToolCallerUserID,
} from '../resolvers/ClientToolRequestResolver.js';

const OWNER_ID = 'AA11BB22-0000-4000-8000-000000000001';
const OWNER_KEY = OWNER_ID.toLowerCase();
const OTHER_USER_ID = 'CC33DD44-0000-4000-8000-000000000002';
const SHARED_ANON_ID = 'DD44EE55-0000-4000-8000-000000000003';
const GUEST_A_KEY = `anon:${SHARED_ANON_ID.toLowerCase()}:VisitorA`;
const GUEST_B_KEY = `anon:${SHARED_ANON_ID.toLowerCase()}:VisitorB`;
const SESSION_ID = 'session-abc-123';

/** Base64 content of 3 bytes ("ABC"). */
const SMALL_BASE64 = 'QUJD';
/** Base64 content that decodes to 2,000,004 bytes, over the 2,000,000-byte limit. */
const OVERSIZED_BASE64 = 'A'.repeat(2_666_672);

function contextFor(userId?: string, extra: Record<string, unknown> = {}): AppContext {
    return {
        userPayload: userId
            ? { email: 'user@example.com', sessionId: SESSION_ID, userRecord: { ID: userId, ...extra } }
            : undefined,
    } as unknown as AppContext;
}

function notification(overrides: Partial<ClientToolRequestNotificationPayload> = {}): ClientToolRequestNotificationPayload {
    return {
        AgentRunID: 'run-1',
        SessionID: SESSION_ID,
        RequestID: 'req-1',
        ToolName: 'NavigateToRecord',
        Params: '{}',
        TimeoutMs: 5000,
        Description: 'Navigate',
        OwnerUserID: OWNER_ID,
        ...overrides,
    };
}

/** Sends one answer through the mutation, as the browser does. */
function respond(
    media: string | undefined,
    result: string | undefined = '{"ok":true}',
    context: AppContext = contextFor(OWNER_ID)
): Promise<boolean> {
    return new ClientToolRequestResolver().RespondToClientToolRequest('req-1', true, result, undefined, media, context);
}

/** The response the waiting run received. */
function received(): ClientToolResponse {
    expect(h.receiveResponse).toHaveBeenCalledTimes(1);
    return h.receiveResponse.mock.calls[0][0];
}

beforeEach(() => {
    h.receiveResponse.mockReset();
    h.receiveResponse.mockReturnValue(true);
    h.getRequestOwner.mockReset();
    h.getRequestOwner.mockReturnValue(undefined);
    h.getSessionOwner.mockReset();
    h.getSessionOwner.mockReturnValue(undefined);
    h.setSessionTools.mockReset();
    h.setSessionTools.mockReturnValue(true);
    h.logError.mockReset();
    h.logStatus.mockReset();
});

describe('ResolveClientToolCallerUserID', () => {
    it('returns the normalized user ID for an authenticated named user', () => {
        expect(ResolveClientToolCallerUserID(contextFor(OWNER_ID))).toBe(OWNER_KEY);
    });

    it('returns null when context, userPayload, userRecord, or ID is missing', () => {
        expect(ResolveClientToolCallerUserID(undefined)).toBeNull();
        expect(ResolveClientToolCallerUserID({ userPayload: undefined })).toBeNull();
        expect(ResolveClientToolCallerUserID({ userPayload: { email: 'x', sessionId: 's', userRecord: {} } })).toBeNull();
    });

    it('returns isolated scoped owner keys for anonymous guests and null when unscoped', () => {
        expect(ResolveClientToolCallerUserID(contextFor(SHARED_ANON_ID, {
            IsMagicLinkAnonymous: true,
            AnonymousVisitorID: 'VisitorA',
        }))).toBe(GUEST_A_KEY);
        expect(ResolveClientToolCallerUserID(contextFor(SHARED_ANON_ID, {
            IsMagicLinkAnonymous: true,
            AnonymousVisitorID: 'VisitorB',
        }))).toBe(GUEST_B_KEY);
        expect(ResolveClientToolCallerUserID(contextFor(SHARED_ANON_ID, {
            IsMagicLinkAnonymous: true,
            AnonymousVisitorID: 'VisitorA',
            MagicLinkScope: { ResourceID: 'ResourceScope1' },
        }))).toBe(`anon:${SHARED_ANON_ID.toLowerCase()}:ResourceScope1`);
        expect(ResolveClientToolCallerUserID(contextFor(SHARED_ANON_ID, { IsMagicLinkAnonymous: true }))).toBeNull();
    });
});

describe('ClientToolRequestFilter (subscription)', () => {
    it('delivers when sessionID matches and caller owns the notification (case-insensitive UUID)', () => {
        expect(ClientToolRequestFilter({
            payload: notification({ OwnerUserID: OWNER_ID.toUpperCase() }),
            args: { sessionID: SESSION_ID },
            context: contextFor(OWNER_ID.toLowerCase()),
        })).toBe(true);
    });

    it('allows scoped anonymous guest A and denies guest B sharing the same anonymous user ID', () => {
        expect(ClientToolRequestFilter({
            payload: notification({ OwnerUserID: GUEST_A_KEY }),
            args: { sessionID: SESSION_ID },
            context: contextFor(SHARED_ANON_ID, { IsMagicLinkAnonymous: true, AnonymousVisitorID: 'VisitorA' }),
        })).toBe(true);
        expect(ClientToolRequestFilter({
            payload: notification({ OwnerUserID: GUEST_A_KEY }),
            args: { sessionID: SESSION_ID },
            context: contextFor(SHARED_ANON_ID, { IsMagicLinkAnonymous: true, AnonymousVisitorID: 'VisitorB' }),
        })).toBe(false);
        expect(ClientToolRequestFilter({
            payload: notification({ OwnerUserID: GUEST_A_KEY }),
            args: { sessionID: SESSION_ID },
            context: contextFor(SHARED_ANON_ID, { IsMagicLinkAnonymous: true, AnonymousVisitorID: 'visitora' }),
        })).toBe(false);
    });

    it('rejects unauthenticated and unscoped anonymous subscribers', () => {
        expect(ClientToolRequestFilter({
            payload: notification(),
            args: { sessionID: SESSION_ID },
            context: undefined,
        })).toBe(false);
        expect(ClientToolRequestFilter({
            payload: notification({ OwnerUserID: GUEST_A_KEY }),
            args: { sessionID: SESSION_ID },
            context: contextFor(SHARED_ANON_ID, { IsMagicLinkAnonymous: true }),
        })).toBe(false);
    });

    it('rejects cross-user hijack when notification OwnerUserID belongs to another user', () => {
        expect(ClientToolRequestFilter({
            payload: notification({ OwnerUserID: OWNER_ID }),
            args: { sessionID: SESSION_ID },
            context: contextFor(OTHER_USER_ID),
        })).toBe(false);
    });

    it('rejects cross-user hijack using session owner when notification omits OwnerUserID', () => {
        h.getSessionOwner.mockReturnValue(OWNER_ID);
        expect(ClientToolRequestFilter({
            payload: notification({ OwnerUserID: undefined }),
            args: { sessionID: SESSION_ID },
            context: contextFor(OTHER_USER_ID),
        })).toBe(false);
        expect(ClientToolRequestFilter({
            payload: notification({ OwnerUserID: undefined }),
            args: { sessionID: SESSION_ID },
            context: contextFor(OWNER_ID),
        })).toBe(true);
    });

    it('rejects notifications when neither payload OwnerUserID nor session owner is known', () => {
        h.getSessionOwner.mockReturnValue(undefined);
        expect(ClientToolRequestFilter({
            payload: notification({ OwnerUserID: undefined }),
            args: { sessionID: SESSION_ID },
            context: contextFor(OWNER_ID),
        })).toBe(false);
    });

    it('rejects mismatched or empty sessionID', () => {
        expect(ClientToolRequestFilter({
            payload: notification(),
            args: { sessionID: 'other-session' },
            context: contextFor(OWNER_ID),
        })).toBe(false);
        expect(ClientToolRequestFilter({
            payload: notification(),
            args: { sessionID: '' },
            context: contextFor(OWNER_ID),
        })).toBe(false);
    });

    it('does not expose OwnerUserID on the returned notification', () => {
        const result = new ClientToolRequestResolver().ClientToolRequest(notification(), SESSION_ID);
        expect(result).not.toHaveProperty('OwnerUserID');
        expect(result.SessionID).toBe(SESSION_ID);
        expect(result.RequestID).toBe('req-1');
    });
});

describe('ClientToolRequestResolver.RespondToClientToolRequest', () => {
    it('allows scoped anonymous guest A and denies guest B with FORBIDDEN on RespondToClientToolRequest', async () => {
        h.getRequestOwner.mockReturnValue(GUEST_A_KEY);
        const guestACtx = contextFor(SHARED_ANON_ID, { IsMagicLinkAnonymous: true, AnonymousVisitorID: 'VisitorA' });
        const guestBCtx = contextFor(SHARED_ANON_ID, { IsMagicLinkAnonymous: true, AnonymousVisitorID: 'VisitorB' });

        await expect(respond(undefined, '{"ok":true}', guestBCtx)).rejects.toMatchObject({
            extensions: { code: 'FORBIDDEN' },
        });
        expect(h.receiveResponse).not.toHaveBeenCalled();

        await expect(respond(undefined, '{"ok":true}', guestACtx)).resolves.toBe(true);
        expect(h.receiveResponse).toHaveBeenCalledWith(
            { RequestID: 'req-1', Success: true, Result: { ok: true }, ErrorMessage: undefined, Media: undefined },
            GUEST_A_KEY
        );
    });

    it('rejects unauthenticated and unscoped anonymous callers with UNAUTHENTICATED without touching ReceiveResponse', async () => {
        const resolver = new ClientToolRequestResolver();
        await expect(resolver.RespondToClientToolRequest('req-1', true, '{"ok":true}', undefined, undefined, undefined as unknown as AppContext)).rejects.toMatchObject({
            extensions: { code: 'UNAUTHENTICATED' },
        });
        await expect(resolver.RespondToClientToolRequest('req-1', true, '{"ok":true}', undefined, undefined, contextFor(undefined))).rejects.toMatchObject({
            extensions: { code: 'UNAUTHENTICATED' },
        });
        await expect(resolver.RespondToClientToolRequest('req-1', true, '{"ok":true}', undefined, undefined, contextFor(SHARED_ANON_ID, { IsMagicLinkAnonymous: true }))).rejects.toMatchObject({
            extensions: { code: 'UNAUTHENTICATED' },
        });
        expect(h.receiveResponse).not.toHaveBeenCalled();
    });

    it('rejects attacker attempting to claim an unowned or unknown request with FORBIDDEN', async () => {
        h.getRequestOwner.mockReturnValue(undefined);

        await expect(respond(undefined, '{"ok":true}', contextFor(OTHER_USER_ID))).rejects.toMatchObject({
            extensions: { code: 'FORBIDDEN' },
        });
        expect(h.receiveResponse).not.toHaveBeenCalled();
        expect(h.logError).toHaveBeenCalledWith(expect.stringContaining('rejected unauthorized or unowned caller'));
    });

    it('rejects empty requestID', async () => {
        const res = await new ClientToolRequestResolver().RespondToClientToolRequest('  ', true, '{"ok":true}', undefined, undefined, contextFor(OWNER_ID));
        expect(res).toBe(false);
        expect(h.receiveResponse).not.toHaveBeenCalled();
    });

    it('rejects cross-user caller with FORBIDDEN even with malformed JSON so victim request is untouched', async () => {
        h.getRequestOwner.mockReturnValue(OWNER_ID);

        await expect(respond(undefined, '{not json', contextFor(OTHER_USER_ID))).rejects.toMatchObject({
            extensions: { code: 'FORBIDDEN' },
        });
        expect(h.receiveResponse).not.toHaveBeenCalled();
        expect(h.logError).toHaveBeenCalledWith(expect.stringContaining('rejected unauthorized or unowned caller'));
    });

    it('allows the owner (case-insensitive UUID) and forwards callerUserID', async () => {
        h.getRequestOwner.mockReturnValue(OWNER_ID.toUpperCase());

        await expect(respond(undefined, '{"ok":true}', contextFor(OWNER_ID.toLowerCase()))).resolves.toBe(true);
        expect(h.receiveResponse).toHaveBeenCalledWith(
            { RequestID: 'req-1', Success: true, Result: { ok: true }, ErrorMessage: undefined, Media: undefined },
            OWNER_ID.toLowerCase()
        );
    });

    it('hands valid media to the waiting run with the result', async () => {
        h.getRequestOwner.mockReturnValue(OWNER_ID);
        const media = JSON.stringify([{ MimeType: 'image/jpeg', Base64: SMALL_BASE64, Width: 1280, Height: 720 }]);

        await expect(respond(media)).resolves.toBe(true);

        expect(received()).toEqual({
            RequestID: 'req-1',
            Success: true,
            Result: { ok: true },
            ErrorMessage: undefined,
            Media: [{ MimeType: 'image/jpeg', Base64: SMALL_BASE64, Width: 1280, Height: 720 }],
        });
    });

    it('hands no Media to the run when the answer carries none', async () => {
        h.getRequestOwner.mockReturnValue(OWNER_ID);
        await respond(undefined);

        expect(received()).toEqual({ RequestID: 'req-1', Success: true, Result: { ok: true }, ErrorMessage: undefined, Media: undefined });
    });

    it.each([
        ['a MIME type that is not allowed', JSON.stringify([{ MimeType: 'image/gif', Base64: SMALL_BASE64 }]), 'media MIME type "image/gif" is not allowed'],
        ['an item over the size limit', JSON.stringify([{ MimeType: 'image/png', Base64: OVERSIZED_BASE64 }]), 'media item is 2000004 bytes; the limit is 2000000'],
        [
            'more than 4 items',
            JSON.stringify(Array.from({ length: 5 }, () => ({ MimeType: 'image/jpeg', Base64: SMALL_BASE64 }))),
            'media holds 5 items; the limit is 4',
        ],
    ])('gives the run a failed result for %s, without the result or the media', async (_case, media, reason) => {
        h.getRequestOwner.mockReturnValue(OWNER_ID);
        await respond(media);

        expect(received()).toEqual({ RequestID: 'req-1', Success: false, ErrorMessage: `Client tool media rejected: ${reason}` });
    });

    it('gives the run a failed result and returns false when the result is not valid JSON', async () => {
        h.getRequestOwner.mockReturnValue(OWNER_ID);
        await expect(respond(undefined, '{not json')).resolves.toBe(false);

        expect(received()).toEqual({
            RequestID: 'req-1',
            Success: false,
            ErrorMessage: expect.stringMatching(/^Client tool response rejected: /),
        });
        expect(h.logError).toHaveBeenCalledWith(expect.stringContaining('RespondToClientToolRequest error:'));
    });
});

describe('ClientToolRequestResolver.UpdateClientToolDefinitions', () => {
    const validToolsJson = JSON.stringify([{ Name: 'OpenTab', Description: 'Opens a tab', InputSchema: {} }]);

    it('stores valid tool definitions for the authenticated owner', async () => {
        const res = await new ClientToolRequestResolver().UpdateClientToolDefinitions(SESSION_ID, validToolsJson, contextFor(OWNER_ID));

        expect(res).toBe(true);
        expect(h.setSessionTools).toHaveBeenCalledWith(
            SESSION_ID,
            [{ Name: 'OpenTab', Description: 'Opens a tab', InputSchema: {} }],
            OWNER_KEY
        );
    });

    it('allows scoped anonymous guest A and denies guest B with FORBIDDEN on UpdateClientToolDefinitions', async () => {
        const resolver = new ClientToolRequestResolver();
        const guestACtx = contextFor(SHARED_ANON_ID, { IsMagicLinkAnonymous: true, AnonymousVisitorID: 'VisitorA' });
        const guestBCtx = contextFor(SHARED_ANON_ID, { IsMagicLinkAnonymous: true, AnonymousVisitorID: 'VisitorB' });

        await expect(resolver.UpdateClientToolDefinitions(SESSION_ID, validToolsJson, guestACtx)).resolves.toBe(true);
        expect(h.setSessionTools).toHaveBeenCalledWith(
            SESSION_ID,
            [{ Name: 'OpenTab', Description: 'Opens a tab', InputSchema: {} }],
            GUEST_A_KEY
        );

        h.setSessionTools.mockClear();
        h.getSessionOwner.mockReturnValue(GUEST_A_KEY);
        await expect(resolver.UpdateClientToolDefinitions(SESSION_ID, validToolsJson, guestBCtx)).rejects.toMatchObject({
            extensions: { code: 'FORBIDDEN' },
        });
        expect(h.setSessionTools).not.toHaveBeenCalled();
    });

    it('rejects unauthenticated and unscoped anonymous callers with UNAUTHENTICATED', async () => {
        const resolver = new ClientToolRequestResolver();
        await expect(resolver.UpdateClientToolDefinitions(SESSION_ID, validToolsJson, undefined as unknown as AppContext)).rejects.toMatchObject({
            extensions: { code: 'UNAUTHENTICATED' },
        });
        await expect(resolver.UpdateClientToolDefinitions(SESSION_ID, validToolsJson, contextFor(SHARED_ANON_ID, { IsMagicLinkAnonymous: true }))).rejects.toMatchObject({
            extensions: { code: 'UNAUTHENTICATED' },
        });
        expect(h.setSessionTools).not.toHaveBeenCalled();
    });

    it('rejects cross-user writes to a session owned by another user with FORBIDDEN', async () => {
        h.getSessionOwner.mockReturnValue(OWNER_ID);
        await expect(
            new ClientToolRequestResolver().UpdateClientToolDefinitions(SESSION_ID, validToolsJson, contextFor(OTHER_USER_ID))
        ).rejects.toMatchObject({
            extensions: { code: 'FORBIDDEN' },
        });
        expect(h.setSessionTools).not.toHaveBeenCalled();
    });

    it('propagates FORBIDDEN when SetSessionTools rejects a write (e.g., existing unowned session race)', async () => {
        h.getSessionOwner.mockReturnValue(undefined);
        h.setSessionTools.mockReturnValue(false);
        await expect(
            new ClientToolRequestResolver().UpdateClientToolDefinitions(SESSION_ID, validToolsJson, contextFor(OTHER_USER_ID))
        ).rejects.toMatchObject({
            extensions: { code: 'FORBIDDEN' },
        });
        expect(h.setSessionTools).toHaveBeenCalledTimes(1);
    });

    it('rejects non-array JSON, malformed JSON, empty sessionID, invalid tool entries, and oversized payloads', async () => {
        const resolver = new ClientToolRequestResolver();
        const ctx = contextFor(OWNER_ID);

        await expect(resolver.UpdateClientToolDefinitions('', validToolsJson, ctx)).resolves.toBe(false);
        await expect(resolver.UpdateClientToolDefinitions(SESSION_ID, '{"not":"array"}', ctx)).resolves.toBe(false);
        await expect(resolver.UpdateClientToolDefinitions(SESSION_ID, '{bad json', ctx)).resolves.toBe(false);
        await expect(resolver.UpdateClientToolDefinitions(SESSION_ID, JSON.stringify([{ Description: 'missing name' }]), ctx)).resolves.toBe(false);
        await expect(resolver.UpdateClientToolDefinitions(SESSION_ID, ' '.repeat(MAX_CLIENT_TOOL_DEFINITIONS_JSON_BYTES + 1), ctx)).resolves.toBe(false);

        const tooMany = JSON.stringify(Array.from({ length: 201 }, (_, i) => ({ Name: `T${i}`, Description: 'd', InputSchema: {} })));
        await expect(resolver.UpdateClientToolDefinitions(SESSION_ID, tooMany, ctx)).resolves.toBe(false);
        expect(h.setSessionTools).not.toHaveBeenCalled();
    });
});
