import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import type { ClientRealtimeSessionConfig } from '@memberjunction/ai';
import {
    BaseRealtimeClient,
    type RealtimeClientError,
    type RealtimeClientState,
    type RealtimeClientToolCall,
    type RealtimeClientTranscript,
    type RealtimeClientUsage,
} from '@memberjunction/ai-realtime-client';
import type { IMetadataProvider } from '@memberjunction/core';
import {
    ListenOnlyTurnCoordinator,
    RealtimeSessionRuntime,
    type INotetakerAudioTap,
    type IRealtimeMediaHost,
    type NotetakerActiveSpeaker,
    type NotetakerAudioFrameEvent,
    type NotetakerSpeakerActivityEvent,
    type StartRealtimeClientSessionResult,
} from '../index';

class FakeTapTrack {
    public enabled = true;
    public Stopped = false;
    public stop(): void {
        this.Stopped = true;
    }
}

class FakeTapStream {
    public readonly Track = new FakeTapTrack();
    public getAudioTracks(): FakeTapTrack[] {
        return [this.Track];
    }
    public getTracks(): FakeTapTrack[] {
        return [this.Track];
    }
}

class FakeNotetakerAudioTap implements INotetakerAudioTap {
    public readonly SourceId = 'notetaker-test-tap';
    public readonly FakeStream: FakeTapStream | null;
    public PcmUnsubscribeCount = 0;
    public SpeakerUnsubscribeCount = 0;
    private readonly pcmListeners = new Set<(frame: NotetakerAudioFrameEvent) => void>();
    private readonly speakerListeners = new Set<(event: NotetakerSpeakerActivityEvent) => void>();
    private activeSpeaker: NotetakerActiveSpeaker | null = null;

    constructor(withStream: boolean) {
        this.FakeStream = withStream ? new FakeTapStream() : null;
    }

    public GetCombinedMediaStream(): MediaStream | null {
        return this.FakeStream as unknown as MediaStream | null;
    }

    public SubscribePcmFrames(listener: (frame: NotetakerAudioFrameEvent) => void): () => void {
        this.pcmListeners.add(listener);
        return () => {
            if (this.pcmListeners.delete(listener)) {
                this.PcmUnsubscribeCount++;
            }
        };
    }

    public SubscribeSpeakerActivity(listener: (event: NotetakerSpeakerActivityEvent) => void): () => void {
        this.speakerListeners.add(listener);
        return () => {
            if (this.speakerListeners.delete(listener)) {
                this.SpeakerUnsubscribeCount++;
            }
        };
    }

    public GetActiveSpeaker(): NotetakerActiveSpeaker | null {
        return this.activeSpeaker;
    }

    public EmitPcm(pcm16: Int16Array, sampleRate = 16000): void {
        const frame: NotetakerAudioFrameEvent = {
            Pcm16: pcm16,
            SampleRate: sampleRate,
            SpeakerRole: this.activeSpeaker?.Role ?? 'unknown',
            TimestampMs: Date.now(),
        };
        for (const listener of this.pcmListeners) {
            listener(frame);
        }
    }

    public EmitSpeaker(event: NotetakerSpeakerActivityEvent): void {
        if (event.Active) {
            this.activeSpeaker = { Role: event.SpeakerRole, ...(event.SpeakerLabel ? { Label: event.SpeakerLabel } : {}) };
        }
        for (const listener of this.speakerListeners) {
            listener(event);
        }
    }
}

let lastPhase1Driver: Phase1TapTestClient | null = null;

@RegisterClass(BaseRealtimeClient, 'phase1-tap-test-driver')
class Phase1TapTestClient extends BaseRealtimeClient {
    public ConnectedConfig: ClientRealtimeSessionConfig | null = null;
    public ConnectedStream: MediaStream | null = null;
    public readonly SentContextNotes: Array<{ Text: string; StateKey?: string }> = [];
    public readonly ReceivedPcmFrames: Array<{ Samples: number; SampleRate: number }> = [];
    public readonly SpokenTurnRequests: string[] = [];
    public ExternalFeedEnabled = false;
    private stateHandler: ((s: RealtimeClientState) => void) | null = null;

    constructor() {
        super();
        lastPhase1Driver = this;
    }

    public override SetExternalAudioFeedActive(active: boolean): void {
        super.SetExternalAudioFeedActive(active);
        this.ExternalFeedEnabled = active;
    }

    public override SendExternalAudioPcm(pcm16: Int16Array, sampleRate: number): void {
        this.ReceivedPcmFrames.push({ Samples: pcm16.length, SampleRate: sampleRate });
    }

    public async Connect(config: ClientRealtimeSessionConfig, micStream: MediaStream): Promise<void> {
        this.ConnectedConfig = config;
        this.ConnectedStream = micStream;
        this.stateHandler?.('listening');
    }

