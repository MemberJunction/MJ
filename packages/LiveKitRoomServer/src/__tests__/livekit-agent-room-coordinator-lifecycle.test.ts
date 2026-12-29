import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const runViewMock = vi.fn();
vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        RunView: { FromMetadataProvider: () => ({ RunView: runViewMock }) },
    };
});

import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import {
    BaseRealtimeSession,
    type IRealtimeSession,
    type RealtimeInputFrame,
    type RealtimeSessionError,
    type RealtimeToolDefinition,
    type RealtimeTranscript,
} from '@memberjunction/ai';
import type {
    MJAIAgentSessionBridgeEntity,
    MJAIBridgeProviderEntity,
} from '@memberjunction/core-entities';
import {
    BaseRealtimeBridge,
    BridgeNativeSdkRegistry,
    type BridgeDisconnectReason,
} from '@memberjunction/ai-bridge-base';
import {
    AIBridgeEngine,
    type ActiveBridgeSession,
    type IHostInstanceIdentity,
    type StartBridgeSessionParams,
} from '@memberjunction/ai-bridge-server';
import {
    LiveKitBridge,
    type ILiveKitRoomSdk,
    type LiveKitParticipant,
} from '@memberjunction/ai-bridge-livekit';
import {
    LIVEKIT_BRIDGE_DRIVER_CLASS,
    LiveKitAgentRoomCoordinator,
    type BridgeOps,
} from '../livekit-agent-room-coordinator';
import { LiveKitTokenService } from '../livekit-token-service';
import { LiveKitWebhookParser, type WebhookReceiverLike } from '../livekit-webhook';

const TEST_LIVEKIT_CONFIG = {
    ServerUrl: 'wss://test.livekit.cloud',
    ApiKey: 'devkey',
    ApiSecret: 'devsecretdevsecretdevsecret123456',
};

const TEST_USER = new UserInfo(null, {
    ID: 'user-lk-lifecycle-1',
    Name: 'LiveKit Lifecycle User',
    Email: 'lk.lifecycle@example.com',
    IsActive: true,
    Type: 'User',
});

const TEST_HOST_IDENTITY: IHostInstanceIdentity = {
    GetHostInstanceID: () => 'host-lk-lifecycle:1:boot',
    GetInstancePrefix: () => 'host-lk-lifecycle:1:',
    IsPriorBoot: () => false,
};

type MockBridgeRow = Pick<
    MJAIAgentSessionBridgeEntity,
    'ID' | 'Status' | 'CloseReason' | 'NewRecord' | 'Save' | 'Load'
>;

function makeProviderEntity(): MJAIBridgeProviderEntity {
    const entity: Pick<MJAIBridgeProviderEntity, 'ID' | 'Name' | 'DriverClass' | 'SupportedFeaturesObject'> = {
        ID: 'provider-lk-1',
        Name: 'LiveKit Test Provider',
        DriverClass: LIVEKIT_BRIDGE_DRIVER_CLASS,
        SupportedFeaturesObject: {
            OnDemandJoin: true,
            AudioIn: true,
            AudioOut: true,
            SpeakerDiarization: true,
        },
    };
    return entity as MJAIBridgeProviderEntity;
}

class LifecycleRealtimeSession extends BaseRealtimeSession {
    public CloseCalls = 0;
    public readonly SpokenTurns: string[] = [];
    private errorHandler?: (e: RealtimeSessionError) => void;

    public override SendInput(_frame: RealtimeInputFrame): void {
        /* no-op */
    }
    public override async RegisterTools(_tools: RealtimeToolDefinition[]): Promise<void> {
        /* no-op */
    }
    public override OnOutput(_handler: (chunk: ArrayBuffer) => void): void {
        /* no-op */
    }
    public override OnTranscript(_handler: (t: RealtimeTranscript) => void): void {
        /* no-op */
    }
    public override OnToolCall(): void {
        /* no-op */
    }
    public override async SendToolResult(): Promise<void> {
        /* no-op */
    }
    public override OnInterruption(): void {
        /* no-op */
    }
    public override OnError(handler: (error: RealtimeSessionError) => void): void {
        this.errorHandler = handler;
    }
    public override OnUsage(): void {
        /* no-op */
    }
    public override RequestSpokenTurn = (instructions: string): boolean => {
        this.SpokenTurns.push(instructions);
        return true;
    };
    public override async Close(): Promise<void> {
        this.CloseCalls++;
        this.DisposeReconnectTimers();
    }
    protected override emitSessionError(error: RealtimeSessionError): void {
        this.errorHandler?.(error);
    }
}

