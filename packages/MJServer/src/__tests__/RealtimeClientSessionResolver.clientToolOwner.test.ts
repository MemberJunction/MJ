/**
 * @fileoverview Scoped-anonymous guest client-tool isolation through the real
 * `RealtimeClientSessionResolver.ExecuteRealtimeSessionTool` path.
 *
 * Verifies F-1 end-to-end across the resolver, `ClientToolRequestManager`,
 * `ClientToolRequestFilter`, and `ClientToolRequestResolver`:
 *   1. On `ExecuteRealtimeSessionTool`, the delegated run executes as the system user
 *      while `ClientToolOwnerUser` stays the pre-elevation guest (never the system user).
 *   2. Using the derived `ClientToolOwnerUser` binds the client-tool session to the guest,
 *      never the system user.
 *   3. The same guest receives the subscription notification and can answer the mutation.
 *   4. A different guest sharing the same Anonymous user ID is denied on both subscription
 *      and mutation, and the system user cannot re-bind or hijack the guest's session.
 */
import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { PubSubEngine } from 'type-graphql';
import type { UserInfo } from '@memberjunction/core';
import type { ExecuteRelayedToolInput } from '@memberjunction/ai-agents';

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

const hasPermissionMock = vi.fn(async (): Promise<boolean> => true);
vi.mock('@memberjunction/ai-engine-base', () => ({
    AIAgentPermissionHelper: {
        HasPermission: () => hasPermissionMock(),
    },
    AIEngineBase: {
        GetProviderInstance: vi.fn(),
    },
}));

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
            Agents: [],
            AgentTypes: [],
        },
    },
}));

const executeRelayedToolMock = vi.fn();
vi.mock('@memberjunction/ai-agents', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        RealtimeClientSessionService: class {
            ExecuteRelayedTool = executeRelayedToolMock;
        },
    };
});

const heartbeatMock = vi.fn(async () => true);
vi.mock('../agentSessions/index.js', () => ({
    SessionManager: class {
        Heartbeat = heartbeatMock;
    },
}));

let currentProvider: unknown;
vi.mock('../util.js', () => ({
    GetReadWriteProvider: () => currentProvider,
}));

const getSystemUserMock = vi.fn<() => UserInfo | undefined>();
vi.mock('@memberjunction/generic-database-provider', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        UserCache: {
            get Instance() {
                return { GetSystemUser: getSystemUserMock };
            },
        },
    };
});

import {
    ClientToolRequestManager,
    ResolveClientToolOwnerKey,
    type ClientToolRequestNotificationPayload,
} from '@memberjunction/ai-agents';
import { RealtimeClientSessionResolver } from '../resolvers/RealtimeClientSessionResolver.js';
import { ClientToolRequestFilter, ClientToolRequestResolver } from '../resolvers/ClientToolRequestResolver.js';
import type { AppContext, UserPayload } from '../types.js';

const SHARED_ANON_ID = 'AA11BB22-0000-4000-8000-000000000099';
const SYSTEM_USER_ID = '11111111-0000-4000-8000-000000000002';
const AGENT_SESSION_ID = 'd4d4d4d4-0000-4000-8000-000000000001';
const TARGET_AGENT_ID = 'd4d4d4d4-0000-4000-8000-000000000003';
const BROWSER_SESSION_ID = 'rt-elevated-browser-session-1';

function makeGuest(visitorID: string): UserInfo {
    return {
        ID: SHARED_ANON_ID,
        Email: 'anonymous@magic-link.local',
        IsMagicLinkAnonymous: true,
        AnonymousVisitorID: visitorID,
        MagicLinkScope: { ResourceID: visitorID },
    } as unknown as UserInfo;
}

const SYSTEM_USER = {
    ID: SYSTEM_USER_ID,
    Email: 'system@example.com',
} as unknown as UserInfo;

function makeToolContext(user: UserInfo): AppContext {
    return {
        userPayload: {
            email: user.Email,
            sessionId: BROWSER_SESSION_ID,
            userRecord: user,
        } as UserPayload,
    } as unknown as AppContext;
}

function makeSessionEntity(ownerID: string, conversationID: string) {
    return {
        ID: AGENT_SESSION_ID,
        UserID: ownerID,
        ConversationID: conversationID,
        Status: 'Active',
        Config_: JSON.stringify({ targetAgentID: TARGET_AGENT_ID }),
        Load: vi.fn(async () => true),
        Save: vi.fn(async () => true),
        NewRecord: vi.fn(),
    };
}

function makeConversationEntity(conversationID: string, externalID: string) {
    return {
        ID: conversationID,
        ExternalID: externalID,
        Load: vi.fn(async () => true),
        Save: vi.fn(async () => true),
        NewRecord: vi.fn(),
    };
}

