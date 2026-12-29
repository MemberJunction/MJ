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
    BaseRealtimeBridge,
    type BridgeConnectResult,
    type BridgeMediaFrame,
    type BridgeParticipantInfo,
    type BridgeTextEvent,
    type RealtimeBridgeContext,
} from '@memberjunction/ai-bridge-base';
import {
    BaseRealtimeSession,
    type IRealtimeSession,
    type RealtimeInputFrame,
    type RealtimeSessionCapabilities,
    type RealtimeSessionError,
    type RealtimeTranscript,
} from '@memberjunction/ai';
import type {
    MJAIAgentSessionBridgeEntity,
    MJAIBridgeProviderEntity,
    MJAIBridgeProviderEntity_IBridgeProviderFeatures,
} from '@memberjunction/core-entities';
import {
    AIBridgeEngine,
    MAX_MODEL_RECOVERY_ATTEMPTS,
    type GreetingTriggerContext,
    type IHostInstanceIdentity,
    type StartBridgeSessionParams,
} from '../ai-bridge-engine';
import { LOOPBACK_BRIDGE_DRIVER_CLASS } from '../loopback-bridge';

type MockBridgeRow = Pick<
    MJAIAgentSessionBridgeEntity,
    'ID' | 'Status' | 'CloseReason' | 'NewRecord' | 'Save' | 'Load'
>;

class GreetingMockSession extends BaseRealtimeSession {
    public readonly HeardFrames: RealtimeInputFrame[] = [];
    public readonly SpokenTurns: string[] = [];
    public readonly SpokenUpdates: string[] = [];
    public readonly WaitCalls: Array<{ TimeoutMs?: number; Signal?: AbortSignal }> = [];
    public CloseCount = 0;
    public InputSampleRate?: number;
    public OutputSampleRate?: number;

    private outputHandler?: (chunk: ArrayBuffer) => void;
    private transcriptHandler?: (t: RealtimeTranscript) => void;
    private errorHandler?: (e: RealtimeSessionError) => void;
    private closeHandler?: () => void;
    private readonly supportsSpokenTurn: boolean;
    private readonly supportsSpokenUpdate: boolean;
    private readonly tracks?: RealtimeSessionCapabilities['SupportedInboundTracks'];

    constructor(options: {
        DeferredReady?: boolean;
        SupportsSpokenTurn?: boolean;
        SupportsSpokenUpdate?: boolean;
        InboundTracks?: RealtimeSessionCapabilities['SupportedInboundTracks'];
    } = {}) {
        super();
        if (options.DeferredReady) {
            this.deferReadiness();
        }
        this.supportsSpokenTurn = options.SupportsSpokenTurn ?? true;
        this.supportsSpokenUpdate = options.SupportsSpokenUpdate ?? true;
        this.tracks = options.InboundTracks;
        if (!this.supportsSpokenTurn) {
            this.RequestSpokenTurn = undefined;
        }
        if (!this.supportsSpokenUpdate) {
            this.RequestSpokenUpdate = undefined;
        }
    }

    public override get Capabilities(): RealtimeSessionCapabilities | undefined {
        return this.tracks ? { CanReconfigureTurnMode: false, SupportedInboundTracks: this.tracks } : undefined;
    }

    public override WaitForReady(timeoutMs?: number, signal?: AbortSignal): Promise<void> {
        this.WaitCalls.push({ TimeoutMs: timeoutMs, Signal: signal });
        return super.WaitForReady(timeoutMs, signal);
    }

    public MarkSessionReady(): void {
        this.markReady();
    }

    public FailSessionReadiness(err: Error | string): void {
        this.failReadiness(err);
    }

    public override SendInput(frame: RealtimeInputFrame): void {
        this.HeardFrames.push(frame);
    }

    public override async RegisterTools(): Promise<void> {
        /* no-op for unit tests */
    }

    public override OnOutput(handler: (chunk: ArrayBuffer) => void): void {
        this.outputHandler = handler;
    }

