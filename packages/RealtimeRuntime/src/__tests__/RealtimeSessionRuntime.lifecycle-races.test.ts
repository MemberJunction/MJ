import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BehaviorSubject, type Observable } from 'rxjs';
import { RegisterClass } from '@memberjunction/global';
import {
    BaseRealtimeClient,
    type ILocalMediaController,
    type LocalMediaKind,
    type LocalMediaResult,
    type LocalMediaState,
    type MediaDevice,
} from '@memberjunction/ai-realtime-client';
import type { IMetadataProvider } from '@memberjunction/core';
import {
    RealtimeSessionRuntime,
    type INotetakerAudioTap,
    type IRealtimeMediaHost,
    type IRealtimeSessionLauncher,
    type NotetakerActiveSpeaker,
    type NotetakerAudioFrameEvent,
    type NotetakerSpeakerActivityEvent,
    type StartRealtimeClientSessionResult,
} from '../index';

class FakeTrack {
    public enabled = true;
    public Stopped = false;
    public stop(): void {
        this.Stopped = true;
    }
}

class FakeStream {
    public Track: FakeTrack | null = new FakeTrack();
    public getAudioTracks(): FakeTrack[] {
        return this.Track ? [this.Track] : [];
    }
    public getTracks(): FakeTrack[] {
        return this.getAudioTracks();
    }
}

class Deferred<T = void> {
    public Resolve!: (value: T) => void;
    public Reject!: (error: unknown) => void;
    public readonly Promise: Promise<T>;
    constructor() {
        this.Promise = new Promise<T>((resolve, reject) => {
            this.Resolve = resolve;
            this.Reject = reject;
        });
    }
}

class ControlledLocalMedia implements ILocalMediaController {
    public readonly FakeStream = new FakeStream();
    public readonly Stream = this.FakeStream as unknown as MediaStream;
    public Disposed = 0;
    private readonly state = new BehaviorSubject<LocalMediaState>({
        Camera: { Status: 'off' },
        Microphone: { Status: 'off' },
        Devices: [],
    });
    private gate: Deferred<void> | null = null;

    public HoldStart(): Deferred<void> {
        this.gate = new Deferred<void>();
        return this.gate;
    }

    public get State(): LocalMediaState {
        return this.state.value;
    }

    public get State$(): Observable<LocalMediaState> {
        return this.state.asObservable();
    }

    public GetStream(_kind: LocalMediaKind): MediaStream | null {
        return this.Stream;
    }

    public async RefreshDevices(): Promise<MediaDevice[]> {
        return [];
    }

    public async Start(_kind: LocalMediaKind, deviceId?: string): Promise<LocalMediaResult> {
        if (this.gate) {
            await this.gate.Promise;
        }
        this.state.next({
            ...this.state.value,
            Microphone: { Status: 'on', DeviceID: deviceId ?? 'mic-default' },
        });
        return { Status: 'started', Stream: this.Stream };
    }

    public async SwitchDevice(_kind: LocalMediaKind, _deviceId: string): Promise<LocalMediaResult> {
        return { Status: 'started', Stream: this.Stream };
    }

    public Stop(_kind: LocalMediaKind): void {}

    public Dispose(): void {
        this.Disposed++;
    }

    public SwapTrack(deviceId: string): FakeTrack {
        const track = new FakeTrack();
        this.FakeStream.Track = track;
        this.state.next({
            ...this.state.value,
            Microphone: { Status: 'on', DeviceID: deviceId },
        });
        return track;
    }
}

@RegisterClass(BaseRealtimeClient, 'lifecycle-race-provider')
class LifecycleRaceClient extends BaseRealtimeClient {
    public static Instances: LifecycleRaceClient[] = [];
    public static NextConnectGate: Deferred<void> | null = null;
    public ConnectedWith: MediaStream | null = null;
    public Disconnected = 0;
    public Replaced: MediaStream[] = [];
    public MutedCalls: boolean[] = [];
    public ContextNotes: string[] = [];
    public SpokenUpdates: string[] = [];

    constructor() {
        super();
        LifecycleRaceClient.Instances.push(this);
    }