describe('RealtimeClientSessionResolver.ExecuteRealtimeSessionTool — scoped-anonymous client-tool owner isolation', () => {
    let published: ClientToolRequestNotificationPayload[] = [];
    const clientToolResolver = new ClientToolRequestResolver();

    beforeEach(() => {
        published = [];
        hasPermissionMock.mockResolvedValue(true);
        getSystemUserMock.mockReturnValue(SYSTEM_USER);
        executeRelayedToolMock.mockReset();
        heartbeatMock.mockClear();
        ClientToolRequestManager.Instance.ClearSession(BROWSER_SESSION_ID);
        ClientToolRequestManager.Instance.SetPublishFunction((_topic, payload) => {
            published.push(payload as unknown as ClientToolRequestNotificationPayload);
        });
    });

    afterEach(() => {
        ClientToolRequestManager.Instance.ClearSession(BROWSER_SESSION_ID);
    });

    it('runs delegated tool as system user while binding client-tool ownership to the guest', async () => {
        const guestA = makeGuest('GuestScopeA');
        const guestB = makeGuest('GuestScopeB');
        const expectedGuestKey = ResolveClientToolOwnerKey(guestA)!;
        const systemKey = ResolveClientToolOwnerKey(SYSTEM_USER)!;

        const conversationID = 'd4d4d4d4-0000-4000-8000-000000000009';
        currentProvider = {
            GetEntityObject: vi.fn(async (entityName: string) =>
                entityName === 'MJ: Conversations'
                    ? makeConversationEntity(conversationID, 'GuestScopeA')
                    : makeSessionEntity(guestA.ID, conversationID),
            ),
        };

        const realtimeResolver = new RealtimeClientSessionResolver();
        (realtimeResolver as unknown as { GetUserFromPayload: () => UserInfo }).GetUserFromPayload = () => guestA;
        (realtimeResolver as unknown as { CheckAPIKeyScopeAuthorization: () => Promise<void> }).CheckAPIKeyScopeAuthorization =
            vi.fn(async () => undefined);

        let capturedInput: ExecuteRelayedToolInput | undefined;
        let capturedRunUser: UserInfo | undefined;
        let pendingResult: Promise<{ Success: boolean; Result?: unknown }> | undefined;
        let requestStartedResolve: (() => void) | undefined;
        const requestStarted = new Promise<void>((resolve) => {
            requestStartedResolve = resolve;
        });

        executeRelayedToolMock.mockImplementation(async (input: ExecuteRelayedToolInput, runUser: UserInfo) => {
            capturedInput = input;
            capturedRunUser = runUser;
            const ownerKey = ResolveClientToolOwnerKey(input.ClientToolOwnerUser ?? runUser) ?? undefined;
            pendingResult = ClientToolRequestManager.Instance.RequestClientTool(
                'req-rt-guest-1',
                'HighlightPanel',
                { section: 'summary' },
                input.BrowserSessionID!,
                'run-rt-1',
                5000,
                'Highlight summary panel',
                ownerKey,
            );
            requestStartedResolve?.();
            const res = await pendingResult;
            return { ResultJson: JSON.stringify(res), Success: res.Success };
        });

        const pubSub = { publish: vi.fn(async () => undefined) } as unknown as PubSubEngine;
        const ctx: AppContext = {
            userPayload: {
                email: guestA.Email,
                sessionId: BROWSER_SESSION_ID,
                userRecord: guestA,
            } as UserPayload,
            providers: [],
        } as unknown as AppContext;

        const relayPromise = realtimeResolver.ExecuteRealtimeSessionTool(
            AGENT_SESSION_ID,
            'call-rt-1',
            'invoke-target-agent',
            '{}',
            ctx,
            pubSub,
        );

        await Promise.race([
            requestStarted,
            relayPromise.then(() => {
                throw new Error('ExecuteRealtimeSessionTool resolved before issuing client-tool request');
            }),
        ]);

        // Delegated run executes as the system user, but ClientToolOwnerUser stays guest A.
        expect(capturedRunUser).toBe(SYSTEM_USER);
        expect(capturedInput?.ClientToolOwnerUser).toBe(guestA);
        expect(capturedInput?.ClientToolOwnerUser).not.toBe(SYSTEM_USER);

        // Session is bound to guest A — NEVER the system user.
        expect(ClientToolRequestManager.Instance.GetSessionOwner(BROWSER_SESSION_ID)).toBe(expectedGuestKey);
        expect(ClientToolRequestManager.Instance.GetSessionOwner(BROWSER_SESSION_ID)).not.toBe(systemKey);
        expect(published).toHaveLength(1);
        const notification = published[0];

        // Subscription filter: same guest receives, different guest (same anon ID) denied, system user denied.
        expect(ClientToolRequestFilter({
            payload: notification,
            args: { sessionID: BROWSER_SESSION_ID },
            context: makeToolContext(guestA),
        })).toBe(true);
        expect(ClientToolRequestFilter({
            payload: notification,
            args: { sessionID: BROWSER_SESSION_ID },
            context: makeToolContext(guestB),
        })).toBe(false);
        expect(ClientToolRequestFilter({
            payload: notification,
            args: { sessionID: BROWSER_SESSION_ID },
            context: makeToolContext(SYSTEM_USER),
        })).toBe(false);

        // System user cannot hijack or re-bind guest A's session.
        const hijack = await ClientToolRequestManager.Instance.RequestClientTool(
            'req-rt-hijack',
            'Hijack',
            {},
            BROWSER_SESSION_ID,
            'run-system-hijack',
            5000,
            'Attempt hijack',
            systemKey,
        );
        expect(hijack.Success).toBe(false);
        expect(ClientToolRequestManager.Instance.GetSessionOwner(BROWSER_SESSION_ID)).toBe(expectedGuestKey);

        // Different guest is denied with FORBIDDEN when attempting to answer; same guest succeeds.
        await expect(clientToolResolver.RespondToClientToolRequest(
            'req-rt-guest-1',
            true,
            '{"spoofed":true}',
            undefined,
            undefined,
            makeToolContext(guestB),
        )).rejects.toMatchObject({
            extensions: { code: 'FORBIDDEN' },
        });

        const accepted = await clientToolResolver.RespondToClientToolRequest(
            'req-rt-guest-1',
            true,
            '{"highlighted":true}',
            undefined,
            undefined,
            makeToolContext(guestA),
        );
        expect(accepted).toBe(true);

        const relayOut = JSON.parse(await relayPromise) as { Success: boolean; Result?: unknown };
        expect(relayOut.Success).toBe(true);
        expect(relayOut.Result).toEqual({ highlighted: true });
    });
});
