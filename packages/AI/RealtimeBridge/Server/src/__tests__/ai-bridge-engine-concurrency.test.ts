import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const runViewMock = vi.fn();
vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        RunView: {
            FromMetadataProvider: () => ({ RunView: runViewMock }),
        },
    };
});

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { IRealtimeSession, RealtimeTranscript } from '@memberjunction/ai';
import type {
    MJAIBridgeProviderEntity,
    MJAIBridgeProviderEntity_IBridgeProviderFeatures,
} from '@memberjunction/core-entities';
import {
    BaseRealtimeBridge,
    BaseDetachedMediaBridge,
    BridgeConnectResult,
    BridgeDisconnectReason,
    IBridgeChannelHost,
    RealtimeBridgeContext,
} from '@memberjunction/ai-bridge-base';
import { RegisterClass } from '@memberjunction/global';
import {
    AIBridgeEngine,
    IHostInstanceIdentity,
    StartBridgeSessionParams,
    TurnModeratorContext,
} from '../ai-bridge-engine';
import { DEFAULT_HUMAN_SPEECH_HOLD_MS } from '../multi-agent-room-coordinator';
import { LoopbackBridge, LOOPBACK_BRIDGE_DRIVER_CLASS } from '../loopback-bridge';

const RACE_TELEPHONY_DRIVER = 'ConcurrencyTestTelephonyBridge';
const SLOW_DISCONNECT_DRIVER = 'ConcurrencyTestSlowDisconnectBridge';

@RegisterClass(BaseRealtimeBridge, RACE_TELEPHONY_DRIVER)
class ConcurrencyTestTelephonyBridge extends BaseDetachedMediaBridge {
    public DisconnectCalls = 0;
    public PendingDisconnect?: { promise: Promise<void>; resolve: () => void };

    public async Connect(ctx: RealtimeBridgeContext): Promise<BridgeConnectResult> {
        this.applyDetachedContext(ctx);
        this.externalCallId = `call-${Math.random().toString(36).slice(2, 8)}`;
        return {
            BotParticipantId: 'bot-tel',
            ExternalConnectionId: this.externalCallId,
        };
    }

    public async Disconnect(_reason: BridgeDisconnectReason): Promise<void> {
        this.DisconnectCalls++;
        if (this.PendingDisconnect) {
            await this.PendingDisconnect.promise;
        }
        // Real detached telephony drivers (e.g. OpenAISipBridge) emit OnCallEnded during Disconnect.
        this.emitCallEnded();
    }

    public SimulateRemoteHangup(): void {
        this.emitCallEnded();
    }
}

@RegisterClass(BaseRealtimeBridge, SLOW_DISCONNECT_DRIVER)
class ConcurrencyTestSlowDisconnectBridge extends LoopbackBridge {
    public DisconnectGate?: { promise: Promise<void>; resolve: () => void };
    public DisconnectCalls = 0;

    public override async Disconnect(reason: BridgeDisconnectReason): Promise<void> {
        this.DisconnectCalls++;
        if (this.DisconnectGate) {
            await this.DisconnectGate.promise;
        }
        await super.Disconnect(reason);
    }
}

class MockRealtimeSession implements IRealtimeSession {
    public CloseCalls = 0;
    public SpokenUpdates: string[] = [];
    private transcriptHandler?: (t: RealtimeTranscript) => void;
    private interruptionHandler?: () => void;

    public SendInput(): void {}
    public async RegisterTools(): Promise<void> {}
    public OnOutput(): void {}
    public OnTranscript(h: (t: RealtimeTranscript) => void): void {
        this.transcriptHandler = h;
    }
    public OnToolCall(): void {}
    public async SendToolResult(): Promise<void> {}
    public OnInterruption(h: () => void): void {
        this.interruptionHandler = h;
    }
    public OnError(): void {}
    public OnUsage(): void {}
    public async Close(): Promise<void> {
        this.CloseCalls++;
    }
    public RequestSpokenUpdate(instructions: string): void {
        this.SpokenUpdates.push(instructions);
    }
    public EmitTranscript(t: RealtimeTranscript): void {
        this.transcriptHandler?.(t);
    }
    public EmitInterruption(): void {
        this.interruptionHandler?.();
    }
}

interface FakeRow {
    ID: string;
    Status: string;
    CloseReason?: string | null;
    NewRecord: ReturnType<typeof vi.fn>;
    Save: ReturnType<typeof vi.fn>;
    Load: ReturnType<typeof vi.fn>;
    LatestResult?: { CompleteMessage?: string };
}