    public async Connect(_config: unknown, micStream: MediaStream): Promise<void> {
        const gate = LifecycleRaceClient.NextConnectGate;
        LifecycleRaceClient.NextConnectGate = null;
        if (gate) {
            await gate.Promise;
        }
        this.ConnectedWith = micStream;
        this.emitStateChange('listening');
    }

    public async ReplaceMicrophone(stream: MediaStream): Promise<void> {
        this.Replaced.push(stream);
    }

    public SendText(): void {}
    public CancelActiveResponse(): void {}
    public SendContextNote(text: string): void {
        this.ContextNotes.push(text);
    }
    public RequestSpokenUpdate(instructions: string): void {
        this.SpokenUpdates.push(instructions);
    }
    public SendToolResult(): void {}
    public SetMuted(muted: boolean): void {
        this.MutedCalls.push(muted);
    }
    public async Disconnect(): Promise<void> {
        this.Disconnected++;
    }
    public get IsBusy(): boolean {
        return false;
    }
    public get IsAudioPlaying(): boolean {
        return false;
    }

    public EmitState(state: Parameters<BaseRealtimeClient['emitStateChange']>[0]): void {
        this.emitStateChange(state);
    }
    public EmitResponseActivity(active: boolean): void {
        this.emitResponseActivity(active);
    }
    public EmitTranscript(text: string): void {
        this.emitTranscript({ Role: 'assistant', Text: text, IsFinal: true });
    }
    public EmitUsage(inputTokens: number, outputTokens: number): void {
        this.emitUsage({ InputTokens: inputTokens, OutputTokens: outputTokens });
    }
    public EmitUserSpeechStart(): void {
        this.emitUserSpeechStart();
    }
}

class FakeExternalAudioTap implements INotetakerAudioTap {
    public readonly SourceId = 'race-tap';
    public readonly FakeStream = new FakeStream();
    public SpeakerUnsubscribed = 0;
    private readonly speakerListeners = new Set<(event: NotetakerSpeakerActivityEvent) => void>();
    private activeSpeaker: NotetakerActiveSpeaker | null = null;

    public GetCombinedMediaStream(): MediaStream | null {
        return this.FakeStream as unknown as MediaStream;
    }
    public SubscribePcmFrames(_listener: (frame: NotetakerAudioFrameEvent) => void): () => void {
        return () => undefined;
    }
    public SubscribeSpeakerActivity(listener: (event: NotetakerSpeakerActivityEvent) => void): () => void {
        this.speakerListeners.add(listener);
        return () => {
            if (this.speakerListeners.delete(listener)) {
                this.SpeakerUnsubscribed++;
            }
        };
    }
    public GetActiveSpeaker(): NotetakerActiveSpeaker | null {
        return this.activeSpeaker;
    }
    public EmitSpeaker(role: 'user' | 'remote'): void {
        this.activeSpeaker = { Role: role };
        for (const listener of this.speakerListeners) {
            listener({ SpeakerRole: role, Active: true, TimestampMs: Date.now() });
        }
    }
}

class FakeProvider {
    public readonly sessionId = 'transport-1';
    public Mutations: string[] = [];
    public async ExecuteGQL(query: string): Promise<unknown> {
        this.Mutations.push(query);
        return { CloseAgentSession: true };
    }
    public PushStatusUpdates(): { subscribe(): { unsubscribe(): void } } {
        return { subscribe: () => ({ unsubscribe: () => undefined }) };
    }
}

function minted(id: string): StartRealtimeClientSessionResult {
    return {
        AgentSessionId: id,
        ConversationId: `conv-${id}`,
        Provider: 'lifecycle-race-provider',
        Model: 'model-1',
        EphemeralToken: 'tok',
        ExpiresAt: '2030-01-01T00:00:00Z',
        SessionConfigJson: '{}',
        ModelName: 'Race Model',
        NarrationInstructionsTemplate: null,
        PriorChannelStatesJson: null,
    };
}