interface FakeSdkController {
    Sdk: ILiveKitRoomSdk;
    EmitRoomDisconnected: (reason?: string) => void;
    DisconnectCalls: number;
}

function makeFakeLiveKitSdk(roomName: string, participants: LiveKitParticipant[] = []): FakeSdkController {
    let disconnectedCb: ((reason?: string) => void) | undefined;
    const controller: FakeSdkController = {
        DisconnectCalls: 0,
        Sdk: {
            connect: async () => ({ BotIdentity: 'agent-bot-1', RoomName: roomName }),
            disconnect: async () => {
                controller.DisconnectCalls++;
            },
            publishAudioFrame: () => undefined,
            flushOutboundAudio: () => undefined,
            onAudioTrack: () => undefined,
            onParticipantJoin: () => undefined,
            onParticipantLeave: () => undefined,
            getParticipants: async () => participants,
            sendDataMessage: async () => undefined,
            onDisconnected: (cb) => {
                disconnectedCb = cb;
            },
        },
        EmitRoomDisconnected: (reason?: string) => {
            disconnectedCb?.(reason);
        },
    };
    return controller;
}

function makeStubBridgeOps(): {
    Ops: BridgeOps;
    StartCalls: StartBridgeSessionParams[];
    StopCalls: Array<{ ID: string; Reason: BridgeDisconnectReason; User?: UserInfo; Provider?: IMetadataProvider }>;
    EndHookMap: Map<string, (reason: BridgeDisconnectReason) => void | Promise<void>>;
    StopShouldFail: boolean;
} {
    let seq = 0;
    const startCalls: StartBridgeSessionParams[] = [];
    const stopCalls: Array<{ ID: string; Reason: BridgeDisconnectReason; User?: UserInfo; Provider?: IMetadataProvider }> = [];
    const endHookMap = new Map<string, (reason: BridgeDisconnectReason) => void | Promise<void>>();
    const state = {
        StopShouldFail: false,
        Ops: {
            Config: vi.fn(async () => undefined),
            ProviderByDriverClass: vi.fn(() => makeProviderEntity()),
            StartBridgeSession: vi.fn(async (params: StartBridgeSessionParams) => {
                startCalls.push(params);
                const id = `lk-lifecycle-bridge-${++seq}`;
                if (params.OnSessionEnded) {
                    endHookMap.set(id, params.OnSessionEnded);
                }
                const active: Pick<ActiveBridgeSession, 'SessionBridgeID' | 'AgentSessionID'> = {
                    SessionBridgeID: id,
                    AgentSessionID: params.AgentSessionID,
                };
                return active as ActiveBridgeSession;
            }),
            StopBridgeSession: vi.fn(async (id: string, reason: BridgeDisconnectReason, user?: UserInfo, provider?: IMetadataProvider) => {
                stopCalls.push({ ID: id, Reason: reason, User: user, Provider: provider });
                if (state.StopShouldFail) {
                    throw new Error('stop failed');
                }
                await endHookMap.get(id)?.(reason);
                return true;
            }),
            ReconfigureSessionToMeeting: vi.fn(() => true),
        } satisfies BridgeOps,
        StartCalls: startCalls,
        StopCalls: stopCalls,
        EndHookMap: endHookMap,
    };
    return state;
}

