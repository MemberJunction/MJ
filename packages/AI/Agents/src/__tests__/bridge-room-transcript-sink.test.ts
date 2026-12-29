import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the core module so the sink's `new RunView()` + loggers are controllable. RunView is the only
// runtime value the sink pulls from core (UserInfo/IMetadataProvider are type-only).
const { runViewMock } = vi.hoisted(() => ({ runViewMock: vi.fn() }));
vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
        UserInfo: class {},
        RunView: class {
            RunView = runViewMock;
        },
    };
});

import { Metadata, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import {
    CreateBridgeRoomTranscriptSink,
    ParseParticipantIdentity,
    type BridgeTranscriptLineInput,
} from '../realtime/bridge-room-transcript-sink';

interface FakeTranscriptEntity {
    ID: string;
    ConversationID?: string;
    Role?: string;
    Message?: string;
    AgentSessionID?: string;
    AgentID?: string;
    ExternalID?: string;
    TypeID?: string;
    ApplicationScope?: string;
    ApplicationID?: string;
    UserID?: string;
    Name?: string;
    HiddenToUser?: boolean;
    UtteranceStartMs?: number;
    UtteranceEndMs?: number;
    NewRecord: ReturnType<typeof vi.fn>;
    Load: ReturnType<typeof vi.fn>;
    MarkServerAuthoredReply: ReturnType<typeof vi.fn>;
    Save: ReturnType<typeof vi.fn>;
    LatestResult: { CompleteMessage: string };
}

/** A minimal fake BaseEntity that records assigned fields as own properties + a settable id. */
function makeFakeEntity(
    id: string,
    savedStore?: Map<string, Partial<FakeTranscriptEntity>>,
): FakeTranscriptEntity {
    const entity: FakeTranscriptEntity = {
        ID: id,
        NewRecord: vi.fn(),
        Load: vi.fn(async (targetId: string) => {
            const existing = savedStore?.get(targetId);
            if (!existing) {
                return false;
            }
            Object.assign(entity, existing);
            return true;
        }),
        MarkServerAuthoredReply: vi.fn(),
        Save: vi.fn(async () => {
            if (savedStore) {
                savedStore.set(entity.ID, {
                    ID: entity.ID,
                    ConversationID: entity.ConversationID,
                    Role: entity.Role,
                    Message: entity.Message,
                    AgentSessionID: entity.AgentSessionID,
                    AgentID: entity.AgentID,
                    ExternalID: entity.ExternalID,
                    TypeID: entity.TypeID,
                    ApplicationScope: entity.ApplicationScope,
                    ApplicationID: entity.ApplicationID,
                    UserID: entity.UserID,
                    Name: entity.Name,
                    HiddenToUser: entity.HiddenToUser,
                    UtteranceStartMs: entity.UtteranceStartMs,
                    UtteranceEndMs: entity.UtteranceEndMs,
                });
            }
            return true;
        }),
        LatestResult: { CompleteMessage: '' },
    };
    return entity;
}

/** Provider that returns the same Conversation entity but a FRESH detail per GetEntityObject (no cross-test bleed). */
function makeProvider(conv: FakeTranscriptEntity): {
    provider: IMetadataProvider;
    details: FakeTranscriptEntity[];
    savedDetails: Map<string, Partial<FakeTranscriptEntity>>;
} {
    const details: FakeTranscriptEntity[] = [];
    const savedDetails = new Map<string, Partial<FakeTranscriptEntity>>();
    const provider: IMetadataProvider = Object.assign(new Metadata(), {
        GetEntityObject: vi.fn(async (name: string) => {
            if (name === 'MJ: Conversations') {
                return conv;
            }
            const d = makeFakeEntity(`detail-${details.length}`, savedDetails);
            details.push(d);
            return d;
        }),
    });
    return { provider, details, savedDetails };
}

const user: UserInfo = Object.assign(new UserInfo(), { ID: 'user-1' });

describe('CreateBridgeRoomTranscriptSink (bridge-room-transcript-sink)', () => {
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
        expect(conv.TypeID).toBe('2E9EF85D-D18A-4B8E-B6AB-F65C7F91A926');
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

    it('F11: updates previous row in-place when ReplacesPrevious is true', async () => {
        runViewMock.mockResolvedValue({ Success: true, Results: [{ ID: 'conv-f11' }] });
        const conv = makeFakeEntity('conv-f11');
        const { provider, savedDetails } = makeProvider(conv);

        const sink = CreateBridgeRoomTranscriptSink({ ConversationType: 'Meeting Room' });
        await sink(
            {
                RoomKey: 'room-f11',
                AgentSessionID: 's1',
                IsAgentSpeech: false,
                SpeakerParticipantID: 'user-abc',
                Text: 'Let us schedule',
                UtteranceStartMs: 1000,
                UtteranceEndMs: 1300,
            },
            user,
            provider,
        );
        await sink(
            {
                RoomKey: 'room-f11',
                AgentSessionID: 's1',
                IsAgentSpeech: false,
                SpeakerParticipantID: 'user-abc',
                Text: 'Let us schedule tomorrow morning',
                ReplacesPrevious: true,
                UtteranceStartMs: 1000,
                UtteranceEndMs: 1850,
            },
            user,
            provider,
        );

        const rows = Array.from(savedDetails.values());
        expect(rows).toHaveLength(1);
        expect(rows[0].Message).toBe('Let us schedule tomorrow morning');
        expect(rows[0].UtteranceEndMs).toBe(1850);
    });

    it('F12: never persists IsThought rows', async () => {
        runViewMock.mockResolvedValue({ Success: true, Results: [{ ID: 'conv-f12' }] });
        const conv = makeFakeEntity('conv-f12');
        const { provider, details } = makeProvider(conv);
        const sink = CreateBridgeRoomTranscriptSink({ ConversationType: 'Meeting Room' });

        await sink(
            {
                RoomKey: 'room-f12',
                AgentSessionID: 's1',
                IsAgentSpeech: true,
                IsThought: true,
                Text: 'Internal chain of thought',
            },
            user,
            provider,
        );
        expect(details).toHaveLength(0);
        expect(runViewMock).not.toHaveBeenCalled();
    });

    it('F13 & F14: preserves Kind narration via HiddenToUser, populates UtteranceStartMs/UtteranceEndMs, and extracts UserID via ParseParticipantIdentity', async () => {
        runViewMock.mockResolvedValue({ Success: true, Results: [{ ID: 'conv-f14' }] });
        const conv = makeFakeEntity('conv-f14');
        const { provider, details } = makeProvider(conv);
        const sink = CreateBridgeRoomTranscriptSink({ ConversationType: 'Meeting Room' });

        expect(ParseParticipantIdentity('user-9a8b7c6d-1234-4abc-9def-0123456789ab')).toEqual({
            Kind: 'user',
            UserID: '9a8b7c6d-1234-4abc-9def-0123456789ab',
        });
        expect(ParseParticipantIdentity('agent-sess-99')).toEqual({
            Kind: 'agent',
            AgentSessionID: 'sess-99',
        });
        expect(ParseParticipantIdentity(undefined)).toEqual({ Kind: 'unknown' });

        await sink(
            {
                RoomKey: 'room-f14',
                AgentSessionID: 's1',
                IsAgentSpeech: false,
                SpeakerParticipantID: 'user-9a8b7c6d-1234-4abc-9def-0123456789ab',
                Text: 'Please pull Q3 figures.',
                Kind: 'normal',
                UtteranceStartMs: 2500,
                UtteranceEndMs: 3900,
            },
            user,
            provider,
        );

        await sink(
            {
                RoomKey: 'room-f14',
                AgentSessionID: 's1',
                AgentID: 'agent-1',
                IsAgentSpeech: true,
                SpeakerParticipantID: 'agent-s1',
                Text: 'Checking the analytics cube now.',
                Kind: 'narration',
                UtteranceStartMs: 4000,
                UtteranceEndMs: 5200,
            },
            user,
            provider,
        );

        expect(details).toHaveLength(2);
        expect(details[0].UserID).toBe('9a8b7c6d-1234-4abc-9def-0123456789ab');
        expect(details[0].UtteranceStartMs).toBe(2500);
        expect(details[0].UtteranceEndMs).toBe(3900);
        expect(details[0].HiddenToUser).toBe(false);

        expect(details[1].HiddenToUser).toBe(true);
        expect(details[1].UtteranceStartMs).toBe(4000);
        expect(details[1].UtteranceEndMs).toBe(5200);
        expect(details[1].UserID).toBeUndefined();
    });
});