    public override OnTranscript(handler: (t: RealtimeTranscript) => void): void {
        this.transcriptHandler = handler;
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

    public override OnClose(handler: () => void): void {
        this.closeHandler = handler;
    }

    public override OnUsage(): void {
        /* no-op */
    }

    public override RequestSpokenTurn?: (instructions: string) => boolean | void = (instructions: string): boolean => {
        this.SpokenTurns.push(instructions);
        return true;
    };

    public override RequestSpokenUpdate?: (instructions: string) => boolean | void = (instructions: string): boolean => {
        this.SpokenUpdates.push(instructions);
        return true;
    };

    public override async Close(): Promise<void> {
        this.CloseCount++;
        this.DisposeReconnectTimers();
    }

    protected override emitSessionError(error: RealtimeSessionError): void {
        this.errorHandler?.(error);
    }

    public EmitOutput(chunk: ArrayBuffer): void {
        this.outputHandler?.(chunk);
    }

    public EmitTranscript(role: 'user' | 'assistant', text: string, isFinal = true): void {
        this.transcriptHandler?.({ Role: role, Text: text, IsFinal: isFinal });
    }

    public EmitError(error: Partial<RealtimeSessionError>): void {
        this.errorHandler?.({ Message: 'session error', Fatal: false, ...error });
    }

    public EmitClose(): void {
        this.closeHandler?.();
    }
}

class LegacyNoWaitSession implements IRealtimeSession {
    public readonly HeardFrames: RealtimeInputFrame[] = [];
    public readonly SpokenTurns: string[] = [];
    public CloseCount = 0;
    private transcriptHandler?: (t: RealtimeTranscript) => void;
    private closeHandler?: () => void;

