/**
 * Live-room token access (line-specific port of next's room authorization, #5042).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Lookup = { Success: boolean; Results?: Array<Record<string, unknown>>; ErrorMessage?: string };

const mocks = vi.hoisted(() => ({
    byEntity: {} as Record<string, Lookup>,
    calls: [] as Array<{ EntityName: string; ExtraFilter?: string; user: unknown }>,
    systemUser: { ID: 'system' } as { ID: string } | null,
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class FakeRunView {
        static FromMetadataProvider() {
            return new FakeRunView();
        }
        async RunView(params: { EntityName: string; ExtraFilter?: string }, user: unknown) {
            mocks.calls.push({ EntityName: params.EntityName, ExtraFilter: params.ExtraFilter, user });
            return mocks.byEntity[params.EntityName] ?? { Success: true, Results: [] };
        }
    }
    return { ...actual, RunView: FakeRunView, LogError: vi.fn() };
});
vi.mock('@memberjunction/generic-database-provider', () => ({
    UserCache: { Instance: { GetSystemUser: () => mocks.systemUser } },
}));

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { AuthorizeRoomAccess, DecideRoomAccess, IsInviteForRoom } from '../resolvers/roomAccess.js';

const provider = {} as IMetadataProvider;
const alice = { ID: 'user-alice' } as UserInfo;
const bob = { ID: 'user-bob' } as UserInfo;
const BRIDGES = 'MJ: AI Agent Session Bridges';
const SESSIONS = 'MJ: AI Agent Sessions';
const NOTES = 'MJ: User Notifications';

function invite(room: string): Record<string, unknown> {
    return { ResourceConfiguration: JSON.stringify({ type: 'meet-room', room }) };
}

describe('IsInviteForRoom', () => {
    it('matches only a meet-room invite for the exact room', () => {
        expect(IsInviteForRoom(JSON.stringify({ type: 'meet-room', room: 'mj-1' }), 'mj-1')).toBe(true);
        expect(IsInviteForRoom(JSON.stringify({ type: 'meet-room', room: 'mj-10' }), 'mj-1')).toBe(false);
        expect(IsInviteForRoom(JSON.stringify({ type: 'other', room: 'mj-1' }), 'mj-1')).toBe(false);
        expect(IsInviteForRoom('not json', 'mj-1')).toBe(false);
        expect(IsInviteForRoom(null, 'mj-1')).toBe(false);
    });
});

describe('DecideRoomAccess', () => {
    it('allows a room with no live agent, the session owner, and an invitee; refuses anyone else', () => {
        expect(DecideRoomAccess('u1', false, [], false).Authorized).toBe(true);
        expect(DecideRoomAccess('U1', true, ['u1'], false).Authorized).toBe(true);
        expect(DecideRoomAccess('u2', true, ['u1'], true).Authorized).toBe(true);
        expect(DecideRoomAccess('u2', true, ['u1'], false).Authorized).toBe(false);
    });
});

describe('AuthorizeRoomAccess', () => {
    beforeEach(() => {
        mocks.byEntity = {};
        mocks.calls = [];
        mocks.systemUser = { ID: 'system' };
    });

    it('allows a room no live agent holds', async () => {
        expect((await AuthorizeRoomAccess('mj-adhoc', bob, provider)).Authorized).toBe(true);
        expect(mocks.calls.map((c) => c.EntityName)).toEqual([BRIDGES]);
    });

    it("allows the owner of the room's agent session", async () => {
        mocks.byEntity[BRIDGES] = { Success: true, Results: [{ AgentSessionID: 'sess-1' }] };
        mocks.byEntity[SESSIONS] = { Success: true, Results: [{ UserID: 'user-alice' }] };
        expect((await AuthorizeRoomAccess('mj-room', alice, provider)).Authorized).toBe(true);
    });

    it('allows a user invited to the room', async () => {
        mocks.byEntity[BRIDGES] = { Success: true, Results: [{ AgentSessionID: 'sess-1' }] };
        mocks.byEntity[SESSIONS] = { Success: true, Results: [{ UserID: 'user-alice' }] };
        mocks.byEntity[NOTES] = { Success: true, Results: [invite('mj-other'), invite('mj-room')] };
        expect((await AuthorizeRoomAccess('mj-room', bob, provider)).Authorized).toBe(true);
    });

    it('refuses a user who neither owns a session in the room nor holds an invite for it', async () => {
        mocks.byEntity[BRIDGES] = { Success: true, Results: [{ AgentSessionID: 'sess-1' }] };
        mocks.byEntity[SESSIONS] = { Success: true, Results: [{ UserID: 'user-alice' }] };
        mocks.byEntity[NOTES] = { Success: true, Results: [invite('mj-other')] };
        expect((await AuthorizeRoomAccess('mj-room', bob, provider)).Authorized).toBe(false);
    });

    it('runs every lookup as the system user and escapes the room name', async () => {
        mocks.byEntity[BRIDGES] = { Success: true, Results: [{ AgentSessionID: 'sess-1' }] };
        mocks.byEntity[SESSIONS] = { Success: true, Results: [{ UserID: 'user-alice' }] };
        await AuthorizeRoomAccess("mj-o'room", bob, provider);
        expect(mocks.calls.every((c) => (c.user as { ID: string }).ID === 'system')).toBe(true);
        expect(mocks.calls[0].ExtraFilter).toContain("ExternalConnectionID = 'mj-o''room'");
    });

    it.each([BRIDGES, SESSIONS, NOTES])('refuses when the %s lookup fails', async (failing) => {
        mocks.byEntity[BRIDGES] = { Success: true, Results: [{ AgentSessionID: 'sess-1' }] };
        mocks.byEntity[SESSIONS] = { Success: true, Results: [{ UserID: 'user-alice' }] };
        mocks.byEntity[NOTES] = { Success: true, Results: [invite('mj-room')] };
        mocks.byEntity[failing] = { Success: false, ErrorMessage: 'boom' };
        expect((await AuthorizeRoomAccess('mj-room', bob, provider)).Authorized).toBe(false);
    });

    it('refuses with no user, an empty room name, or no system user', async () => {
        expect((await AuthorizeRoomAccess('mj-room', undefined, provider)).Authorized).toBe(false);
        expect((await AuthorizeRoomAccess('  ', bob, provider)).Authorized).toBe(false);
        mocks.systemUser = null;
        expect((await AuthorizeRoomAccess('mj-room', bob, provider)).Authorized).toBe(false);
    });
});