let rowSeq = 0;
function makeMetadataProvider(): { provider: IMetadataProvider; rows: Map<string, FakeRow> } {
    const rows = new Map<string, FakeRow>();
    const provider = {
        GetEntityObject: vi.fn(async () => {
            const row: FakeRow = {
                ID: `conc-bridge-${++rowSeq}`,
                Status: 'Pending',
                NewRecord: vi.fn(),
                Save: vi.fn(async () => {
                    rows.set(row.ID, row);
                    return true;
                }),
                Load: vi.fn(async (id: string) => {
                    const existing = rows.get(id);
                    if (!existing) {
                        return false;
                    }
                    Object.assign(row, {
                        ID: existing.ID,
                        Status: existing.Status,
                        CloseReason: existing.CloseReason,
                    });
                    row.Save = vi.fn(async () => {
                        existing.Status = row.Status;
                        existing.CloseReason = row.CloseReason;
                        return true;
                    });
                    return true;
                }),
                LatestResult: { CompleteMessage: '' },
            };
            return row;
        }),
    } as unknown as IMetadataProvider;
    return { provider, rows };
}

function makeProviderEntity(
    driverClass: string,
    features: MJAIBridgeProviderEntity_IBridgeProviderFeatures = { AudioIn: true, AudioOut: true },
): MJAIBridgeProviderEntity {
    return {
        ID: `prov-${driverClass}`,
        Name: driverClass,
        DriverClass: driverClass,
        SupportedFeaturesObject: features,
    } as unknown as MJAIBridgeProviderEntity;
}

function makeUser(): UserInfo {
    return { ID: 'user-conc', Email: 'conc@example.com' } as unknown as UserInfo;
}

const HOST: IHostInstanceIdentity = {
    GetHostInstanceID: () => 'conchost:1:boot',
    GetInstancePrefix: () => 'conchost:1:',
    IsPriorBoot: () => false,
};

function deferred<T = void>(): { promise: Promise<T>; resolve: (v: T) => void } {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => {
        resolve = r;
    });
    return { promise, resolve };
}

beforeEach(() => {
    runViewMock.mockReset();
    runViewMock.mockResolvedValue({ Success: true, Results: [] });
    AIBridgeEngine.Instance.SetHostInstanceIdentity(HOST);
    AIBridgeEngine.Instance.SetTranscriptSink(undefined);
    AIBridgeEngine.Instance.SetTurnModerator(undefined);
});

afterEach(async () => {
    const engine = AIBridgeEngine.Instance;
    for (const s of engine.ActiveSessions) {
        await engine.StopBridgeSession(s.SessionBridgeID, 'Explicit', s.ContextUser, s.MetadataProvider);
    }
    engine.SetTranscriptSink(undefined);
    engine.SetTurnModerator(undefined);
});

describe('AIBridgeEngine — startup/channel-plane stop race (Finding 3)', () => {
    it('does not leak a zombie Disconnected session into activeSessions when StopBridgeSession fires during wireChannelPlane', async () => {
        const engine = AIBridgeEngine.Instance;
        const { provider, rows } = makeMetadataProvider();
        const session = new MockRealtimeSession();
        const channelStartGate = deferred<void>();
        const channelClosed = vi.fn(async () => {});
        const onEnded = vi.fn();

        let capturedBridgeId: string | undefined;
        let stopPromise: Promise<boolean> | undefined;

        const channelHost: IBridgeChannelHost = {
            StartSessionChannels: vi.fn(async () => {
                // Capture the just-created bridge row ID and trigger an early stop while wireChannelPlane is awaiting.
                capturedBridgeId = [...rows.keys()][0];
                stopPromise = engine.StopBridgeSession(capturedBridgeId, 'HostEnded', makeUser(), provider);
                await channelStartGate.promise;
            }),
            GetSessionServerTools: () => [],
            ExecuteSessionServerTool: async () => ({ Success: false, Output: 'n/a' }),
            CloseSessionChannels: channelClosed,
        };

        const startPromise = engine.StartBridgeSession({
            AgentSessionID: 'agent-sess-race',
            Provider: makeProviderEntity(LOOPBACK_BRIDGE_DRIVER_CLASS),
            RealtimeSession: session,
            Address: 'loopback://early-stop-room',
            ChannelHost: channelHost,
            OnSessionEnded: onEnded,
            ContextUser: makeUser(),
            MetadataProvider: provider,
        });

        // Wait until StartSessionChannels has started and triggered StopBridgeSession.
        await vi.waitFor(() => {
            expect(stopPromise).toBeDefined();
        });

        channelStartGate.resolve();
        const active = await startPromise;
        await stopPromise;

        // No zombie session remains in activeSessions; DB is Disconnected; realtime session closed once; OnSessionEnded called once.
        expect(engine.ActiveSessions.some((s) => s.SessionBridgeID === active.SessionBridgeID)).toBe(false);
        expect(rows.get(active.SessionBridgeID)?.Status).toBe('Disconnected');
        expect(session.CloseCalls).toBe(1);
        expect(onEnded).toHaveBeenCalledTimes(1);
        expect(channelClosed).toHaveBeenCalled();
    });
});