describe('LiveKitAgentRoomCoordinator — greeting propagation & room-close self-termination', () => {
    const coordinator = LiveKitAgentRoomCoordinator.Instance;

    beforeEach(() => {
        runViewMock.mockReset();
        runViewMock.mockResolvedValue({ Success: true, Results: [] });
        coordinator.SetTokenService(new LiveKitTokenService(TEST_LIVEKIT_CONFIG));
        coordinator.SetRoomTeardownHook(undefined);
        coordinator.SetFailedStartRecorder(undefined);
        coordinator.SetTurnToolBinder(undefined);
    });

    afterEach(async () => {
        for (const active of [...AIBridgeEngine.Instance.ActiveSessions]) {
            await AIBridgeEngine.Instance.StopBridgeSession(active.SessionBridgeID, 'Explicit');
        }
        coordinator.SetBridgeOps(AIBridgeEngine.Instance);
        coordinator.SetRoomTeardownHook(undefined);
        vi.useRealTimers();
    });

    it('propagates SuppressInboundAudioDuringGreeting from StartAgentRoomSessionParams and AgentRoomHostOptions (top-level wins)', async () => {
        const stub = makeStubBridgeOps();
        coordinator.SetBridgeOps(stub.Ops);
        coordinator.SetSessionFactory(async () => new LifecycleRealtimeSession());

        const hostPolicy = { Mode: 'drop' as const, MaxDurationMs: 4000, GreetingInstructions: 'Host greeting.' };
        const topPolicy = { Mode: 'buffer' as const, MaxDurationMs: 6500, GreetingInstructions: 'Top greeting.' };

        const first = await coordinator.StartAgentRoomSession({
            AgentSessionID: 'sess-prop-1',
            RoomName: 'room-prop-1',
            AgentName: 'Sage',
            Host: { SuppressInboundAudioDuringGreeting: hostPolicy },
        });
        expect(stub.StartCalls[0].SuppressInboundAudioDuringGreeting).toEqual(hostPolicy);

        const second = await coordinator.StartAgentRoomSession({
            AgentSessionID: 'sess-prop-2',
            RoomName: 'room-prop-2',
            AgentName: 'Sage',
            SuppressInboundAudioDuringGreeting: topPolicy,
            Host: { SuppressInboundAudioDuringGreeting: hostPolicy },
        });
        expect(stub.StartCalls[1].SuppressInboundAudioDuringGreeting).toEqual(topPolicy);

        await coordinator.StopAgentRoomSession(first.SessionBridgeID, 'Explicit');
        await coordinator.StopAgentRoomSession(second.SessionBridgeID, 'Explicit');
    });

    it('self-terminates all agents in a room on HandleRoomClosed via existing BridgeDisconnectReason paths without leaking handles', async () => {
        const stub = makeStubBridgeOps();
        coordinator.SetBridgeOps(stub.Ops);
        coordinator.SetSessionFactory(async () => new LifecycleRealtimeSession());

        const metadataProvider: Pick<IMetadataProvider, 'GetEntityObject'> = {
            GetEntityObject: vi.fn(),
        };
        const teardownHook = vi.fn(async () => undefined);
        coordinator.SetRoomTeardownHook(teardownHook);

        const hostEndedReasons: BridgeDisconnectReason[] = [];
        const a1 = await coordinator.StartAgentRoomSession({
            AgentSessionID: 'sess-close-1',
            RoomName: 'CloseRoom-A',
            AgentName: 'Sage',
            ContextUser: TEST_USER,
            MetadataProvider: metadataProvider as IMetadataProvider,
            Host: { OnSessionEnded: (r) => { hostEndedReasons.push(r); } },
        });
        const a2 = await coordinator.StartAgentRoomSession({
            AgentSessionID: 'sess-close-2',
            RoomName: 'closeroom-a',
            AgentName: 'Alex',
            ContextUser: TEST_USER,
            MetadataProvider: metadataProvider as IMetadataProvider,
            Host: { OnSessionEnded: (r) => { hostEndedReasons.push(r); } },
        });

        expect(coordinator.GetAgentsInRoom('CloseRoom-A')).toHaveLength(2);
        expect(coordinator.GetRoomForBridge(a1.SessionBridgeID)).toBe('closeroom-a');

        const terminated = await coordinator.HandleRoomClosed('CloseRoom-A', 'HostEnded');
        expect(terminated).toBe(2);
        expect(stub.StopCalls).toHaveLength(2);
        expect(stub.StopCalls.map((c) => ({ ID: c.ID, Reason: c.Reason, HasUser: c.User === TEST_USER }))).toEqual([
            { ID: a1.SessionBridgeID, Reason: 'HostEnded', HasUser: true },
            { ID: a2.SessionBridgeID, Reason: 'HostEnded', HasUser: true },
        ]);
        expect(hostEndedReasons).toEqual(['HostEnded', 'HostEnded']);
        expect(teardownHook).toHaveBeenCalledTimes(1);
        expect(coordinator.GetAgentsInRoom('CloseRoom-A')).toEqual([]);
        expect(coordinator.GetRoomForBridge(a1.SessionBridgeID)).toBeUndefined();
        expect(coordinator.GetRoomForBridge(a2.SessionBridgeID)).toBeUndefined();

        // Idempotent repeat call does not re-stop already-terminated bridges
        const secondTerminate = await coordinator.HandleRoomClosed('CloseRoom-A', 'HostEnded');
        expect(secondTerminate).toBe(0);
        expect(stub.StopCalls).toHaveLength(2);
    });

    it('deduplicates concurrent HandleRoomClosed calls and cleans up handles even if StopBridgeSession fails', async () => {
        const stub = makeStubBridgeOps();
        coordinator.SetBridgeOps(stub.Ops);
        coordinator.SetSessionFactory(async () => new LifecycleRealtimeSession());

        const started = await coordinator.StartAgentRoomSession({
            AgentSessionID: 'sess-concurrent-1',
            RoomName: 'concurrent-close-room',
            AgentName: 'Sage',
        });

        stub.StopShouldFail = true;
        const consoleErr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            const [c1, c2] = await Promise.all([
                coordinator.HandleRoomClosed('concurrent-close-room', 'Shutdown'),
                coordinator.HandleRoomClosed('concurrent-close-room', 'HostEnded'),
            ]);
            expect(c1 + c2).toBeGreaterThanOrEqual(1);
            expect(stub.StopCalls).toHaveLength(1);
            expect(stub.StopCalls[0].Reason).toBe('Shutdown');
            expect(coordinator.GetAgentsInRoom('concurrent-close-room')).toEqual([]);
            expect(coordinator.GetRoomForBridge(started.SessionBridgeID)).toBeUndefined();
        } finally {
            consoleErr.mockRestore();
        }
    });

    it('cancels an in-flight StartAgentRoomSession cleanly when HandleRoomClosed fires before bridge start resolves', async () => {
        const stub = makeStubBridgeOps();
        let releaseFactory: ((s: IRealtimeSession) => void) | undefined;
        const session = new LifecycleRealtimeSession();
        coordinator.SetBridgeOps(stub.Ops);
        coordinator.SetSessionFactory(
            () =>
                new Promise<IRealtimeSession>((resolve) => {
                    releaseFactory = resolve;
                }),
        );

        const pendingStart = coordinator.StartAgentRoomSession({
            AgentSessionID: 'sess-inflight-1',
            RoomName: 'inflight-close-room',
            AgentName: 'Sage',
        });

        await vi.waitFor(() => expect(releaseFactory).toBeDefined());
        await coordinator.HandleRoomClosed('inflight-close-room', 'HostEnded');
        releaseFactory?.(session);

        await expect(pendingStart).rejects.toThrow(/closed before agent session/i);
        expect(session.CloseCalls).toBe(1);
        expect(stub.StartCalls).toHaveLength(0);
        expect(coordinator.GetAgentsInRoom('inflight-close-room')).toEqual([]);
    });

    it('self-terminates immediately via AIBridgeEngine + LiveKitBridge when LiveKit room disconnects, clearing greeting failsafe timers and bridge handles', async () => {
        vi.useFakeTimers();
        const engine = AIBridgeEngine.Instance;
        engine.SetHostInstanceIdentity(TEST_HOST_IDENTITY);
        coordinator.SetBridgeOps(engine);

        const fakeSdk = makeFakeLiveKitSdk('livekit-real-close-room', []);
        const providerEntity = makeProviderEntity();
        vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
        vi.spyOn(engine, 'ProviderByDriverClass').mockReturnValue(providerEntity);

        const rows = new Map<string, MockBridgeRow>();
        let rowSeq = 0;
        const provider: Pick<IMetadataProvider, 'GetEntityObject'> = {
            GetEntityObject: vi.fn(async () => {
                let boundId = `real-lk-bridge-${++rowSeq}`;
                const row: MockBridgeRow = {
                    ID: boundId,
                    Status: 'Pending',
                    CloseReason: null,
                    NewRecord: vi.fn(() => true),
                    Save: vi.fn(async () => {
                        rows.set(boundId, row);
                        return true;
                    }),
                    Load: vi.fn(async (loadId: string) => {
                        const existing = rows.get(loadId);
                        if (!existing) {
                            return false;
                        }
                        boundId = loadId;
                        row.ID = existing.ID;
                        row.Status = existing.Status;
                        row.CloseReason = existing.CloseReason;
                        return true;
                    }),
                };
                return row as MJAIAgentSessionBridgeEntity;
            }),
        };

        // Intercept BridgeNativeSdkRegistry.Apply so LiveKitBridge receives our fake SDK instead of live rtc-node
        const applySpy = vi.spyOn(BridgeNativeSdkRegistry.Instance, 'Apply').mockImplementation((_driverClass, driver) => {
            if (driver instanceof LiveKitBridge) {
                driver.SetSdkFactory(() => fakeSdk.Sdk);
            }
            return true;
        });
        const originalFactory = MJGlobal.Instance.ClassFactory.CreateInstance.bind(MJGlobal.Instance.ClassFactory);
        const createSpy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation((baseClass, key) => {
            if (baseClass === BaseRealtimeBridge && key === LIVEKIT_BRIDGE_DRIVER_CLASS) {
                const bridge = new LiveKitBridge();
                bridge.SetSdkFactory(() => fakeSdk.Sdk);
                return bridge as ReturnType<typeof originalFactory>;
            }
            return originalFactory(baseClass, key);
        });

        const modelSession = new LifecycleRealtimeSession();
        coordinator.SetSessionFactory(async () => modelSession);
        const endedReasons: BridgeDisconnectReason[] = [];

        try {
            const started = await coordinator.StartAgentRoomSession({
                AgentSessionID: 'sess-real-close-1',
                RoomName: 'livekit-real-close-room',
                AgentName: 'Sage',
                ContextUser: TEST_USER,
                MetadataProvider: provider as IMetadataProvider,
                SuppressInboundAudioDuringGreeting: {
                    Mode: 'buffer',
                    MaxDurationMs: 12_000,
                    GreetingInstructions: 'Welcome to the live room.',
                },
                Host: {
                    OnSessionEnded: (reason) => {
                        endedReasons.push(reason);
                    },
                },
            });

            expect(modelSession.SpokenTurns).toEqual(['Welcome to the live room.']);
            const active = engine.ActiveSessions.find((s) => s.SessionBridgeID === started.SessionBridgeID);
            expect(active?.GreetingSuppression?.Active).toBe(true);
            expect(active?.GreetingSuppression?.FailsafeTimer).toBeDefined();
            expect(coordinator.GetAgentsInRoom('livekit-real-close-room')).toHaveLength(1);

            // LiveKit SFU closes the room BEFORE any human joins (HasSeenHuman === false) and BEFORE failsafe expires
            fakeSdk.EmitRoomDisconnected('ROOM_DELETED');

            await vi.waitFor(() => expect(endedReasons).toEqual(['HostEnded']));

            expect(engine.ActiveSessions.some((s) => s.SessionBridgeID === started.SessionBridgeID)).toBe(false);
            expect(coordinator.GetAgentsInRoom('livekit-real-close-room')).toEqual([]);
            expect(coordinator.GetRoomForBridge(started.SessionBridgeID)).toBeUndefined();
            expect(active?.GreetingSuppression?.Active).toBe(false);
            expect(active?.GreetingSuppression?.FailsafeTimer).toBeUndefined();
            expect(modelSession.CloseCalls).toBe(1);
            expect(fakeSdk.DisconnectCalls).toBe(1);
            expect(rows.get(started.SessionBridgeID)?.Status).toBe('Disconnected');
            expect(rows.get(started.SessionBridgeID)?.CloseReason).toBe('HostEnded');
        } finally {
            applySpy.mockRestore();
            createSpy.mockRestore();
            vi.restoreAllMocks();
        }
    });

    it('routes LiveKitWebhookParser room_finished events to HandleRoomClosed with BridgeDisconnectReason HostEnded', async () => {
        const stub = makeStubBridgeOps();
        coordinator.SetBridgeOps(stub.Ops);
        coordinator.SetSessionFactory(async () => new LifecycleRealtimeSession());

        const started = await coordinator.StartAgentRoomSession({
            AgentSessionID: 'sess-webhook-close-1',
            RoomName: 'webhook-room-99',
            AgentName: 'Sage',
        });

        const receiver: WebhookReceiverLike = {
            receive: vi.fn(async () => ({ event: 'room_finished', room: { name: 'webhook-room-99' } })),
        };
        const parser = new LiveKitWebhookParser(TEST_LIVEKIT_CONFIG, receiver);
        const parsed = await parser.Parse('{}', 'auth');
        expect(parsed.Event).toBe('room_finished');

        await vi.waitFor(() => expect(stub.StopCalls).toHaveLength(1));
        expect(stub.StopCalls[0]).toMatchObject({
            ID: started.SessionBridgeID,
            Reason: 'HostEnded',
        });
        expect(coordinator.GetAgentsInRoom('webhook-room-99')).toEqual([]);
    });
});
