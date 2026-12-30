import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the core module so the sink's `new RunView()` + loggers are controllable. RunView is the only
// runtime value the sink pulls from core (UserInfo/IMetadataProvider are type-only).
const { runViewMock, systemUser } = vi.hoisted(() => ({ runViewMock: vi.fn(), systemUser: { ID: 'system' } }));
vi.mock('@memberjunction/core', () => ({
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    UserInfo: class {},
    RunView: class {
        RunView = runViewMock;
    },
    WellKnownUserSource: { Instance: { GetSystemUser: async () => systemUser } },
}));

import { CreateBridgeRoomTranscriptSink, type BridgeTranscriptLineInput } from '../realtime/bridge-room-transcript-sink';

/** A minimal fake BaseEntity that records assigned fields as own properties + a settable id. */
function makeFakeEntity(id: string) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { ID: id, NewRecord: vi.fn(), MarkServerAuthoredReply: vi.fn(), Save: vi.fn(async () => true), LatestResult: { CompleteMessage: '' } } as any;
}

/** Provider that returns the same Conversation entity but a FRESH detail per GetEntityObject (no cross-test bleed). */
function makeProvider(conv: ReturnType<typeof makeFakeEntity>) {
    const details: ReturnType<typeof makeFakeEntity>[] = [];
    const provider = {
        GetEntityObject: vi.fn(async (name: string) => {
            if (name === 'MJ: Conversations') {
                return conv;
            }
            const d = makeFakeEntity(`detail-${details.length}`);
            details.push(d);
            return d;
        }),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    return { provider, details };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const user = { ID: 'user-1' } as any;

describe('CreateBridgeRoomTranscriptSink', () => {
    beforeEach(() => {
        runViewMock.mockReset();
    });

    it('creates the room Conversation (Type/scope/ExternalID) and writes an attributed AI detail for agent speech', async () => {
        runViewMock.mockResolvedValue({ Success: true, Results: [] }); // no existing room conversation
        const conv = makeFakeEntity('conv-1');
        const { provider, details } = makeProvider(conv);
        const sink = CreateBridgeRoomTranscriptSink({ ConversationType: 'Meeting Room' });

        const line: BridgeTranscriptLineInput = {
            RoomKey: 'room-X', AgentSessionID: 's1', AgentID: 'a1', IsAgentSpeech: true, SpeakerParticipantID: 'agent-s1', Text: 'hello',
        };
        await sink(line, user, provider);

        expect(conv.NewRecord).toHaveBeenCalledOnce();
        expect(conv.Type).toBe('Meeting Room');
        // The room is looked up and created as the system user, so every session finds the same conversation; the caller owns it.
        expect(runViewMock.mock.calls[0][1]).toBe(systemUser);
        expect(provider.GetEntityObject).toHaveBeenCalledWith('MJ: Conversations', systemUser);
        expect(conv.ApplicationScope).toBe('Application'); // default scope hides it from the main list
        expect(conv.ExternalID).toBe('room-X');
        expect(conv.UserID).toBe('user-1');

        expect(details).toHaveLength(1);
        expect(details[0].ConversationID).toBe('conv-1');
        expect(details[0].Role).toBe('AI');
        expect(details[0].Message).toBe('hello');
        expect(details[0].AgentSessionID).toBe('s1');
        expect(details[0].AgentID).toBe('a1');
        expect(details[0].ExternalID).toBe('agent-s1');
    });

    it('writes heard speech as a User detail with no agent attribution', async () => {
        runViewMock.mockResolvedValue({ Success: true, Results: [] });
        const conv = makeFakeEntity('conv-2');
        const { provider, details } = makeProvider(conv);
        const sink = CreateBridgeRoomTranscriptSink({ ConversationType: 'Meeting Room' });

        await sink({ RoomKey: 'room-Y', AgentSessionID: 's1', IsAgentSpeech: false, Text: 'a human spoke' }, user, provider);

        expect(details[0].Role).toBe('User');
        expect(details[0].Message).toBe('a human spoke');
        expect(details[0].AgentSessionID).toBeUndefined();
        expect(details[0].AgentID).toBeUndefined();
    });

    it('reuses an existing room Conversation instead of creating a new one', async () => {
        runViewMock.mockResolvedValue({ Success: true, Results: [{ ID: 'existing-conv' }] });
        const conv = makeFakeEntity('should-not-create');
        const { provider, details } = makeProvider(conv);
        const sink = CreateBridgeRoomTranscriptSink({ ConversationType: 'Meeting Room' });

        await sink({ RoomKey: 'room-Z', AgentSessionID: 's1', IsAgentSpeech: true, Text: 'x' }, user, provider);

        expect(conv.NewRecord).not.toHaveBeenCalled();
        expect(details[0].ConversationID).toBe('existing-conv');
    });

    it('caches the room→conversation resolution (a second line for the same room does not re-query)', async () => {
        runViewMock.mockResolvedValue({ Success: true, Results: [] });
        const conv = makeFakeEntity('conv-cache');
        const { provider } = makeProvider(conv);
        const sink = CreateBridgeRoomTranscriptSink({ ConversationType: 'Meeting Room' });

        await sink({ RoomKey: 'same-room', AgentSessionID: 's1', IsAgentSpeech: true, Text: 'one' }, user, provider);
        await sink({ RoomKey: 'same-room', AgentSessionID: 's1', IsAgentSpeech: true, Text: 'two' }, user, provider);

        // Only the FIRST line resolved the conversation (RunView once); the second hit the cache.
        expect(runViewMock).toHaveBeenCalledTimes(1);
        expect(conv.NewRecord).toHaveBeenCalledOnce();
    });

    it('no-ops without a user or provider (nothing to write under)', async () => {
        const sink = CreateBridgeRoomTranscriptSink({ ConversationType: 'Meeting Room' });
        await sink({ RoomKey: 'r', AgentSessionID: 's', IsAgentSpeech: true, Text: 't' }, undefined, undefined);
        expect(runViewMock).not.toHaveBeenCalled();
    });

    /**
     * Round 16 memory-leak fix: `roomToConversation` and `writeChains` were plain `Map`s inside this
     * closure, bound once at process startup and never evicted — every meeting room ever transcribed
     * left a permanent entry. Fixed by converting both to `MJLruCache` (10,000 entries / 24h TTL).
     * This test proves the bound is real: past the configured size, the oldest room is evicted (LRU)
     * and re-resolved on its next line, while a recently-touched room stays cached.
     */
    it('bounds the room→conversation cache so a very old room eventually gets evicted and re-resolved', async () => {
        runViewMock.mockResolvedValue({ Success: true, Results: [] }); // every lookup is a "not found" miss
        const conv = makeFakeEntity('conv-bounded');
        const { provider } = makeProvider(conv);
        const sink = CreateBridgeRoomTranscriptSink({ ConversationType: 'Meeting Room' });

        const ROOM_CACHE_MAX_SIZE = 10_000; // must match roomToConversation's MJLruCache maxSize in the sink

        for (let i = 0; i < ROOM_CACHE_MAX_SIZE + 5; i++) {
            await sink({ RoomKey: `room-${i}`, AgentSessionID: 's1', IsAgentSpeech: true, Text: 'x' }, user, provider);
        }
        const queriesAfterFill = runViewMock.mock.calls.length;
        expect(queriesAfterFill).toBe(ROOM_CACHE_MAX_SIZE + 5); // every room was a cache miss the first time

        // The very first room inserted should have been LRU-evicted — visiting it again re-queries.
        await sink({ RoomKey: 'room-0', AgentSessionID: 's1', IsAgentSpeech: true, Text: 'y' }, user, provider);
        expect(runViewMock.mock.calls.length).toBe(queriesAfterFill + 1);

        // A room visited just before the eviction check should still be cached — no re-query.
        const recentRoom = `room-${ROOM_CACHE_MAX_SIZE + 4}`;
        await sink({ RoomKey: recentRoom, AgentSessionID: 's1', IsAgentSpeech: true, Text: 'z' }, user, provider);
        expect(runViewMock.mock.calls.length).toBe(queriesAfterFill + 1);
    }, 20_000);
});