describe('AIBridgeEngine — concurrent StopBridgeSession deduplication (Finding 4)', () => {
    it('deduplicates concurrent StopBridgeSession calls and fires disconnectDriver and OnSessionEnded at most once', async () => {
        const engine = AIBridgeEngine.Instance;
        const { provider } = makeMetadataProvider();
        const session = new MockRealtimeSession();
        const onEnded = vi.fn();

        const active = await engine.StartBridgeSession({
            AgentSessionID: 'agent-sess-tel',
            Provider: makeProviderEntity(RACE_TELEPHONY_DRIVER),
            RealtimeSession: session,
            Address: '+15551234567',
            OnSessionEnded: onEnded,
            ContextUser: makeUser(),
            MetadataProvider: provider,
        });

        const bridge = active.Bridge as ConcurrencyTestTelephonyBridge;
        const discGate = deferred<void>();
        bridge.PendingDisconnect = discGate;

        // Fire two concurrent stops plus a telephony OnCallEnded while disconnectDriver is awaiting.
        const p1 = engine.StopBridgeSession(active.SessionBridgeID, 'Explicit', makeUser(), provider);
        const p2 = engine.StopBridgeSession(active.SessionBridgeID, 'HostEnded', makeUser(), provider);
        bridge.SimulateRemoteHangup();

        discGate.resolve();
        const [r1, r2] = await Promise.all([p1, p2]);

        expect(r1).toBe(true);
        expect(r2).toBe(true);
        expect(bridge.DisconnectCalls).toBe(1);
        expect(session.CloseCalls).toBe(1);
        expect(onEnded).toHaveBeenCalledTimes(1);
    });
});

describe('AIBridgeEngine — scribe handoff skips Ending sessions (Finding 5)', () => {
    it('never hands room scribe ownership to an Ending session and never strands roomScribes on a removed bridge', async () => {
        const engine = AIBridgeEngine.Instance;
        engine.SetTranscriptSink({ WriteLine: vi.fn() });
        const { provider } = makeMetadataProvider();

        // Start S2 first so S2 is elected room scribe, then start S1 in the same room.
        const s2 = await engine.StartBridgeSession({
            AgentSessionID: 'agent-s2',
            Provider: makeProviderEntity(SLOW_DISCONNECT_DRIVER),
            RealtimeSession: new MockRealtimeSession(),
            Address: 'loopback://scribe-race-room',
            ContextUser: makeUser(),
            MetadataProvider: provider,
        });
        const s1 = await engine.StartBridgeSession({
            AgentSessionID: 'agent-s1',
            Provider: makeProviderEntity(SLOW_DISCONNECT_DRIVER),
            RealtimeSession: new MockRealtimeSession(),
            Address: 'loopback://scribe-race-room',
            ContextUser: makeUser(),
            MetadataProvider: provider,
        });

        expect(s2.IsTranscriptScribe).toBe(true);
        expect(s1.IsTranscriptScribe).toBe(false);

        const s1Gate = deferred<void>();
        (s1.Bridge as ConcurrencyTestSlowDisconnectBridge).DisconnectGate = s1Gate;

        // S1 begins stopping (Ending=true) and suspends inside disconnectDriver.
        const stopS1 = engine.StopBridgeSession(s1.SessionBridgeID, 'Explicit', makeUser(), provider);
        await Promise.resolve();

        // While S1 is mid-teardown, scribe S2 stops — must NOT hand scribe to ending S1.
        await engine.StopBridgeSession(s2.SessionBridgeID, 'Explicit', makeUser(), provider);
        expect(s1.IsTranscriptScribe).toBe(false);

        // Finish S1's teardown.
        s1Gate.resolve();
        await stopS1;

        // A future session S3 joining the same room MUST be elected scribe (proving roomScribes is not stranded on S1).
        const s3 = await engine.StartBridgeSession({
            AgentSessionID: 'agent-s3',
            Provider: makeProviderEntity(SLOW_DISCONNECT_DRIVER),
            RealtimeSession: new MockRealtimeSession(),
            Address: 'loopback://scribe-race-room',
            ContextUser: makeUser(),
            MetadataProvider: provider,
        });
        expect(s3.IsTranscriptScribe).toBe(true);
    });
});

