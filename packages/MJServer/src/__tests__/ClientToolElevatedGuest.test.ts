/**
 * @fileoverview End-to-end elevated widget-guest client-tool isolation test.
 *
 * Exercises the REAL `ElevateUserPayload`, REAL `ClientToolRequestManager`,
 * REAL `ResolveClientToolOwnerKey` / `ClientToolOwnersMatch`, and REAL
 * `ClientToolRequestFilter` / `ClientToolRequestResolver` together — verifying:
 *   1. An elevated widget-guest run executes as the system user while binding its
 *      client-tool session and request owner to the guest (NOT the system user).
 *   2. The same guest receives the subscription notification and can answer the mutation.
 *   3. A different guest sharing the same Anonymous user ID is denied on both subscription
 *      and mutation.
 *   4. The session owner is NOT bound to the system user, and a system-user call cannot
 *      re-bind the guest's session to the system user.
 */
import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { AppContext, UserPayload } from '../types.js';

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

// Wire @memberjunction/ai-agents to the REAL ClientToolRequestManager module (no singleton stubbing).
vi.mock('@memberjunction/ai-agents', async () => {
    return vi.importActual<typeof import('../../../AI/Agents/src/ClientToolRequestManager.js')>(
        '../../../AI/Agents/src/ClientToolRequestManager.js'
    );
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, LogError: vi.fn(), LogStatus: vi.fn() };
});

import {
    ClientToolRequestManager,
    ResolveClientToolOwnerKey,
    type ClientToolRequestNotificationPayload,
} from '@memberjunction/ai-agents';
import { ElevateUserPayload } from '../realtimeWidget/widgetGuestElevation.js';
import { ClientToolRequestFilter, ClientToolRequestResolver } from '../resolvers/ClientToolRequestResolver.js';

const SHARED_ANON_ID = 'DD44EE55-0000-4000-8000-000000000099';
const SYSTEM_USER_ID = '11111111-0000-4000-8000-000000000001';
const SESSION_ID = 'elevated-widget-session-1';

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

function makeContext(user: UserInfo, elevatedFrom?: UserInfo): AppContext {
    return {
        userPayload: {
            email: user.Email,
            sessionId: SESSION_ID,
            userRecord: user,
            ...(elevatedFrom ? { ElevatedFrom: elevatedFrom } : {}),
        } as UserPayload,
    } as unknown as AppContext;
}

describe('Elevated widget-guest client-tool ownership isolation', () => {
    let published: ClientToolRequestNotificationPayload[] = [];
    const resolver = new ClientToolRequestResolver();

    beforeEach(() => {
        published = [];
        ClientToolRequestManager.Instance.ClearSession(SESSION_ID);
        ClientToolRequestManager.Instance.SetPublishFunction((_topic, payload) => {
            published.push(payload as unknown as ClientToolRequestNotificationPayload);
        });
    });

    afterEach(() => {
        ClientToolRequestManager.Instance.ClearSession(SESSION_ID);
    });

    it('binds elevated guest session to the guest (not system user), allows same guest, denies other guest, and blocks system re-bind', async () => {
        const guestA = makeGuest('VisitorScopeA');
        const guestB = makeGuest('VisitorScopeB');
        const guestAPayload: UserPayload = {
            email: guestA.Email,
            sessionId: SESSION_ID,
            userRecord: guestA,
        };

        // Elevate guest A's run payload to the system user, as RunAIAgentResolver does.
        const elevated = ElevateUserPayload(guestAPayload, SYSTEM_USER);
        expect(elevated.userRecord.ID).toBe(SYSTEM_USER_ID);
        expect(elevated.ElevatedFrom).toBe(guestA);

        // Server derives client-tool owner principal from ElevatedFrom ?? userRecord (never contextUser alone).
        const ownerPrincipal = elevated.ElevatedFrom ?? elevated.userRecord;
        const ownerKey = ResolveClientToolOwnerKey(ownerPrincipal)!;
        expect(ownerKey).toBe(`anon:${SHARED_ANON_ID.toLowerCase()}:VisitorScopeA`);
        expect(ownerKey).not.toBe(SYSTEM_USER_ID.toLowerCase());

        // Start a real pending client-tool request owned by the derived guest principal.
        const requestPromise = ClientToolRequestManager.Instance.RequestClientTool(
            'req-elevated-1',
            'OpenWidgetPanel',
            { tab: 'help' },
            SESSION_ID,
            'run-elevated-1',
            5000,
            'Open help panel',
            ownerKey
        );

        expect(published).toHaveLength(1);
        const notification = published[0];

        // Session is bound to the scoped guest key — NOT the system user ID.
        expect(ClientToolRequestManager.Instance.GetSessionOwner(SESSION_ID)).toBe(ownerKey);
        expect(ClientToolRequestManager.Instance.GetSessionOwner(SESSION_ID)).not.toBe(SYSTEM_USER_ID.toLowerCase());
        expect(ClientToolRequestManager.Instance.GetRequestOwner('req-elevated-1')).toBe(ownerKey);

        // Subscription filter: same guest A receives, guest B (same anon ID) denied, system user denied.
        expect(ClientToolRequestFilter({
            payload: notification,
            args: { sessionID: SESSION_ID },
            context: makeContext(guestA),
        })).toBe(true);
        expect(ClientToolRequestFilter({
            payload: notification,
            args: { sessionID: SESSION_ID },
            context: makeContext(guestB),
        })).toBe(false);
        expect(ClientToolRequestFilter({
            payload: notification,
            args: { sessionID: SESSION_ID },
            context: makeContext(SYSTEM_USER),
        })).toBe(false);

        // A system-user call cannot re-bind guest A's session or hijack it with a new request.
        const hijackResult = await ClientToolRequestManager.Instance.RequestClientTool(
            'req-hijack-1',
            'StealSession',
            {},
            SESSION_ID,
            'run-system-1',
            5000,
            'Attempt hijack',
            ResolveClientToolOwnerKey(SYSTEM_USER)!
        );
        expect(hijackResult.Success).toBe(false);
        expect(ClientToolRequestManager.Instance.GetSessionOwner(SESSION_ID)).toBe(ownerKey);

        // Mutation: guest B is denied with FORBIDDEN (pending request stays alive); guest A succeeds and resolves the run.
        await expect(resolver.RespondToClientToolRequest(
            'req-elevated-1',
            true,
            '{"spoofed":true}',
            undefined,
            undefined,
            makeContext(guestB)
        )).rejects.toMatchObject({
            extensions: { code: 'FORBIDDEN' },
        });
        expect(ClientToolRequestManager.Instance.PendingRequestCount).toBe(1);

        const acceptedResp = await resolver.RespondToClientToolRequest(
            'req-elevated-1',
            true,
            '{"opened":true}',
            undefined,
            undefined,
            makeContext(guestA)
        );
        expect(acceptedResp).toBe(true);

        const resolved = await requestPromise;
        expect(resolved.Success).toBe(true);
        expect(resolved.Result).toEqual({ opened: true });
    });
});