    public SendInput(frame: RealtimeInputFrame): void {
        this.HeardFrames.push(frame);
    }
    public async RegisterTools(): Promise<void> {
        /* no-op */
    }
    public OnOutput(): void {
        /* no-op */
    }
    public OnTranscript(handler: (t: RealtimeTranscript) => void): void {
        this.transcriptHandler = handler;
    }
    public OnToolCall(): void {
        /* no-op */
    }
    public async SendToolResult(): Promise<void> {
        /* no-op */
    }
    public OnInterruption(): void {
        /* no-op */
    }
    public OnError(): void {
        /* no-op */
    }
    public OnClose(handler: () => void): void {
        this.closeHandler = handler;
    }
    public OnUsage(): void {
        /* no-op */
    }
    public RequestSpokenTurn(instructions: string): boolean {
        this.SpokenTurns.push(instructions);
        return true;
    }
    public async Close(): Promise<void> {
        this.CloseCount++;
    }
    public EmitTranscript(role: 'user' | 'assistant', text: string, isFinal = true): void {
        this.transcriptHandler?.({ Role: role, Text: text, IsFinal: isFinal });
    }
    public EmitClose(): void {
        this.closeHandler?.();
    }
}

let rowSeq = 0;
function makeBridgeRow(overrides: Partial<MockBridgeRow> = {}): MockBridgeRow {
    const row: MockBridgeRow = {
        ID: `greeting-bridge-${++rowSeq}`,
        Status: 'Pending',
        CloseReason: null,
        NewRecord: vi.fn(() => true),
        Save: vi.fn(async () => true),
        Load: vi.fn(async () => true),
        ...overrides,
    };
    return row;
}

function makeProvider(row: MockBridgeRow): IMetadataProvider {
    const provider: Pick<IMetadataProvider, 'GetEntityObject'> = {
        GetEntityObject: vi.fn(async () => row as MJAIAgentSessionBridgeEntity),
    };
    return provider as IMetadataProvider;
}

function makeBridgeProviderEntity(
    features: MJAIBridgeProviderEntity_IBridgeProviderFeatures = { AudioIn: true, AudioOut: true, SpeakerDiarization: true },
): MJAIBridgeProviderEntity {
    const entity: Pick<MJAIBridgeProviderEntity, 'ID' | 'Name' | 'DriverClass' | 'SupportedFeaturesObject'> = {
        ID: 'provider-greeting-1',
        Name: 'Loopback Greeting Test',
        DriverClass: LOOPBACK_BRIDGE_DRIVER_CLASS,
        SupportedFeaturesObject: features,
    };
    return entity as MJAIBridgeProviderEntity;
}

const TEST_USER = new UserInfo(null, {
    ID: 'user-greeting-1',
    Name: 'Greeting Test User',
    Email: 'greeting.test@example.com',
    IsActive: true,
    Type: 'User',
});

const TEST_HOST: IHostInstanceIdentity = {
    GetHostInstanceID: () => 'host-greeting:1:boot',
    GetInstancePrefix: () => 'host-greeting:1:',
    IsPriorBoot: () => false,
};

const bytes = (...vals: number[]): ArrayBuffer => new Uint8Array(vals).buffer;
const frameValues = (frame: RealtimeInputFrame): number[] => Array.from(new Uint8Array(frame.Data));

function bridgeEngine(): AIBridgeEngine {
    const eng = AIBridgeEngine.Instance;
    eng.SetHostInstanceIdentity(TEST_HOST);
    return eng;
}

function baseParams(
    session: IRealtimeSession,
    row: MockBridgeRow,
    extra: Partial<StartBridgeSessionParams> = {},
): StartBridgeSessionParams {
    return {
        AgentSessionID: 'agent-session-greeting-1',
        Provider: makeBridgeProviderEntity(),
        RealtimeSession: session,
        Address: 'loopback://greeting-room',
        ContextUser: TEST_USER,
        MetadataProvider: makeProvider(row),
        ...extra,
    };
}

describe('AIBridgeEngine — SuppressInboundAudioDuringGreeting', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        runViewMock.mockReset();
        runViewMock.mockResolvedValue({ Success: true, Results: [] });
    });

    afterEach(async () => {
        for (const active of [...bridgeEngine().ActiveSessions]) {
            await bridgeEngine().StopBridgeSession(active.SessionBridgeID, 'Explicit');
        }
        vi.useRealTimers();
    });

    it('defaults to drop mode when SuppressInboundAudioDuringGreeting is true and releases on final assistant transcript', async () => {
        const session = new GreetingMockSession();
        const row = makeBridgeRow();
        const active = await bridgeEngine().StartBridgeSession(
            baseParams(session, row, { SuppressInboundAudioDuringGreeting: true }),
        );

        expect(active.GreetingSuppression?.Active).toBe(true);
        expect(active.GreetingSuppression?.Mode).toBe('drop');

        active.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(1, 2), SpeakerLabel: 'caller-1' });
        active.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(3, 4), SpeakerLabel: 'caller-1' });
        expect(session.HeardFrames).toHaveLength(0);
        // Suppressed inbound audio must not mark human presence / trigger premature presence state
        expect(active.HasSeenHuman).toBe(false);

        // Partial assistant transcript does NOT release suppression
        session.EmitTranscript('assistant', 'Hello', false);
        expect(active.GreetingSuppression?.Active).toBe(true);
        active.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(5, 6) });
        expect(session.HeardFrames).toHaveLength(0);

        // Final assistant transcript releases suppression; dropped frames stay discarded, new frames flow
        session.EmitTranscript('assistant', 'Hello, how can I help?', true);
        expect(active.GreetingSuppression?.Active).toBe(false);
        expect(active.GreetingSuppression?.ReleaseReason).toBe('greeting-completed');
        expect(session.HeardFrames).toHaveLength(0);

        active.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(7, 8) });
        expect(session.HeardFrames).toHaveLength(1);
        expect(frameValues(session.HeardFrames[0])).toEqual([7, 8]);
    });

    it('buffers inbound audio in FIFO order during Mode=buffer and flushes when greeting completes', async () => {
        const session = new GreetingMockSession();
        const row = makeBridgeRow();
        const active = await bridgeEngine().StartBridgeSession(
            baseParams(session, row, {
                SuppressInboundAudioDuringGreeting: {
                    Mode: 'buffer',
                    MaxDurationMs: 8000,
                    MaxBufferedFrames: 3,
                },
            }),
        );

        // Send 4 frames with MaxBufferedFrames=3 -> oldest frame [10] is evicted FIFO
        active.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(10) });
        active.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(20) });
        active.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(30) });
        active.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(40) });
        expect(session.HeardFrames).toHaveLength(0);

        session.EmitTranscript('assistant', 'Welcome!', true);
        expect(active.GreetingSuppression?.Active).toBe(false);
        expect(session.HeardFrames.map(frameValues)).toEqual([[20], [30], [40]]);

        active.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(50) });
        expect(session.HeardFrames.map(frameValues)).toEqual([[20], [30], [40], [50]]);
    });

    it('keeps video-in frames flowing when session supports video even while audio-in is suppressed', async () => {
        const session = new GreetingMockSession({
            InboundTracks: [
                { Modality: 'audio', Direction: 'inbound' },
                { Modality: 'video', Direction: 'inbound', Encoding: 'image/jpeg', Rate: 1 },
            ],
        });
        const active = await bridgeEngine().StartBridgeSession(
            baseParams(session, makeBridgeRow(), { SuppressInboundAudioDuringGreeting: { Mode: 'drop' } }),
        );

        active.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(1, 2) });
        active.Bridge.SendMedia('video-in', { Track: 'video-in', Bytes: bytes(0xff, 0xd8), MimeType: 'image/jpeg' });
        expect(session.HeardFrames).toHaveLength(1);
        expect(session.HeardFrames[0].Kind).toBe('video');
    });

    it('releases suppression unconditionally when hard-max failsafe timer expires (drop and buffer modes)', async () => {
        const dropSession = new GreetingMockSession();
        const dropActive = await bridgeEngine().StartBridgeSession(
            baseParams(dropSession, makeBridgeRow(), {
                SuppressInboundAudioDuringGreeting: { Mode: 'drop', MaxDurationMs: 3000 },
            }),
        );
        dropActive.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(1) });
        await vi.advanceTimersByTimeAsync(2999);
        expect(dropActive.GreetingSuppression?.Active).toBe(true);
        expect(dropSession.HeardFrames).toHaveLength(0);

        await vi.advanceTimersByTimeAsync(1);
        expect(dropActive.GreetingSuppression?.Active).toBe(false);
        expect(dropActive.GreetingSuppression?.ReleaseReason).toBe('failsafe');
        expect(dropSession.HeardFrames).toHaveLength(0);

        dropActive.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(2) });
        expect(dropSession.HeardFrames.map(frameValues)).toEqual([[2]]);

        const bufSession = new GreetingMockSession();
        const bufActive = await bridgeEngine().StartBridgeSession(
            baseParams(bufSession, makeBridgeRow(), {
                Address: 'loopback://greeting-buf-failsafe',
                SuppressInboundAudioDuringGreeting: { Mode: 'buffer', MaxDurationMs: 2500 },
            }),
        );
        bufActive.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(11) });
        bufActive.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(12) });
        expect(bufSession.HeardFrames).toHaveLength(0);

        await vi.advanceTimersByTimeAsync(2500);
        expect(bufActive.GreetingSuppression?.Active).toBe(false);
        expect(bufActive.GreetingSuppression?.ReleaseReason).toBe('failsafe');
        expect(bufSession.HeardFrames.map(frameValues)).toEqual([[11], [12]]);
    });

    it('supports CompleteGreetingSuppression for explicit early release and cancels failsafe timer', async () => {
        const session = new GreetingMockSession();
        const active = await bridgeEngine().StartBridgeSession(
            baseParams(session, makeBridgeRow(), {
                SuppressInboundAudioDuringGreeting: { Mode: 'buffer', MaxDurationMs: 5000 },
            }),
        );
        active.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(7) });

        expect(bridgeEngine().CompleteGreetingSuppression(active.SessionBridgeID)).toBe(true);
        expect(bridgeEngine().CompleteGreetingSuppression(active.SessionBridgeID)).toBe(false);
        expect(active.GreetingSuppression?.ReleaseReason).toBe('explicit');
        expect(session.HeardFrames.map(frameValues)).toEqual([[7]]);

        await vi.advanceTimersByTimeAsync(10_000);
        expect(active.GreetingSuppression?.ReleaseReason).toBe('explicit');
    });

    it('awaits optional IRealtimeSession.WaitForReady before triggering greeting and falls back to RequestSpokenUpdate', async () => {
        const deferredSession = new GreetingMockSession({ DeferredReady: true, SupportsSpokenTurn: false, SupportsSpokenUpdate: true });
        const active = await bridgeEngine().StartBridgeSession(
            baseParams(deferredSession, makeBridgeRow(), {
                SuppressInboundAudioDuringGreeting: {
                    Mode: 'drop',
                    MaxDurationMs: 6000,
                    ReadyTimeoutMs: 4000,
                    GreetingInstructions: 'Open with a short greeting.',
                },
            }),
        );

        expect(deferredSession.WaitCalls).toHaveLength(1);
        expect(deferredSession.WaitCalls[0].TimeoutMs).toBe(4000);
        expect(deferredSession.SpokenTurns).toHaveLength(0);
        expect(deferredSession.SpokenUpdates).toHaveLength(0);

        // Inbound audio during readiness wait is suppressed
        active.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(1) });
        expect(deferredSession.HeardFrames).toHaveLength(0);

        deferredSession.MarkSessionReady();
        await vi.waitFor(() => expect(deferredSession.SpokenUpdates).toEqual(['Open with a short greeting.']));

        // Legacy session without WaitForReady triggers synchronously on start
        const legacySession = new LegacyNoWaitSession();
        await bridgeEngine().StartBridgeSession(
            baseParams(legacySession, makeBridgeRow(), {
                Address: 'loopback://legacy-no-wait',
                SuppressInboundAudioDuringGreeting: {
                    Mode: 'drop',
                    GreetingInstructions: 'Hello legacy session.',
                },
            }),
        );
        expect(legacySession.SpokenTurns).toEqual(['Hello legacy session.']);
    });

    it('releases suppression cleanly when WaitForReady fails before greeting starts', async () => {
        const failingSession = new GreetingMockSession({ DeferredReady: true });
        const active = await bridgeEngine().StartBridgeSession(
            baseParams(failingSession, makeBridgeRow(), {
                SuppressInboundAudioDuringGreeting: {
                    Mode: 'drop',
                    MaxDurationMs: 5000,
                    GreetingInstructions: 'Greet caller.',
                },
            }),
        );

        failingSession.FailSessionReadiness(new Error('handshake rejected'));
        await vi.waitFor(() => expect(active.GreetingSuppression?.Active).toBe(false));
        expect(active.GreetingSuppression?.ReleaseReason).toBe('ready-failed');
        expect(failingSession.SpokenTurns).toHaveLength(0);
    });

    it('re-triggers greeting on mid-window model recovery via WaitForReady and honors MAX_MODEL_RECOVERY_ATTEMPTS ceiling', async () => {
        expect(MAX_MODEL_RECOVERY_ATTEMPTS).toBe(1);

        const first = new GreetingMockSession();
        const recovered = new GreetingMockSession({ DeferredReady: true });
        const third = new GreetingMockSession();
        const triggerLog: GreetingTriggerContext[] = [];

        const recover = vi.fn(async () => (recover.mock.calls.length === 1 ? recovered : third) as IRealtimeSession);
        const row = makeBridgeRow();
        const active = await bridgeEngine().StartBridgeSession(
            baseParams(first, row, {
                RecoverRealtimeSession: recover,
                SuppressInboundAudioDuringGreeting: {
                    Mode: 'buffer',
                    MaxDurationMs: 10_000,
                    OnTriggerGreeting: (session, ctx) => {
                        triggerLog.push(ctx);
                        session.RequestSpokenTurn?.(`greet-${ctx.IsRecovery ? 'recovery' : 'initial'}-${ctx.Attempt}`);
                    },
                },
            }),
        );

        expect(triggerLog).toEqual([{ IsRecovery: false, Attempt: 0 }]);
        expect(first.SpokenTurns).toEqual(['greet-initial-0']);

        // Buffer frame before drop
        active.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(101) });
        expect(first.HeardFrames).toHaveLength(0);

        // Mid-window model loss before greeting completes
        first.EmitError({ Fatal: true, Message: 'socket dropped mid-greeting' });
        await vi.waitFor(() => expect(active.RealtimeSession).toBe(recovered));
        expect(recover).toHaveBeenCalledTimes(1);
        expect(active.GreetingSuppression?.Active).toBe(true);

        // Frame arriving during recovered session's readiness wait is still buffered
        active.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(102) });
        expect(recovered.SpokenTurns).toHaveLength(0);
        expect(recovered.HeardFrames).toHaveLength(0);

        // Once recovered session becomes ready, greeting re-triggers with Attempt=1
        recovered.MarkSessionReady();
        await vi.waitFor(() => expect(recovered.SpokenTurns).toEqual(['greet-recovery-1']));
        expect(triggerLog).toEqual([
            { IsRecovery: false, Attempt: 0 },
            { IsRecovery: true, Attempt: 1 },
        ]);

        // Recovered session completes the greeting -> buffered frames flush to recovered session
        recovered.EmitTranscript('assistant', 'Hello again, sorry about the brief interruption.', true);
        expect(active.GreetingSuppression?.Active).toBe(false);
        expect(recovered.HeardFrames.map(frameValues)).toEqual([[101], [102]]);

        // Now test MAX_MODEL_RECOVERY_ATTEMPTS ceiling when a SECOND drop occurs mid-window
        const firstCapped = new GreetingMockSession();
        const secondCapped = new GreetingMockSession({ DeferredReady: true });
        const cappedRow = makeBridgeRow();
        const cappedRecover = vi.fn(async () => secondCapped as IRealtimeSession);
        const cappedActive = await bridgeEngine().StartBridgeSession(
            baseParams(firstCapped, cappedRow, {
                Address: 'loopback://greeting-capped',
                RecoverRealtimeSession: cappedRecover,
                SuppressInboundAudioDuringGreeting: {
                    Mode: 'drop',
                    MaxDurationMs: 10_000,
                    GreetingInstructions: 'Hello capped.',
                },
            }),
        );

        firstCapped.EmitClose();
        await vi.waitFor(() => expect(cappedActive.RealtimeSession).toBe(secondCapped));
        secondCapped.MarkSessionReady();
        await vi.waitFor(() => expect(secondCapped.SpokenTurns).toEqual(['Hello capped.']));

        // Second mid-window drop hits MAX_MODEL_RECOVERY_ATTEMPTS -> ends call cleanly, no infinite loop
        secondCapped.EmitClose();
        await vi.waitFor(() => expect(cappedRow.Status).toBe('Disconnected'));
        expect(cappedRow.CloseReason).toBe('Error');
        expect(cappedRecover).toHaveBeenCalledTimes(MAX_MODEL_RECOVERY_ATTEMPTS);
        expect(cappedActive.GreetingSuppression?.Active).toBe(false);
        expect(cappedActive.GreetingSuppression?.FailsafeTimer).toBeUndefined();
    });

    it('does NOT re-trigger greeting on model recovery that occurs after greeting suppression already completed', async () => {
        const first = new GreetingMockSession();
        const second = new GreetingMockSession();
        const active = await bridgeEngine().StartBridgeSession(
            baseParams(first, makeBridgeRow(), {
                RecoverRealtimeSession: async () => second,
                SuppressInboundAudioDuringGreeting: {
                    Mode: 'drop',
                    MaxDurationMs: 5000,
                    GreetingInstructions: 'Initial greeting.',
                },
            }),
        );

        expect(first.SpokenTurns).toEqual(['Initial greeting.']);
        first.EmitTranscript('assistant', 'Initial greeting.', true);
        expect(active.GreetingSuppression?.Active).toBe(false);

        // Mid-call recovery well after greeting finished must NOT re-trigger greeting
        first.EmitClose();
        await vi.waitFor(() => expect(active.RealtimeSession).toBe(second));
        expect(second.SpokenTurns).toHaveLength(0);
    });

    it('flushes buffered frames cleanly to recovered session if failsafe expires during mid-window recovery', async () => {
        const first = new GreetingMockSession();
        const second = new GreetingMockSession();
        let resolveRecovery: ((s: IRealtimeSession) => void) | undefined;
        const recover = vi.fn(
            () =>
                new Promise<IRealtimeSession>((resolve) => {
                    resolveRecovery = resolve;
                }),
        );

        const active = await bridgeEngine().StartBridgeSession(
            baseParams(first, makeBridgeRow(), {
                RecoverRealtimeSession: recover,
                SuppressInboundAudioDuringGreeting: {
                    Mode: 'buffer',
                    MaxDurationMs: 2000,
                    GreetingInstructions: 'Hello.',
                },
            }),
        );

        active.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(31) });
        first.EmitClose();
        await vi.waitFor(() => expect(active.ModelRecovering).toBe(true));

        // Failsafe expires while recovery is in flight
        await vi.advanceTimersByTimeAsync(2000);
        expect(active.GreetingSuppression?.Active).toBe(false);
        expect(first.HeardFrames).toHaveLength(0);

        // Recovery finishes -> buffered frame flushes to the new session
        resolveRecovery?.(second);
        await vi.waitFor(() => expect(active.RealtimeSession).toBe(second));
        expect(second.HeardFrames.map(frameValues)).toEqual([[31]]);
        // Since failsafe already ended the window, greeting is not re-triggered
        expect(second.SpokenTurns).toHaveLength(0);
    });

    it('clears failsafe timers, aborts pending WaitForReady, and discards buffer on StopBridgeSession teardown', async () => {
        const session = new GreetingMockSession({ DeferredReady: true });
        const active = await bridgeEngine().StartBridgeSession(
            baseParams(session, makeBridgeRow(), {
                SuppressInboundAudioDuringGreeting: {
                    Mode: 'buffer',
                    MaxDurationMs: 5000,
                    GreetingInstructions: 'Hello.',
                },
            }),
        );

        active.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(99) });
        expect(active.GreetingSuppression?.FailsafeTimer).toBeDefined();
        const readySignal = session.WaitCalls[0]?.Signal;
        expect(readySignal?.aborted).toBe(false);

        await bridgeEngine().StopBridgeSession(active.SessionBridgeID, 'HostEnded');

        expect(active.GreetingSuppression?.Active).toBe(false);
        expect(active.GreetingSuppression?.FailsafeTimer).toBeUndefined();
        expect(active.GreetingSuppression?.BufferedFrames).toHaveLength(0);
        expect(readySignal?.aborted).toBe(true);
        expect(session.HeardFrames).toHaveLength(0);
        expect(session.SpokenTurns).toHaveLength(0);
    });

    it('validates SuppressInboundAudioDuringGreeting numeric bounds eagerly', async () => {
        const session = new GreetingMockSession();
        await expect(
            bridgeEngine().StartBridgeSession(
                baseParams(session, makeBridgeRow(), {
                    SuppressInboundAudioDuringGreeting: { MaxDurationMs: -1 },
                }),
            ),
        ).rejects.toThrow(RangeError);

        await expect(
            bridgeEngine().StartBridgeSession(
                baseParams(session, makeBridgeRow(), {
                    SuppressInboundAudioDuringGreeting: { ReadyTimeoutMs: 0 },
                }),
            ),
        ).rejects.toThrow(RangeError);

        await expect(
            bridgeEngine().StartBridgeSession(
                baseParams(session, makeBridgeRow(), {
                    SuppressInboundAudioDuringGreeting: { Mode: 'buffer', MaxBufferedFrames: 0 },
                }),
            ),
        ).rejects.toThrow(RangeError);

        await expect(
            bridgeEngine().StartBridgeSession(
                baseParams(session, makeBridgeRow(), {
                    SuppressInboundAudioDuringGreeting: { Mode: 'buffer', MaxBufferedFrames: 0.5 },
                }),
            ),
        ).rejects.toThrow(RangeError);
    });

    it('catches and logs synchronous SendInput errors thrown while flushing buffered audio on failsafe timer', async () => {
        const session = new GreetingMockSession({ DeferredReady: true });
        session.SendInput = vi.fn(() => {
            throw new Error('socket closed during buffer flush');
        });
        const active = await bridgeEngine().StartBridgeSession(
            baseParams(session, makeBridgeRow(), {
                SuppressInboundAudioDuringGreeting: {
                    Mode: 'buffer',
                    MaxDurationMs: 1000,
                    GreetingInstructions: 'Hello.',
                },
            }),
        );

        active.Bridge.SendMedia('audio-in', { Track: 'audio-in', Bytes: bytes(42) });
        await expect(vi.advanceTimersByTimeAsync(1000)).resolves.toBeDefined();
        expect(session.SendInput).toHaveBeenCalledTimes(1);
    });
});

