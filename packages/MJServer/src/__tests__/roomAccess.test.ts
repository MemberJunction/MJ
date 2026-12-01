/**
 * Live-room token access (line-specific port of next's room authorization, #5042).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Lookup = { Success: boolean; Results?: Array<Record<string, unknown>>; ErrorMessage?: string };

const mocks = vi.hoisted(() => ({
    byEntity: {} as Record<string, Lookup>,
    calls: [] as Array<{ EntityName: string; ExtraFilter?: string; user: unknown }>,
    systemUser: { ID: 'system' } as { ID: string } | null,
    rosterSessions: [] as string[],
    rosterRoomForBridge: undefined as string | undefined,
}));

vi.mock('@memberjunction/livekit-room-server', () => ({
    LiveKitAgentRoomCoordinator: {
        Instance: {
            GetAgentSessionIDsInRoom: () => mocks.rosterSessions,
            GetRoomForBridge: () => mocks.rosterRoomForBridge,
        },
    },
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
import { AuthorizeRoomAccess, DecideRoomAccess, IsInviteForRoom, RoomForBridge, SignRoomInvite } from '../resolvers/roomAccess.js';

const SECRET = 'test-livekit-secret';

const provider = {} as IMetadataProvider;
const alice = { ID: 'user-alice' } as UserInfo;
const bob = { ID: 'user-bob' } as UserInfo;
const BRIDGES = 'MJ: AI Agent Session Bridges';
const SESSIONS = 'MJ: AI Agent Sessions';
const NOTES = 'MJ: User Notifications';

/** A notification row as InviteUsersToLiveKitRoom writes it: signed for `userId`. */
function invite(room: string, userId = 'user-bob'): Record<string, unknown> {
    return { ResourceConfiguration: JSON.stringify({ type: 'meet-room', room, sig: SignRoomInvite(room, userId, SECRET) }) };
}

describe('IsInviteForRoom', () => {
    const cfg = (room: string, sig?: string, type = 'meet-room') => JSON.stringify({ type, room, sig });
    const sig = (room: string, userId: string) => SignRoomInvite(room, userId, SECRET);

    it('honours only a meet-room invite for the exact room, signed for this user', () => {
        expect(IsInviteForRoom(cfg('mj-1', sig('mj-1', 'U1')), 'mj-1', 'u1', SECRET)).toBe(true);
        expect(IsInviteForRoom(cfg('mj-10', sig('mj-10', 'u1')), 'mj-1', 'u1', SECRET)).toBe(false);
        expect(IsInviteForRoom(cfg('mj-1', sig('mj-1', 'u1'), 'other'), 'mj-1', 'u1', SECRET)).toBe(false);
        expect(IsInviteForRoom('not json', 'mj-1', 'u1', SECRET)).toBe(false);
        expect(IsInviteForRoom(null, 'mj-1', 'u1', SECRET)).toBe(false);
    });

    it('refuses a row the server did not sign for this user and room', () => {
        expect(IsInviteForRoom(cfg('mj-1'), 'mj-1', 'u1', SECRET)).toBe(false);
        expect(IsInviteForRoom(cfg('mj-1', sig('mj-1', 'u2')), 'mj-1', 'u1', SECRET)).toBe(false);
        expect(IsInviteForRoom(cfg('mj-1', sig('mj-2', 'u1')), 'mj-1', 'u1', SECRET)).toBe(false);
        expect(IsInviteForRoom(cfg('mj-1', SignRoomInvite('mj-1', 'u1', 'other-secret')), 'mj-1', 'u1', SECRET)).toBe(false);
        expect(IsInviteForRoom(cfg('mj-1', 'zz'), 'mj-1', 'u1', SECRET)).toBe(false);
        expect(IsInviteForRoom(cfg('mj-1', sig('mj-1', 'u1')), 'mj-1', 'u1', '')).toBe(false);
    });

    it('treats JSON that is not an object as no invite, without throwing', () => {
        for (const raw of ['null', '5', '"meet-room"', 'true']) {
            expect(IsInviteForRoom(raw, 'mj-1', 'u1', SECRET)).toBe(false);
        }
    });

    it('cannot sign without a secret', () => {
        expect(() => SignRoomInvite('mj-1', 'u1', '')).toThrow(/LIVEKIT_API_SECRET/);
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
        mocks.rosterSessions = [];
        mocks.rosterRoomForBridge = undefined;
        process.env.LIVEKIT_API_SECRET = SECRET;
    });

    it('treats a room this process is still starting an agent in as held', async () => {
        mocks.rosterSessions = ['sess-1'];
        mocks.byEntity[SESSIONS] = { Success: true, Results: [{ UserID: 'user-alice' }] };
        expect((await AuthorizeRoomAccess('mj-room', bob, provider)).Authorized).toBe(false);
        expect((await AuthorizeRoomAccess('mj-room', alice, provider)).Authorized).toBe(true);
    });

    it('counts a disconnecting bridge as holding the room', async () => {
        await AuthorizeRoomAccess('mj-room', bob, provider);
        expect(mocks.calls[0].ExtraFilter).toContain("'Disconnecting'");
    });

    it('refuses anonymous magic-link guests', async () => {
        const guest = { ID: 'anon', IsMagicLinkAnonymous: true } as unknown as UserInfo;
        expect((await AuthorizeRoomAccess('mj-adhoc', guest, provider)).Authorized).toBe(false);
    });

    it('still admits an invitee when another of their invite rows is not an object', async () => {
        mocks.byEntity[BRIDGES] = { Success: true, Results: [{ AgentSessionID: 'sess-1' }] };
        mocks.byEntity[SESSIONS] = { Success: true, Results: [{ UserID: 'user-alice' }] };
        mocks.byEntity[NOTES] = { Success: true, Results: [{ ResourceConfiguration: 'null' }, invite('mj-room')] };
        expect((await AuthorizeRoomAccess('mj-room', bob, provider)).Authorized).toBe(true);
    });

    it('refuses an invite row the user wrote without a server signature', async () => {
        mocks.byEntity[BRIDGES] = { Success: true, Results: [{ AgentSessionID: 'sess-1' }] };
        mocks.byEntity[SESSIONS] = { Success: true, Results: [{ UserID: 'user-alice' }] };
        mocks.byEntity[NOTES] = { Success: true, Results: [{ ResourceConfiguration: JSON.stringify({ type: 'meet-room', room: 'mj-room' }) }] };
        expect((await AuthorizeRoomAccess('mj-room', bob, provider)).Authorized).toBe(false);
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

describe('RoomForBridge', () => {
    beforeEach(() => {
        mocks.byEntity = {};
        mocks.calls = [];
        mocks.systemUser = { ID: 'system' };
        mocks.rosterRoomForBridge = undefined;
    });

    it("reads the bridge row's room, falling back to this process's roster", async () => {
        mocks.byEntity[BRIDGES] = { Success: true, Results: [{ ExternalConnectionID: 'mj-room' }] };
        expect(await RoomForBridge('bridge-1', provider)).toBe('mj-room');
        mocks.byEntity[BRIDGES] = { Success: true, Results: [{ ExternalConnectionID: null }] };
        mocks.rosterRoomForBridge = 'mj-roster';
        expect(await RoomForBridge('bridge-1', provider)).toBe('mj-roster');
    });

    it('returns null when nothing knows the bridge', async () => {
        expect(await RoomForBridge('bridge-x', provider)).toBeNull();
    });
});