describe('AIBridgeEngine — room turn moderator mutex and barge-in epoch (Finding 6)', () => {
    it('maintains mutex exclusion when last agents leave and new agents rejoin during an in-flight moderator call', async () => {
        const engine = AIBridgeEngine.Instance;
        const { provider } = makeMetadataProvider();

        let inFlight = 0;
        let maxInFlight = 0;
        const call1Gate = deferred<string[]>();
        let callCount = 0;

        engine.SetTurnModerator(async (_ctx: TurnModeratorContext) => {
            callCount++;
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            try {
                if (callCount === 1) {
                    return await call1Gate.promise;
                }
                return [];
            } finally {
                inFlight--;
            }
        });

        const base = (agentSessionId: string, name: string, session: MockRealtimeSession): StartBridgeSessionParams => ({
            AgentSessionID: agentSessionId,
            AgentNames: [name],
            Provider: makeProviderEntity(LOOPBACK_BRIDGE_DRIVER_CLASS),
            RealtimeSession: session,
            Address: 'loopback://mod-mutex-room',
            DisableAutoResponse: true,
            ContextUser: makeUser(),
            MetadataProvider: provider,
        });

        const sessA1 = new MockRealtimeSession();
        const sessB1 = new MockRealtimeSession();
        const a1 = await engine.StartBridgeSession(base('mod-a1', 'Alice', sessA1));
        const b1 = await engine.StartBridgeSession(base('mod-b1', 'Bob', sessB1));

        // Trigger moderator call 1 from a human utterance.
        sessA1.EmitTranscript({ Role: 'user', Text: 'Hey team, thoughts?', IsFinal: true, Speaker: 'human-1' });
        await vi.waitFor(() => expect(callCount).toBe(1));
        expect(inFlight).toBe(1);

        // Both agents leave the room while call 1 is STILL in flight.
        await engine.StopBridgeSession(a1.SessionBridgeID, 'Explicit', makeUser(), provider);
        await engine.StopBridgeSession(b1.SessionBridgeID, 'Explicit', makeUser(), provider);

        // New agents rejoin the same room and receive a fresh human utterance while call 1 is still awaiting.
        const sessA2 = new MockRealtimeSession();
        const sessB2 = new MockRealtimeSession();
        await engine.StartBridgeSession(base('mod-a2', 'Alice2', sessA2));
        await engine.StartBridgeSession(base('mod-b2', 'Bob2', sessB2));
        sessA2.EmitTranscript({ Role: 'user', Text: 'New question after rejoin', IsFinal: true, Speaker: 'human-1' });
        await Promise.resolve();

        // Call 2 must NOT overlap call 1!
        expect(maxInFlight).toBe(1);

        // Release call 1 (which returned stale pre-teardown agent id) — call 2 runs after call 1 exits.
        call1Gate.resolve(['mod-a1']);
        await vi.waitFor(() => expect(callCount).toBe(2));
        expect(maxInFlight).toBe(1);
        expect(sessA1.SpokenUpdates).toHaveLength(0);
    });

    it('discards a stale pre-barge-in moderator decision when a human interrupts while the moderator is in flight', async () => {
        const engine = AIBridgeEngine.Instance;
        const { provider } = makeMetadataProvider();

        const modGate = deferred<string[]>();
        let modCalls = 0;
        engine.SetTurnModerator(async () => {
            modCalls++;
            return await modGate.promise;
        });

        const sessA = new MockRealtimeSession();
        const sessB = new MockRealtimeSession();
        await engine.StartBridgeSession({
            AgentSessionID: 'barge-a',
            AgentNames: ['Alice'],
            Provider: makeProviderEntity(LOOPBACK_BRIDGE_DRIVER_CLASS),
            RealtimeSession: sessA,
            Address: 'loopback://mod-barge-room',
            DisableAutoResponse: true,
            ContextUser: makeUser(),
            MetadataProvider: provider,
        });
        await engine.StartBridgeSession({
            AgentSessionID: 'barge-b',
            AgentNames: ['Bob'],
            Provider: makeProviderEntity(LOOPBACK_BRIDGE_DRIVER_CLASS),
            RealtimeSession: sessB,
            Address: 'loopback://mod-barge-room',
            DisableAutoResponse: true,
            ContextUser: makeUser(),
            MetadataProvider: provider,
        });

        // Human utterance triggers moderator call.
        sessA.EmitTranscript({ Role: 'user', Text: 'Tell me about Q3', IsFinal: true, Speaker: 'human-1' });
        await vi.waitFor(() => expect(modCalls).toBe(1));

        // Human barges in while moderator is still thinking.
        sessA.EmitInterruption();

        // Now the stale pre-barge-in moderator call resolves picking Bob — must be discarded!
        modGate.resolve(['barge-b']);
        await Promise.resolve();
        await Promise.resolve();

        expect(sessB.SpokenUpdates).toHaveLength(0);
        expect(sessA.SpokenUpdates).toHaveLength(0);
    });
});