class LegacyNoReadinessBridge extends BaseRealtimeBridge {
    private participantsHandler?: (participants: BridgeParticipantInfo[]) => void;
    public Disconnected = false;

    public override async Connect(ctx: RealtimeBridgeContext): Promise<BridgeConnectResult> {
        this.applyContext(ctx);
        // Deliberately NEVER calls beginConnectAttempt / markReady / endConnectAttempt (old-style custom driver)
        return { BotParticipantID: 'legacy-bot-1', ExternalConnectionID: 'legacy-conn-1' };
    }
    public override async Disconnect(): Promise<void> {
        this.Disconnected = true;
    }
    public override SendMedia(_track: string, _frame: BridgeMediaFrame): void {}
    public override SendText(_text: string): void {}
    public override OnMedia(_handler: (track: string, frame: BridgeMediaFrame) => void): void {}
    public override OnText(_handler: (event: BridgeTextEvent) => void): void {}
    public override OnParticipantChange(handler: (participants: BridgeParticipantInfo[]) => void): void {
        this.participantsHandler = handler;
    }
    public EmitParticipants(participants: BridgeParticipantInfo[]): void {
        this.participantsHandler?.(participants);
    }
}

class ModernCleanEndBridge extends BaseRealtimeBridge {
    private participantsHandler?: (participants: BridgeParticipantInfo[]) => void;
    public Disconnected = false;

