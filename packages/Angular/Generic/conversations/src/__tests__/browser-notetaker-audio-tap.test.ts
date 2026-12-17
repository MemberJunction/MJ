import { describe, expect, it, vi } from 'vitest';
import { ParseRecordingShard, RECORDING_FRAME_SAMPLES, RECORDING_SAMPLE_RATE } from '@memberjunction/ai-core-plus';
import type { NotetakerAudioFrameEvent, NotetakerSpeakerActivityEvent } from '@memberjunction/realtime-runtime';
import {
    ComputeRawRms,
    ConvertFloat32ToPcm16,
    DualTrackSpeakerVad,
    NOTETAKER_VAD_HANGOVER_MS,
    NOTETAKER_VAD_ONSET_MS,
    NOTETAKER_VAD_RMS_THRESHOLD,
    REALTIME_AUDIO_TAP_SAMPLE_RATE,
    type BrowserNotetakerActiveSpeakerState,
} from '../lib/notetaker/browser-notetaker-audio-tap';
import {
    BrowserNotetakerMediaHost,
    type NotetakerMediaDevicesLike,
} from '../lib/notetaker/browser-notetaker-media-host';
import type { IOpusPacketEncoder } from '../lib/services/recording/opus-packet-encoder';

interface FakeTrack {
    kind: 'audio' | 'video';
    stop: ReturnType<typeof vi.fn>;
    addEventListener: ReturnType<typeof vi.fn>;
    triggerEnded: () => void;
}

function createFakeTrack(kind: 'audio' | 'video'): FakeTrack {
    const listeners = new Map<string, Array<() => void>>();
    return {
        kind,
        stop: vi.fn(),
        addEventListener: vi.fn((event: string, cb: () => void) => {
            const arr = listeners.get(event) ?? [];
            arr.push(cb);
            listeners.set(event, arr);
        }),
        triggerEnded: () => {
            for (const cb of listeners.get('ended') ?? []) {
                cb();
            }
        },
    };
}

function createFakeStream(audioTracks: FakeTrack[], videoTracks: FakeTrack[] = []): MediaStream {
    let tracks: FakeTrack[] = [...audioTracks, ...videoTracks];
    return {
        getTracks: () => tracks,
        getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
        getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
        removeTrack: (t: FakeTrack) => {
            tracks = tracks.filter((x) => x !== t);
        },
    } as unknown as MediaStream;
}

class FakeAudioContext {
    public state: AudioContextState = 'running';
    public readonly sampleRate: number;
    public readonly resume = vi.fn(async () => undefined);
    public readonly close = vi.fn(async () => {
        this.state = 'closed';
    });
    public readonly destinationStream: MediaStream = {
        getTracks: () => [],
        getAudioTracks: () => [],
    } as unknown as MediaStream;
    public readonly connectedSources: MediaStream[] = [];
    public readonly gainNodes: Array<{ gain: { value: number }; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }> = [];
    public scriptCallback: ((event: AudioProcessingEvent) => void) | null = null;

    constructor(sampleRate = RECORDING_SAMPLE_RATE) {
        this.sampleRate = sampleRate;
    }

    public createMediaStreamDestination(): MediaStreamAudioDestinationNode {
        return { stream: this.destinationStream } as unknown as MediaStreamAudioDestinationNode;
    }

    public createMediaStreamSource(stream: MediaStream): MediaStreamAudioSourceNode {
        this.connectedSources.push(stream);
        return {
            connect: vi.fn(),
            disconnect: vi.fn(),
        } as unknown as MediaStreamAudioSourceNode;
    }

    public createGain(): GainNode {
        const node = {
            gain: { value: 1 },
            connect: vi.fn(),
            disconnect: vi.fn(),
        };
        this.gainNodes.push(node);
        return node as unknown as GainNode;
    }

    public createScriptProcessor(): ScriptProcessorNode {
        const self = this;
        return {
            set onaudioprocess(cb: ((event: AudioProcessingEvent) => void) | null) {
                self.scriptCallback = cb;
            },
            get onaudioprocess() {
                return self.scriptCallback;
            },
            connect: vi.fn(),
            disconnect: vi.fn(),
        } as unknown as ScriptProcessorNode;
    }

    public emitPcm(samples: Float32Array): void {
        if (!this.scriptCallback) {
            return;
        }
        this.scriptCallback({
            inputBuffer: {
                numberOfChannels: 1,
                getChannelData: () => samples,
            },
        } as unknown as AudioProcessingEvent);
    }
}

class FakeOpusEncoder implements IOpusPacketEncoder {
    public readonly Kind = 'webcodecs' as const;
    public Packets: Uint8Array[] = [];
    public EncodedFrames: Float32Array[] = [];
    public Closed = false;

    public Encode(pcm48k: Float32Array): void {
        this.EncodedFrames.push(pcm48k.slice(0));
        const count = Math.max(1, Math.floor(pcm48k.length / RECORDING_FRAME_SAMPLES));
        for (let i = 0; i < count; i++) {
            this.Packets.push(new Uint8Array([0x51, (this.EncodedFrames.length + i) & 0xff, 0x33]));
        }
    }