describe('AIBridgeEngine — moderator state of a room', () => {
    const roomParams = (id: string, room: string, session: MockRealtimeSession, provider: IMetadataProvider): StartBridgeSessionParams => ({
        AgentSessionID: id,
        AgentNames: [id],
        Provider: makeProviderEntity(LOOPBACK_BRIDGE_DRIVER_CLASS),
        RealtimeSession: session,
        Address: room,
        DisableAutoResponse: true,
        FullDuplex: true,
        FullDuplexTurnGate: true,
        ContextUser: makeUser(),
        MetadataProvider: provider,
    });
    const epochKeys = (): string[] => [
        ...(AIBridgeEngine.Instance as unknown as { roomModeratorEpoch: Map<string, number> }).roomModeratorEpoch.keys(),
    ];

    it('answers a question when another person only makes a noise while the moderator decides', async () => {
        const engine = AIBridgeEngine.Instance;
        engine.RoomCoordinator.ConfigureLimits({ HumanSpeechHoldMs: 1 });
        try {
            const { provider } = makeMetadataProvider();
            const decision = deferred<string[]>();
            const moderator = vi.fn(() => decision.promise);
            engine.SetTurnModerator(moderator);
            const sessA = new MockRealtimeSession();
            const sessB = new MockRealtimeSession();
            const a = await engine.StartBridgeSession(roomParams('noise-a', 'loopback://noise-room', sessA, provider));
            await engine.StartBridgeSession(roomParams('noise-b', 'loopback://noise-room', sessB, provider));

            sessA.EmitTranscript({ Role: 'user', Text: 'What is the Q3 number?', IsFinal: true });
            await vi.waitFor(() => expect(moderator).toHaveBeenCalledTimes(1));
            const loud = new Int16Array(480).fill(8000);
            (a.Bridge as LoopbackBridge).EmitInbound({ Track: 'audio-in', Bytes: loud.buffer, SpeakerLabel: 'human-2', TimestampMs: Date.now() });
            await new Promise<void>((resolve) => setTimeout(resolve, 20)); // past the hold window
            decision.resolve(['noise-b']);
            await new Promise<void>((resolve) => setImmediate(resolve));

            expect(sessB.SpokenUpdates).toHaveLength(1);
        } finally {
            engine.RoomCoordinator.ConfigureLimits({ HumanSpeechHoldMs: DEFAULT_HUMAN_SPEECH_HOLD_MS });
        }
    });

    it('keeps no epoch entry for a room every agent left', async () => {
        const engine = AIBridgeEngine.Instance;
        const { provider } = makeMetadataProvider();
        const live = await engine.StartBridgeSession(roomParams('gone-a', 'loopback://gone-room', new MockRealtimeSession(), provider));
        const key = live.RoomKey!.toLowerCase();
        await engine.StopBridgeSession(live.SessionBridgeID, 'Explicit', makeUser(), provider);
        expect(epochKeys()).not.toContain(key);
    });

    it('drops the epoch entry of an empty room once its last moderator call ends', async () => {
        const engine = AIBridgeEngine.Instance;
        const { provider } = makeMetadataProvider();
        const decision = deferred<string[]>();
        const moderator = vi.fn(() => decision.promise);
        engine.SetTurnModerator(moderator);
        const sessA = new MockRealtimeSession();
        const a = await engine.StartBridgeSession(roomParams('late-a', 'loopback://late-room', sessA, provider));
        const b = await engine.StartBridgeSession(roomParams('late-b', 'loopback://late-room', new MockRealtimeSession(), provider));
        const key = a.RoomKey!.toLowerCase();
        sessA.EmitTranscript({ Role: 'user', Text: 'Any thoughts?', IsFinal: true });
        await vi.waitFor(() => expect(moderator).toHaveBeenCalledTimes(1));
        await engine.StopBridgeSession(a.SessionBridgeID, 'Explicit', makeUser(), provider);
        await engine.StopBridgeSession(b.SessionBridgeID, 'Explicit', makeUser(), provider);

        decision.resolve(['late-b']);
        await vi.waitFor(() => expect(epochKeys()).not.toContain(key));
    });
});