    public override async Connect(ctx: RealtimeBridgeContext): Promise<BridgeConnectResult> {
        const gen = this.beginConnectAttempt();
        this.applyContext(ctx);
        this.completeConnectAttempt(gen);
        return { BotParticipantID: 'modern-bot-1', ExternalConnectionID: 'modern-conn-1' };
    }
    public override async Disconnect(): Promise<void> {
        this.Disconnected = true;
        this.endConnectAttempt();
    }
    public SimulateRoomEndedCleanly(): void {
        // Clean end with no error -> ready transitions to failed via endConnectAttempt()
        this.endConnectAttempt();
    }
    public override SendMedia(_track: string, _frame: BridgeMediaFrame): void {}
    public override SendText(_text: string): void {}
    public override OnMedia(_handler: (track: string, frame: BridgeMediaFrame) => void): void {}
    public override OnText(_handler: (event: BridgeTextEvent) => void): void {}
    public override OnParticipantChange(handler: (participants: BridgeParticipantInfo[]) => void): void {
        this.participantsHandler = handler;
    }
    public EmitParticipants(participants: BridgeParticipantInfo[]): void {
        this.participantsHandler?.(participants);
    }
}

describe('AIBridgeEngine room occupancy backward compatibility (legacy vs modern drivers)', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        runViewMock.mockResolvedValue({ Success: true, Results: [] });
        (AIBridgeEngine.Instance as unknown as { emptyGraceMs: number }).emptyGraceMs = 15_000;
    });

    afterEach(async () => {
        for (const active of [...bridgeEngine().ActiveSessions]) {
            await bridgeEngine().StopBridgeSession(active.SessionBridgeID, 'HostEnded');
        }
        vi.useRealTimers();
    });

    it('keeps legacy custom BaseRealtimeBridge drivers alive on empty roster before join and applies the 15s grace timer after last human leaves', async () => {
        const legacyBridge = new LegacyNoReadinessBridge();
        const factorySpy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValueOnce(legacyBridge as never);
        try {
            const session = new GreetingMockSession();
            const row = makeBridgeRow();
            const active = await bridgeEngine().StartBridgeSession({
                ...baseParams(session, row),
                Provider: makeBridgeProviderEntity({ AudioIn: true, AudioOut: true, SpeakerDiarization: true }),
            });
            const isActive = () => bridgeEngine().ActiveSessions.some((s) => s.SessionBridgeID === active.SessionBridgeID);

            // Empty roster BEFORE any human joins must NOT stop a legacy driver
            legacyBridge.EmitParticipants([]);
            await vi.advanceTimersByTimeAsync(1_000);
            expect(isActive()).toBe(true);
            expect(legacyBridge.Disconnected).toBe(false);

            // Human joins, then leaves -> must wait the 15s grace period rather than stopping immediately
            legacyBridge.EmitParticipants([{ ExternalId: 'human-1', DisplayName: 'Caller', IsAgent: false }]);
            legacyBridge.EmitParticipants([]);
            await vi.advanceTimersByTimeAsync(5_000);
            expect(isActive()).toBe(true);
            expect(legacyBridge.Disconnected).toBe(false);

            // After the 15s grace window elapses, auto-leave stops cleanly
            await vi.advanceTimersByTimeAsync(10_500);
            expect(isActive()).toBe(false);
            expect(legacyBridge.Disconnected).toBe(true);
        } finally {
            factorySpy.mockRestore();
        }
    });

    it('stops immediately on empty roster when a modern driver ended cleanly (ready -> failed via endConnectAttempt)', async () => {
        const modernBridge = new ModernCleanEndBridge();
        const factorySpy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValueOnce(modernBridge as never);
        try {
            const session = new GreetingMockSession();
            const row = makeBridgeRow();
            const active = await bridgeEngine().StartBridgeSession({
                ...baseParams(session, row),
                Provider: makeBridgeProviderEntity({ AudioIn: true, AudioOut: true, SpeakerDiarization: true }),
            });
            const isActive = () => bridgeEngine().ActiveSessions.some((s) => s.SessionBridgeID === active.SessionBridgeID);

            modernBridge.SimulateRoomEndedCleanly();
            modernBridge.EmitParticipants([]);
            await vi.advanceTimersByTimeAsync(50);

            expect(isActive()).toBe(false);
            expect(modernBridge.Disconnected).toBe(true);
        } finally {
            factorySpy.mockRestore();
        }
    });
});