describe('RealtimeSessionRuntime lifecycle race safety', () => {
    beforeEach(() => {
        LifecycleRaceClient.Instances = [];
        LifecycleRaceClient.NextConnectGate = null;
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('does not clobber session 2 media, localStream, mute, or followMicrophone when abandoned session 1 openMicrophone resolves late', async () => {
        const controllers: ControlledLocalMedia[] = [];
        let mic1Gate!: Deferred<void>;
        let releaseCalls = 0;

        const host: IRealtimeMediaHost = {
            AcquireMicrophone: async () => {
                throw new Error('should use controller');
            },
            CreateLocalMediaController: () => {
                const c = new ControlledLocalMedia();
                if (controllers.length === 0) {
                    mic1Gate = c.HoldStart();
                }
                controllers.push(c);
                return c;
            },
            ReleaseMicrophone: async () => {
                releaseCalls++;
            },
        };

        const runtime = new RealtimeSessionRuntime(host);
        runtime.Provider = new FakeProvider() as unknown as IMetadataProvider;
        let muted = false;
        runtime.MicrophoneMuted$.subscribe((value) => {
            muted = value;
        });

        // Session 1 starts and blocks inside openMicrophone
        const s1 = runtime.StartRealtimeSessionFromResult(minted('s1'));
        await Promise.resolve();

        // Host ends session 1 while openMicrophone is still in flight
        await runtime.EndRealtimeSession();
        expect(runtime.IsActive).toBe(false);

        // Session 2 starts and goes live, and user mutes session 2
        await runtime.StartRealtimeSessionFromResult(minted('s2'));
        expect(runtime.IsActive).toBe(true);
        expect(runtime.ToggleMute()).toBe(true);
        expect(muted).toBe(true);

        const c1 = controllers[0];
        const c2 = controllers[1];
        const client1 = LifecycleRaceClient.Instances[0];
        const client2 = LifecycleRaceClient.Instances[1];

        // Now abandoned session 1's openMicrophone finally resolves!
        mic1Gate.Resolve();
        await s1;

        // Session 2's resources must remain completely intact
        expect(c2.Disposed).toBe(0);
        expect(c2.FakeStream.Track?.Stopped).toBe(false);
        expect(muted).toBe(true);
        expect(runtime.IsActive).toBe(true);

        // Session 2's followMicrophone subscription must still be active
        c2.SwapTrack('mic-2-switched');
        expect(client2.Replaced).toEqual([c2.Stream]);

        // Session 1's own resources were cleaned up while session 2 keeps the audio category until it ends
        expect(c1.FakeStream.Track?.Stopped).toBe(true);
        expect(client1.Disconnected).toBeGreaterThanOrEqual(1);
        expect(client2.Disconnected).toBe(0);
        expect(releaseCalls).toBe(0);

        await runtime.EndRealtimeSession();
        expect(releaseCalls).toBe(1);
    });

    it('does not clobber session 2 externalAudioTap or listenOnlyCoordinator when abandoned session 1 connectClient resolves late', async () => {
        const tap1 = new FakeExternalAudioTap();
        const tap2 = new FakeExternalAudioTap();
        const host: IRealtimeMediaHost = {
            AcquireMicrophone: async () => new FakeStream() as unknown as MediaStream,
        };

        const runtime = new RealtimeSessionRuntime(host);
        runtime.Provider = new FakeProvider() as unknown as IMetadataProvider;

        const connect1Gate = new Deferred<void>();
        LifecycleRaceClient.NextConnectGate = connect1Gate;

        const s1 = runtime.StartRealtimeSessionFromResult(minted('s1'), {
            externalAudioTap: tap1,
            outputMode: 'listen-only',
        });
        await Promise.resolve();

        await runtime.EndRealtimeSession();
        expect(tap1.SpeakerUnsubscribed).toBe(1);

        await runtime.StartRealtimeSessionFromResult(minted('s2'), {
            externalAudioTap: tap2,
            outputMode: 'listen-only',
        });
        expect(tap2.SpeakerUnsubscribed).toBe(0);

        // Abandoned session 1's connectClient resolves while session 2 is live
        connect1Gate.Resolve();
        await s1;

        // Session 2's tap and listen-only coordinator must still work
        expect(tap2.SpeakerUnsubscribed).toBe(0);
        expect(runtime.TriggerListenOnlyTurnNow()).toBe(true);
        expect(LifecycleRaceClient.Instances[1].SpokenUpdates).toHaveLength(1);

        await runtime.EndRealtimeSession();
        expect(tap2.SpeakerUnsubscribed).toBe(1);
    });

    it('releases the hardware microphone category after the last abandoned openMicrophone resolves regardless of resolution order', async () => {
        const gates: Deferred<MediaStream>[] = [];
        const events: string[] = [];

        const host: IRealtimeMediaHost = {
            AcquireMicrophone: async () => {
                const d = new Deferred<MediaStream>();
                gates.push(d);
                const stream = await d.Promise;
                events.push('opened');
                return stream;
            },
            ReleaseMicrophone: async () => {
                events.push('released');
            },
        };

        const runtime = new RealtimeSessionRuntime(host);
        runtime.Provider = new FakeProvider() as unknown as IMetadataProvider;

        // Start 1 opens mic, then ends while opening
        const s1 = runtime.StartRealtimeSessionFromResult(minted('s1'));
        await Promise.resolve();
        await runtime.EndRealtimeSession();

        // Start 2 opens mic (overwriting this.microphoneLease), then ends while opening
        const s2 = runtime.StartRealtimeSessionFromResult(minted('s2'));
        await Promise.resolve();
        await runtime.EndRealtimeSession();

        // Resolve Start 2 FIRST, then Start 1 LAST — before the fix, Start 2 released early and Start 1 re-opened and leaked!
        const st1 = new FakeStream();
        const st2 = new FakeStream();
        gates[1].Resolve(st2 as unknown as MediaStream);
        await s2;
        gates[0].Resolve(st1 as unknown as MediaStream);
        await s1;

        expect(st1.Track?.Stopped).toBe(true);
        expect(st2.Track?.Stopped).toBe(true);
        expect(events).toEqual(['opened', 'opened', 'released']);
    });

    it('releases abandoned session 1 hardware microphone lease even when session 2 uses an external audio tap', async () => {
        const mic1Gate = new Deferred<MediaStream>();
        let releaseCalls = 0;
        const host: IRealtimeMediaHost = {
            AcquireMicrophone: () => mic1Gate.Promise,
            ReleaseMicrophone: async () => {
                releaseCalls++;
            },
        };

        const runtime = new RealtimeSessionRuntime(host);
        runtime.Provider = new FakeProvider() as unknown as IMetadataProvider;

        const s1 = runtime.StartRealtimeSessionFromResult(minted('s1'));
        await Promise.resolve();
        await runtime.EndRealtimeSession();

        const tap = new FakeExternalAudioTap();
        await runtime.StartRealtimeSessionFromResult(minted('s2'), { externalAudioTap: tap });
        expect(releaseCalls).toBe(0);

        const st1 = new FakeStream();
        mic1Gate.Resolve(st1 as unknown as MediaStream);
        await s1;

        expect(st1.Track?.Stopped).toBe(true);
        expect(releaseCalls).toBe(1);
        expect(tap.FakeStream.Track?.Stopped).toBe(false);

        await runtime.EndRealtimeSession();
        // Session 2 used externalAudioTap so ReleaseMicrophone must not be called for it
        expect(releaseCalls).toBe(1);
    });

    describe('the microphone opened ahead of the mint', () => {
        /** A launcher whose mints wait until the test settles them. */
        class HeldLauncher implements IRealtimeSessionLauncher {
            public readonly Mints: Deferred<StartRealtimeClientSessionResult>[] = [];
            public Launch(): Promise<StartRealtimeClientSessionResult> {
                const mint = new Deferred<StartRealtimeClientSessionResult>();
                this.Mints.push(mint);
                return mint.Promise;
            }
        }

        /** A host without a media controller that logs each opening and release, and can hold an opening. */
        class LoggingHost implements IRealtimeMediaHost {
            public readonly Events: string[] = [];
            public readonly Streams: FakeStream[] = [];
            public Gate: Deferred<void> | null = null;
            public async AcquireMicrophone(): Promise<MediaStream> {
                await this.Gate?.Promise;
                const stream = new FakeStream();
                this.Streams.push(stream);
                this.Events.push('opened');
                return stream as unknown as MediaStream;
            }
            public async ReleaseMicrophone(): Promise<void> {
                this.Events.push(this.Streams.every((s) => s.Track?.Stopped) ? 'released' : 'released while live');
            }
        }

        function build() {
            const host = new LoggingHost();
            const launcher = new HeldLauncher();
            const runtime = new RealtimeSessionRuntime(host);
            runtime.Provider = new FakeProvider() as unknown as IMetadataProvider;
            runtime.Launcher = launcher;
            return { host, launcher, runtime };
        }

        const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

        it('is stopped as soon as the call ends, while the mint is still pending', async () => {
            const { host, launcher, runtime } = build();
            const starting = runtime.StartRealtimeSession('agent-1');
            await flush();
            expect(host.Events).toEqual(['opened']);

            await runtime.EndRealtimeSession();
            expect(host.Streams[0].Track?.Stopped).toBe(true);
            expect(host.Events).toEqual(['opened', 'released']);

            launcher.Mints[0].Resolve(minted('s1'));
            await starting;
            expect(host.Events).toEqual(['opened', 'released']);
        });

        it('is stopped when it opens after the call ended, while the mint is still pending', async () => {
            const { host, launcher, runtime } = build();
            host.Gate = new Deferred<void>();
            const starting = runtime.StartRealtimeSession('agent-1');
            await flush();
            await runtime.EndRealtimeSession();
            expect(host.Events).toEqual([]);

            host.Gate.Resolve();
            await flush();
            expect(host.Events).toEqual(['opened', 'released']);

            launcher.Mints[0].Resolve(minted('s1'));
            await starting;
            expect(host.Events).toEqual(['opened', 'released']);
        });

        it('is stopped when the start fails before it takes the microphone', async () => {
            const { host, launcher, runtime } = build();
            const starting = runtime.StartRealtimeSession('agent-1');
            await flush();
            launcher.Mints[0].Resolve({ ...minted('s1'), Provider: 'no-such-provider' });
            await starting;

            expect(runtime.LastStartError).not.toBeNull();
            expect(host.Streams[0].Track?.Stopped).toBe(true);
            expect(host.Events).toEqual(['opened', 'released']);
        });

        it('leaves later calls their own release when a start failed while the microphone was opening', async () => {
            const { host, launcher, runtime } = build();
            const gate = new Deferred<void>();
            host.Gate = gate;
            const failing = runtime.StartRealtimeSession('agent-1');
            await flush();
            launcher.Mints[0].Resolve({ ...minted('s1'), Provider: 'no-such-provider' });
            await failing;
            gate.Resolve();
            await flush();
            expect(host.Events).toEqual(['opened', 'released']);

            host.Gate = null;
            const working = runtime.StartRealtimeSession('agent-1');
            await flush();
            launcher.Mints[1].Resolve(minted('s2'));
            await working;
            expect(runtime.IsActive).toBe(true);
            await runtime.EndRealtimeSession();
            expect(host.Events).toEqual(['opened', 'released', 'opened', 'released']);
        });
    });

    it('ignores late callbacks from a previous BaseRealtimeClient while a newer session is live', async () => {
        const host: IRealtimeMediaHost = {
            AcquireMicrophone: async () => new FakeStream() as unknown as MediaStream,
        };
        const runtime = new RealtimeSessionRuntime(host);
        runtime.Provider = new FakeProvider() as unknown as IMetadataProvider;

        const states: string[] = [];
        runtime.ConnectionState$.subscribe((s) => states.push(s));
        const captions: string[] = [];
        runtime.Captions$.subscribe((c) => {
            if (c.length > 0) captions.push(c[c.length - 1].Text);
        });

        await runtime.StartRealtimeSessionFromResult(minted('s1'));
        const client1 = LifecycleRaceClient.Instances[0];
        await runtime.EndRealtimeSession();

        await runtime.StartRealtimeSessionFromResult(minted('s2'));
        expect(states[states.length - 1]).toBe('listening');

        // Late callbacks from old client1 must not corrupt live session 2
        client1.EmitState('closed');
        expect(states[states.length - 1]).toBe('listening');

        client1.EmitState('error');
        expect(states[states.length - 1]).toBe('listening');

        client1.EmitResponseActivity(true);
        expect(states[states.length - 1]).toBe('listening');

        client1.EmitTranscript('stale transcript from session 1');
        expect(captions).not.toContain('stale transcript from session 1');

        await runtime.EndRealtimeSession();
    });
});