describe('AIBridgeEngine — a start that fails after the driver connected', () => {
    const startParams = (provider: IMetadataProvider, session: MockRealtimeSession): StartBridgeSessionParams => ({
        AgentSessionID: 'failed-start',
        Provider: makeProviderEntity(SLOW_DISCONNECT_DRIVER),
        RealtimeSession: session,
        Address: 'loopback://failed-start-room',
        ContextUser: makeUser(),
        MetadataProvider: provider,
    });

    it('disconnects the driver when the Connected status cannot be saved', async () => {
        const { provider } = makeMetadataProvider();
        const row = (await provider.GetEntityObject('MJ: AI Agent Session Bridges')) as unknown as FakeRow;
        row.Save = vi.fn(async () => row.Status !== 'Connected');
        const disconnect = vi.spyOn(ConcurrencyTestSlowDisconnectBridge.prototype, 'Disconnect');
        try {
            const params = { ...startParams(provider, new MockRealtimeSession()), ExistingBridgeRow: row as unknown as StartBridgeSessionParams['ExistingBridgeRow'] };
            await expect(AIBridgeEngine.Instance.StartBridgeSession(params)).rejects.toThrow("to 'Connected'");
            expect(disconnect).toHaveBeenCalledTimes(1);
            expect(row.Status).toBe('Failed');
        } finally {
            disconnect.mockRestore();
        }
    });

    it('disconnects the driver and takes the agent out of the room when wiring throws', async () => {
        const engine = AIBridgeEngine.Instance;
        const { provider } = makeMetadataProvider();
        const session = new MockRealtimeSession();
        session.OnTranscript = () => {
            throw new Error('wiring failed');
        };
        const disconnect = vi.spyOn(ConcurrencyTestSlowDisconnectBridge.prototype, 'Disconnect');
        const unregister = vi.spyOn(engine.RoomCoordinator, 'UnregisterRoomParticipant');
        try {
            await expect(engine.StartBridgeSession(startParams(provider, session))).rejects.toThrow('wiring failed');
            expect(disconnect).toHaveBeenCalledTimes(1);
            expect(unregister).toHaveBeenCalledWith(expect.any(String), 'failed-start');
            expect(session.CloseCalls).toBe(0); // the caller of a failed start closes its own model session
        } finally {
            disconnect.mockRestore();
            unregister.mockRestore();
        }
    });
});

describe('AIBridgeEngine — claiming an existing row', () => {
    it('connects no driver and leaves the row alone when another process claimed it', async () => {
        const { provider } = makeMetadataProvider();
        const row = (await provider.GetEntityObject('MJ: AI Agent Session Bridges')) as unknown as FakeRow;
        row.Status = 'Scheduled';
        // Another host's claim is stored, so an enforced save of this copy conflicts on HostInstanceID.
        row.Save = vi.fn(async (options?: { ConcurrencyCheck?: string }) => {
            if (options?.ConcurrencyCheck !== 'enforce') {
                return true;
            }
            Object.assign(row, { LatestResult: { CompleteMessage: 'conflict', ConcurrencyConflict: { ConflictingFields: ['HostInstanceID'] } } });
            return false;
        });
        const connect = vi.spyOn(LoopbackBridge.prototype, 'Connect');
        try {
            await expect(
                AIBridgeEngine.Instance.StartBridgeSession({
                    AgentSessionID: 'claimed-elsewhere',
                    Provider: makeProviderEntity(LOOPBACK_BRIDGE_DRIVER_CLASS),
                    RealtimeSession: new MockRealtimeSession(),
                    Address: 'loopback://claimed-room',
                    ExistingBridgeRow: row as unknown as StartBridgeSessionParams['ExistingBridgeRow'],
                    ContextUser: makeUser(),
                    MetadataProvider: provider,
                }),
            ).rejects.toThrow('conflict');
            expect(connect).not.toHaveBeenCalled();
            expect(row.Save).toHaveBeenCalledTimes(1);
        } finally {
            connect.mockRestore();
        }
    });
});