    public async Flush(): Promise<void> {}

    public TakePackets(): Uint8Array[] {
        const out = this.Packets;
        this.Packets = [];
        return out;
    }

    public Close(): void {
        this.Closed = true;
    }
}

function makeConstantFrame(length: number, amplitude: number): Float32Array {
    const arr = new Float32Array(length);
    arr.fill(amplitude);
    return arr;
}

describe('DualTrackSpeakerVad & PCM conversion helpers', () => {
    it('applies RMS threshold, 180ms onset hysteresis, 800ms hangover, and computes user/remote/both/silence states', () => {
        const vad = new DualTrackSpeakerVad(
            NOTETAKER_VAD_RMS_THRESHOLD,
            NOTETAKER_VAD_ONSET_MS,
            NOTETAKER_VAD_HANGOVER_MS,
        );

        expect(vad.ActiveSpeakerState).toBe('silence');
        expect(vad.GetActiveSpeaker()).toBeNull();

        // Transient click shorter than 180ms is rejected
        expect(vad.Observe('user', 0.1, 1000)).toBeNull();
        expect(vad.Observe('user', 0.1, 1100)).toBeNull();
        expect(vad.Observe('user', 0.005, 1120)).toBeNull();
        expect(vad.ActiveSpeakerState).toBe('silence');

        // Sustained user speech >= 180ms triggers onset
        expect(vad.Observe('user', 0.12, 2000)).toBeNull();
        const userStart = vad.Observe('user', 0.12, 2180);
        expect(userStart).toEqual({
            SpeakerRole: 'user',
            SpeakerLabel: 'You',
            Active: true,
            TimestampMs: 2180,
        });
        expect(vad.ActiveSpeakerState).toBe('user');
        expect(vad.GetActiveSpeaker()?.Role).toBe('user');

        // Simultaneous remote speech transitions aggregate state to 'both'
        expect(vad.Observe('remote', 0.08, 2200)).toBeNull();
        const remoteStart = vad.Observe('remote', 0.08, 2400);
        expect(remoteStart?.SpeakerRole).toBe('remote');
        expect(remoteStart?.Active).toBe(true);
        expect(vad.ActiveSpeakerState).toBe('both');

        // Brief dip below threshold (< 800ms hangover) keeps user active
        expect(vad.Observe('user', 0.001, 2700)).toBeNull();
        expect(vad.ActiveSpeakerState).toBe('both');

        // After 800ms hangover expires, user deactivates while remote stays active
        const userStop = vad.Observe('user', 0.001, 2980);
        expect(userStop).toEqual({
            SpeakerRole: 'user',
            SpeakerLabel: 'You',
            Active: false,
            TimestampMs: 2980,
        });
        expect(vad.ActiveSpeakerState).toBe('remote');

        // Remote hangover expiration returns to 'silence'
        const remoteStop = vad.Observe('remote', 0.001, 3200);
        expect(remoteStop?.Active).toBe(false);
        expect(vad.ActiveSpeakerState).toBe('silence');
        expect(vad.GetActiveSpeaker()).toBeNull();
    });

    it('computes raw RMS and clamps Float32 samples cleanly to signed PCM16', () => {
        expect(ComputeRawRms(new Float32Array(0))).toBe(0);
        expect(ComputeRawRms(makeConstantFrame(16, 0.25))).toBeCloseTo(0.25, 5);

        const pcm = ConvertFloat32ToPcm16(new Float32Array([-1.5, -1, 0, 0.5, 1, 1.5]));
        expect(Array.from(pcm)).toEqual([-32768, -32768, 0, 16384, 32767, 32767]);
    });
});