    public SendText(_text: string): void {}
    public CancelActiveResponse(): void {}
    public SendContextNote(text: string, options?: { StateKey?: string }): void {
        this.SentContextNotes.push({ Text: text, StateKey: options?.StateKey });
    }
    public RequestSpokenUpdate(instructions: string): void {
        this.SpokenTurnRequests.push(instructions);
    }
    public override RequestSpokenTurn(instructions: string): void {
        this.SpokenTurnRequests.push(instructions);
    }
    public SetMuted(_muted: boolean): void {}
    public async Disconnect(): Promise<void> {
        this.stateHandler?.('closed');
    }
    public get IsBusy(): boolean {
        return false;
    }
    public get IsAudioPlaying(): boolean {
        return false;
    }
    public OnTranscript(_handler: (t: RealtimeClientTranscript) => void): void {}
    public OnToolCall(_handler: (c: RealtimeClientToolCall) => void): void {}
    public OnStateChange(handler: (s: RealtimeClientState) => void): void {
        this.stateHandler = handler;
    }
    public OnError(_handler: (e: RealtimeClientError) => void): void {}
    public OnInterruption(_handler: () => void): void {}
    public OnUserSpeechStart(_handler: (itemId?: string) => void): void {}
    public OnUsage(_handler: (u: RealtimeClientUsage) => void): void {}
}

class FakeGraphQLProvider {
    public readonly Entities: unknown[] = [];
    public readonly sessionId = 'test-browser-session';
    public async ExecuteGQL(_query: string): Promise<unknown> {
        return {};
    }
    public PushStatusUpdates(): { subscribe(): { unsubscribe(): void } } {
        return { subscribe: () => ({ unsubscribe: () => undefined }) };
    }
}

function makeMintResult(overrides: Partial<StartRealtimeClientSessionResult> = {}): StartRealtimeClientSessionResult {
    return {
        AgentSessionId: '00000000-0000-0000-0000-000000000099',
        ConversationId: '00000000-0000-0000-0000-000000000098',
        Provider: 'phase1-tap-test-driver',
        Model: 'gpt-realtime',
        EphemeralToken: 'ek_test',
        ExpiresAt: new Date(Date.now() + 60_000).toISOString(),
        SessionConfigJson: JSON.stringify({ instructions: 'Listen quietly.' }),
        ModelName: 'GPT Realtime',
        NarrationInstructionsTemplate: null,
        PriorChannelStatesJson: null,
        OutputMode: 'listen-only',
        ToolPolicy: 'read-only',
        ...overrides,
    };
}

describe('ListenOnlyTurnCoordinator', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('fires on quiet debounce and speaker switch in transcript-cadence mode once MinNewTranscriptChars is met', () => {
        const triggers: string[] = [];
        const coordinator = new ListenOnlyTurnCoordinator({
            Cadence: 'transcript-cadence',
            MinNewTranscriptChars: 40,
            DebounceQuietMs: 500,
            TriggerIntervalMs: 5000,
            OnTrigger: (reason) => {
                triggers.push(reason);
            },
        });

        // Below threshold -> does not trigger
        coordinator.OnTranscriptFinal('Short hi', 'user');
        vi.advanceTimersByTime(6000);
        expect(triggers).toEqual([]);

        // Crosses threshold -> fires quiet-debounce after 500ms
        coordinator.OnTranscriptFinal('Can you check the enterprise SLA renewal terms for Acme Corp?', 'remote');
        vi.advanceTimersByTime(499);
        expect(triggers).toEqual([]);
        vi.advanceTimersByTime(1);
        expect(triggers).toEqual(['speaker-switch']);
        expect(coordinator.PendingChars).toBe(0);

        coordinator.Dispose();
    });

    it('respects manual and vad-silent cadences, in-flight guard, and pause/resume', () => {
        let busy = false;
        const manualTriggers: string[] = [];
        const manual = new ListenOnlyTurnCoordinator({
            Cadence: 'manual',
            MinNewTranscriptChars: 10,
            OnTrigger: (reason) => {
                manualTriggers.push(reason);
            },
            IsTurnInFlight: () => busy,
        });

        manual.OnTranscriptFinal('Long utterance that must never auto-trigger in manual mode.', 'remote');
        vi.advanceTimersByTime(20_000);
        expect(manualTriggers).toEqual([]);

        busy = true;
        expect(manual.TriggerNow()).toBe(false);
        busy = false;
        expect(manual.TriggerNow()).toBe(true);
        expect(manualTriggers).toEqual(['manual']);

        manual.Pause();
        expect(manual.TriggerNow()).toBe(false);
        manual.Resume();
        expect(manual.TriggerNow()).toBe(true);
        manual.Dispose();

        const vadTriggers: string[] = [];
        const vad = new ListenOnlyTurnCoordinator({
            Cadence: 'vad-silent',
            MinNewTranscriptChars: 5,
            OnTrigger: (reason) => {
                vadTriggers.push(reason);
            },
        });
        vad.OnTranscriptFinal('Provider VAD handles this turn directly.', 'user');
        vi.advanceTimersByTime(20_000);
        expect(vadTriggers).toEqual([]);
        vad.Dispose();
    });
});