describe('BrowserNotetakerMediaHost.CreateRealtimeAudioTap()', () => {
    it('forwards dual-track 16kHz PCM16 frames, emits RMS hysteresis speaker activity, mixes WebRTC stream without duplicate getUserMedia, preserves MJOPUS1 shards, and detaches cleanly on Dispose()', async () => {
        let nowMs = 10_000;
        const micTrack = createFakeTrack('audio');
        const tabTrack = createFakeTrack('audio');
        const contexts: FakeAudioContext[] = [];
        const encoders: FakeOpusEncoder[] = [];
        const uploadedShards: Array<{ track: string; bytes: Uint8Array }> = [];

        const mediaDevices: NotetakerMediaDevicesLike = {
            getUserMedia: vi.fn(async () => createFakeStream([micTrack])),
            getDisplayMedia: vi.fn(async () => createFakeStream([tabTrack])),
        };

        const host = new BrowserNotetakerMediaHost({
            MediaDevices: mediaDevices,
            CreateAudioContext: () => {
                const ctx = new FakeAudioContext(RECORDING_SAMPLE_RATE);
                contexts.push(ctx);
                return ctx as unknown as AudioContext;
            },
            SelectEncoder: async () => {
                const enc = new FakeOpusEncoder();
                encoders.push(enc);
                return enc;
            },
            Now: () => new Date(nowMs),
            ShardFlushIntervalMs: 60_000,
        });

        await host.RequestTracks({ CaptureMic: true, CaptureTabAudio: true });
        await host.Start((track, bytes) => {
            uploadedShards.push({ track, bytes });
        });

        // Two recording contexts (Mic + System) and exactly one getUserMedia call
        expect(contexts).toHaveLength(2);
        expect(mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);

        const tap = host.CreateRealtimeAudioTap();
        const combinedStream = tap.GetCombinedMediaStream();
        expect(combinedStream).not.toBeNull();
        // Mixer created a 3rd AudioContext combining both mic + tab streams with zero extra getUserMedia calls
        expect(contexts).toHaveLength(3);
        expect(contexts[2].connectedSources).toHaveLength(2);
        expect(mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);

        const pcmFrames: NotetakerAudioFrameEvent[] = [];
        const speakerEvents: NotetakerSpeakerActivityEvent[] = [];
        const aggregateStates: BrowserNotetakerActiveSpeakerState[] = [];
        tap.SubscribePcmFrames((f) => pcmFrames.push(f));
        tap.SubscribeSpeakerActivity((e) => speakerEvents.push(e));
        tap.SubscribeActiveSpeakerState((s) => aggregateStates.push(s));

        // Emit 48 kHz frames on Mic (960 samples @ 48 kHz -> 320 samples @ 16 kHz)
        const micCtx = contexts[0];
        const sysCtx = contexts[1];
        const micInput = makeConstantFrame(960, 0.2);
        const sysInput = makeConstantFrame(960, 0.15);

        micCtx.emitPcm(micInput);
        nowMs += 200;
        micCtx.emitPcm(micInput);

        sysCtx.emitPcm(sysInput);
        nowMs += 200;
        sysCtx.emitPcm(sysInput);

        // Verify 16 kHz PCM16 dual-track frames tagged 'user' vs 'remote'
        const userFrames = pcmFrames.filter((f) => f.SpeakerRole === 'user');
        const remoteFrames = pcmFrames.filter((f) => f.SpeakerRole === 'remote');
        expect(userFrames).toHaveLength(2);
        expect(remoteFrames).toHaveLength(2);
        expect(userFrames[0].SampleRate).toBe(REALTIME_AUDIO_TAP_SAMPLE_RATE);
        expect(userFrames[0].Pcm16.length).toBe(320);
        expect(remoteFrames[0].Pcm16.length).toBe(320);

        // Verify speaker activity hysteresis transitions
        expect(speakerEvents).toEqual([
            expect.objectContaining({ SpeakerRole: 'user', Active: true }),
            expect.objectContaining({ SpeakerRole: 'remote', Active: true }),
        ]);
        expect(aggregateStates).toEqual(['user', 'both']);

        // Muting user mic on the tap silences user gain & suppresses user frames without affecting recording encoder
        tap.SetUserMicMuted(true);
        expect(contexts[2].gainNodes[0].gain.value).toBe(0);
        const userFramesBeforeMute = pcmFrames.filter((f) => f.SpeakerRole === 'user').length;
        const micEncodedBeforeMute = encoders[0].EncodedFrames.length;
        nowMs += 50;
        micCtx.emitPcm(micInput);
        expect(pcmFrames.filter((f) => f.SpeakerRole === 'user').length).toBe(userFramesBeforeMute);
        // Recording pipeline still encoded the unmuted mic frame!
        expect(encoders[0].EncodedFrames.length).toBe(micEncodedBeforeMute + 1);

        // Disposing the tap detaches listeners & closes ONLY the mixer context; recording stays active & uncontaminated!
        const frameCountBeforeDispose = pcmFrames.length;
        tap.Dispose();
        expect(tap.IsDisposed).toBe(true);
        expect(contexts[2].close).toHaveBeenCalledTimes(1);
        expect(contexts[0].close).not.toHaveBeenCalled();
        expect(contexts[1].close).not.toHaveBeenCalled();
        expect(micTrack.stop).not.toHaveBeenCalled();
        expect(tabTrack.stop).not.toHaveBeenCalled();
        expect(host.IsCapturing).toBe(true);

        // Recording continues producing valid MJOPUS1 shards after tap disposal
        nowMs += 50;
        micCtx.emitPcm(micInput);
        expect(pcmFrames.length).toBe(frameCountBeforeDispose);

        await host.Stop();
        expect(uploadedShards.length).toBeGreaterThanOrEqual(2);
        const micShards = uploadedShards.filter((s) => s.track === 'Mic');
        const sysShards = uploadedShards.filter((s) => s.track === 'System');
        expect(micShards.length).toBeGreaterThanOrEqual(1);
        expect(sysShards.length).toBeGreaterThanOrEqual(1);
        expect(ParseRecordingShard(micShards[0].bytes).PacketCount).toBeGreaterThan(0);
        expect(ParseRecordingShard(sysShards[0].bytes).PacketCount).toBeGreaterThan(0);
    });
});