describe('RealtimeSessionRuntime ExternalAudioTap and listen-only integration', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        lastPhase1Driver = null;
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('skips AcquireMicrophone when ExternalAudioTap provides a combined MediaStream, emits debounced speaker-turn notes, and preserves external tracks on teardown', async () => {
        const acquireMic = vi.fn(async () => {
            throw new Error('AcquireMicrophone must NOT be called when ExternalAudioTap is supplied');
        });
        const releaseMic = vi.fn(async () => undefined);
        const mediaHost: IRealtimeMediaHost = {
            AcquireMicrophone: acquireMic,
            ReleaseMicrophone: releaseMic,
            CreateRecorder: () => null,
        };
        const runtime = new RealtimeSessionRuntime(mediaHost);
        runtime.Provider = new FakeGraphQLProvider() as unknown as IMetadataProvider;

        const tap = new FakeNotetakerAudioTap(true);
        await runtime.StartRealtimeSessionFromResult(makeMintResult(), {
            externalAudioTap: tap,
            outputMode: 'listen-only',
            listenOnly: { TurnCadence: 'manual' },
            hostNarrowing: { OutputMode: 'listen-only', ToolPolicy: 'read-only' },
        });

        expect(acquireMic).not.toHaveBeenCalled();
        expect(runtime.ActiveOutputMode).toBe('listen-only');
        expect(runtime.ActiveToolPolicy).toBe('read-only');
        expect(lastPhase1Driver?.ConnectedConfig?.OutputMode).toBe('listen-only');
        expect(lastPhase1Driver?.ConnectedStream).toBe(tap.GetCombinedMediaStream());

        // Speaker activity emits a debounced [speaker-turn] context note
        tap.EmitSpeaker({ SpeakerRole: 'remote', SpeakerLabel: 'Alex (Acme)', Active: true, TimestampMs: 1000 });
        expect(runtime.ActiveSpeaker).toEqual({ Role: 'remote', Label: 'Alex (Acme)' });
        vi.advanceTimersByTime(500);
        expect(lastPhase1Driver?.SentContextNotes).toContainEqual({
            Text: '[speaker-turn] Active speaker: Alex (Acme) (role=remote).',
            StateKey: 'active_speaker',
        });

        // Manual listen-only trigger works through runtime
        expect(runtime.TriggerListenOnlyTurnNow()).toBe(true);
        expect(lastPhase1Driver?.SpokenTurnRequests).toHaveLength(1);

        // Teardown unsubscribes tap listeners without stopping external tap tracks or releasing local mic
        await runtime.EndRealtimeSession('explicit');
        expect(tap.SpeakerUnsubscribeCount).toBe(1);
        expect(tap.FakeStream?.Track.Stopped).toBe(false);
        expect(releaseMic).not.toHaveBeenCalled();
    });

    it('streams PCM frames via SendExternalAudioPcm when ExternalAudioTap returns null MediaStream', async () => {
        const acquireMic = vi.fn(async () => {
            throw new Error('AcquireMicrophone must NOT be called');
        });
        const mediaHost: IRealtimeMediaHost = {
            AcquireMicrophone: acquireMic,
            CreateRecorder: () => null,
        };
        const runtime = new RealtimeSessionRuntime(mediaHost);
        runtime.Provider = new FakeGraphQLProvider() as unknown as IMetadataProvider;

        const tap = new FakeNotetakerAudioTap(false);
        await runtime.StartRealtimeSessionFromResult(makeMintResult(), {
            externalAudioTap: tap,
            outputMode: 'listen-only',
        });

        expect(acquireMic).not.toHaveBeenCalled();
        expect(lastPhase1Driver?.ExternalFeedEnabled).toBe(true);

        tap.EmitPcm(new Int16Array([1, 2, 3, 4]), 16000);
        expect(lastPhase1Driver?.ReceivedPcmFrames).toEqual([{ Samples: 4, SampleRate: 16000 }]);

        await runtime.EndRealtimeSession('explicit');
        expect(tap.PcmUnsubscribeCount).toBe(1);
        expect(tap.SpeakerUnsubscribeCount).toBe(1);
    });
});
