import { describe, expect, it, vi } from 'vitest';
import { ParseRecordingShard, RECORDING_FRAME_SAMPLES, RECORDING_SAMPLE_RATE } from '@memberjunction/ai-core-plus';
import {
    BrowserNotetakerMediaHost,
    MixAudioBufferToMono,
    type NotetakerMediaDevicesLike,
} from '../lib/notetaker/browser-notetaker-media-host';
import type { NotetakerAudioLevelSample } from '../lib/notetaker/notetaker-types';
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
    public state: AudioContextState = 'suspended';
    public readonly sampleRate: number;
    public readonly resume = vi.fn(async () => {
        this.state = 'running';
    });
    public readonly close = vi.fn(async () => {
        this.state = 'closed';
    });
    public readonly sourceDisconnect = vi.fn();
    public readonly processorDisconnect = vi.fn();
    public scriptCallback: ((event: AudioProcessingEvent) => void) | null = null;
    public throwOnCreateSource = false;

    constructor(sampleRate = RECORDING_SAMPLE_RATE, throwOnCreateSource = false) {
        this.sampleRate = sampleRate;
        this.throwOnCreateSource = throwOnCreateSource;
    }

    public createMediaStreamDestination(): MediaStreamAudioDestinationNode {
        return {} as MediaStreamAudioDestinationNode;
    }

    public createMediaStreamSource(_stream: MediaStream): MediaStreamAudioSourceNode {
        if (this.throwOnCreateSource) {
            throw new Error('DOMException: AudioContext sample rate mismatch');
        }
        return {
            connect: vi.fn(),
            disconnect: this.sourceDisconnect,
        } as unknown as MediaStreamAudioSourceNode;
    }

    public createScriptProcessor(_bufSize: number, _inCh: number, _outCh: number): ScriptProcessorNode {
        const self = this;
        return {
            set onaudioprocess(cb: ((event: AudioProcessingEvent) => void) | null) {
                self.scriptCallback = cb;
            },
            get onaudioprocess() {
                return self.scriptCallback;
            },
            connect: vi.fn(),
            disconnect: this.processorDisconnect,
        } as unknown as ScriptProcessorNode;
    }

    public emitPcm(samples: Float32Array, secondChannel?: Float32Array): void {
        if (!this.scriptCallback) {
            return;
        }
        const channels = secondChannel ? [samples, secondChannel] : [samples];
        this.scriptCallback({
            inputBuffer: {
                numberOfChannels: channels.length,
                getChannelData: (c: number) => channels[c],
            },
        } as unknown as AudioProcessingEvent);
    }
}

class FakeOpusEncoder implements IOpusPacketEncoder {
    public readonly Kind = 'webcodecs' as const;
    public Packets: Uint8Array[] = [];
    public EncodedSamples = 0;
    public LastEncodedFrame: Float32Array | null = null;
    public Flushed = false;
    public Closed = false;

    public Encode(pcm48k: Float32Array): void {
        this.EncodedSamples += pcm48k.length;
        this.LastEncodedFrame = pcm48k;
        const packetCount = Math.max(1, Math.floor(pcm48k.length / RECORDING_FRAME_SAMPLES));
        for (let i = 0; i < packetCount; i++) {
            this.Packets.push(new Uint8Array([0x78, (this.EncodedSamples + i) & 0xff, 0x22]));
        }
    }

    public async Flush(): Promise<void> {
        this.Flushed = true;
    }

    public TakePackets(): Uint8Array[] {
        const out = this.Packets;
        this.Packets = [];
        return out;
    }

    public Close(): void {
        this.Closed = true;
    }
}

describe('BrowserNotetakerMediaHost', () => {
    it('acquires dual mic + tab audio tracks, strips display video track, downmixes stereo, resets tab level on end, and streams valid MJOPUS1 shards', async () => {
        const micTrack = createFakeTrack('audio');
        const tabAudioTrack = createFakeTrack('audio');
        const tabVideoTrack = createFakeTrack('video');
        const contexts: FakeAudioContext[] = [];
        const encoders: FakeOpusEncoder[] = [];
        const levelSamples: NotetakerAudioLevelSample[] = [];
        const tabEndedSpy = vi.fn();

        const mediaDevices: NotetakerMediaDevicesLike = {
            getUserMedia: vi.fn(async () => createFakeStream([micTrack])),
            getDisplayMedia: vi.fn(async () => createFakeStream([tabAudioTrack], [tabVideoTrack])),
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
            Now: () => new Date('2026-12-08T10:00:05.000Z'),
            ShardFlushIntervalMs: 60_000,
            OnAudioLevel: (sample) => levelSamples.push(sample),
            OnTabTrackEnded: tabEndedSpy,
        });

        const tracks = await host.RequestTracks({ CaptureMic: true, CaptureTabAudio: true });
        expect(tracks).toEqual({ MicAvailable: true, TabAudioAvailable: true });
        expect(host.TabFallbackReason).toBeNull();
        expect(tabVideoTrack.stop).toHaveBeenCalledTimes(1);

        const uploaded: Array<{ Track: string; Bytes: Uint8Array }> = [];
        await host.Start(async (track, bytes) => {
            uploaded.push({ Track: track, Bytes: bytes });
        });

        expect(contexts).toHaveLength(2);
        // Feed mono to mic and stereo (left=0, right=0.5 -> downmixed 0.25) to tab audio
        const micTone = new Float32Array(RECORDING_FRAME_SAMPLES).fill(0.25);
        const tabLeft = new Float32Array(RECORDING_FRAME_SAMPLES).fill(0);
        const tabRight = new Float32Array(RECORDING_FRAME_SAMPLES).fill(0.5);
        contexts[0].emitPcm(micTone);
        contexts[1].emitPcm(tabLeft, tabRight);
        expect(encoders[1].LastEncodedFrame?.[0]).toBeCloseTo(0.25, 4);
        expect(levelSamples.some((l) => l.SystemLevel > 0.5)).toBe(true);

        // Pause suppresses audio capture until Resume
        await host.Pause();
        expect(host.IsPaused).toBe(true);
        const beforePauseSamples = encoders[0].EncodedSamples;
        contexts[0].emitPcm(micTone);
        expect(encoders[0].EncodedSamples).toBe(beforePauseSamples);
        await host.Resume();
        expect(host.IsCapturing).toBe(true);

        // Tab ended resets System LastLevel to 0 and fires callback
        tabAudioTrack.triggerEnded();
        expect(tabEndedSpy).toHaveBeenCalledTimes(1);
        expect(levelSamples[levelSamples.length - 1].SystemLevel).toBe(0);

        // Stop flushes encoders, emits valid MJOPUS1 shards, and cleans up all tracks & contexts
        await host.Stop();
        expect(uploaded).toHaveLength(2);
        expect(uploaded.map((u) => u.Track)).toEqual(['Mic', 'System']);
        for (const item of uploaded) {
            const parsed = ParseRecordingShard(item.Bytes);
            expect(parsed.ShardIndex).toBe(0);
            expect(parsed.PacketCount).toBeGreaterThan(0);
        }
        expect(micTrack.stop).toHaveBeenCalledTimes(1);
        expect(tabAudioTrack.stop).toHaveBeenCalledTimes(1);
        expect(contexts[0].close).toHaveBeenCalledTimes(1);
        expect(contexts[1].close).toHaveBeenCalledTimes(1);
        expect(encoders[0].Flushed).toBe(true);
        expect(encoders[0].Closed).toBe(true);
    });

    it('retries at device sample rate with LinearResampler when forced-48kHz AudioContext rejects createMediaStreamSource (Firefox)', async () => {
        const micTrack = createFakeTrack('audio');
        const createdContexts: FakeAudioContext[] = [];
        const createdEncoders: FakeOpusEncoder[] = [];

        const host = new BrowserNotetakerMediaHost({
            MediaDevices: {
                getUserMedia: vi.fn(async () => createFakeStream([micTrack])),
            },
            CreateAudioContext: (prefer48k: boolean) => {
                // First attempt (prefer48k=true) simulates Firefox rejecting cross-rate source
                const ctx = prefer48k
                    ? new FakeAudioContext(RECORDING_SAMPLE_RATE, true)
                    : new FakeAudioContext(44100, false);
                createdContexts.push(ctx);
                return ctx as unknown as AudioContext;
            },
            SelectEncoder: async () => {
                const enc = new FakeOpusEncoder();
                createdEncoders.push(enc);
                return enc;
            },
            ShardFlushIntervalMs: 60_000,
        });

        await host.RequestTracks({ CaptureMic: true, CaptureTabAudio: false });
        const shards: Uint8Array[] = [];
        await host.Start(async (_track, bytes) => {
            shards.push(bytes);
        });

        // Failed 48 kHz context & encoder were closed cleanly; device-rate context succeeded
        expect(createdContexts).toHaveLength(2);
        expect(createdContexts[0].close).toHaveBeenCalledTimes(1);
        expect(createdEncoders[0].Closed).toBe(true);
        expect(createdContexts[1].sampleRate).toBe(44100);

        // Emit 44.1 kHz samples and confirm they resample to 48 kHz and encode into MJOPUS1
        createdContexts[1].emitPcm(new Float32Array(4410).fill(0.1));
        expect(createdEncoders[1].EncodedSamples).toBeGreaterThan(4410);

        await host.Stop();
        expect(shards).toHaveLength(1);
        expect(createdContexts[1].close).toHaveBeenCalledTimes(1);
    });

    it('tears down in-flight RequestTracks stream when Dispose() races before getUserMedia resolves', async () => {
        const micTrack = createFakeTrack('audio');
        let resolveMic!: (stream: MediaStream) => void;
        const pendingMic = new Promise<MediaStream>((resolve) => {
            resolveMic = resolve;
        });

        const host = new BrowserNotetakerMediaHost({
            MediaDevices: {
                getUserMedia: vi.fn(() => pendingMic),
            },
        });

        const reqPromise = host.RequestTracks({ CaptureMic: true, CaptureTabAudio: false });
        await host.Dispose();
        resolveMic(createFakeStream([micTrack]));

        await expect(reqPromise).rejects.toThrow(/cancelled/i);
        expect(micTrack.stop).toHaveBeenCalledTimes(1);
    });

    it('propagates shard upload failure from Stop() instead of silently swallowing it', async () => {
        const micTrack = createFakeTrack('audio');
        const contexts: FakeAudioContext[] = [];
        const onShardError = vi.fn();

        const host = new BrowserNotetakerMediaHost({
            MediaDevices: {
                getUserMedia: vi.fn(async () => createFakeStream([micTrack])),
            },
            CreateAudioContext: () => {
                const ctx = new FakeAudioContext(RECORDING_SAMPLE_RATE);
                contexts.push(ctx);
                return ctx as unknown as AudioContext;
            },
            SelectEncoder: async () => new FakeOpusEncoder(),
            ShardFlushIntervalMs: 60_000,
            OnShardError: onShardError,
        });

        await host.RequestTracks({ CaptureMic: true, CaptureTabAudio: false });
        await host.Start(async () => {
            throw new Error('Network 503 during shard upload');
        });

        contexts[0].emitPcm(new Float32Array(RECORDING_FRAME_SAMPLES).fill(0.2));

        await expect(host.Stop()).rejects.toThrow(/Failed to upload 1 recording shard\(s\): Network 503/);
        expect(onShardError).toHaveBeenCalledTimes(1);
        // Hardware tracks and AudioContext are STILL cleaned up in finally
        expect(micTrack.stop).toHaveBeenCalledTimes(1);
        expect(contexts[0].close).toHaveBeenCalledTimes(1);
    });

    it('gracefully falls back to mic-only with TabFallbackReason when getDisplayMedia is declined or lacks audio', async () => {
        const micTrack = createFakeTrack('audio');
        const deniedDevices: NotetakerMediaDevicesLike = {
            getUserMedia: vi.fn(async () => createFakeStream([micTrack])),
            getDisplayMedia: vi.fn(async () => {
                throw new Error('Permission denied');
            }),
        };

        const host = new BrowserNotetakerMediaHost({ MediaDevices: deniedDevices });
        const result = await host.RequestTracks({ CaptureMic: true, CaptureTabAudio: true });
        expect(result).toEqual({ MicAvailable: true, TabAudioAvailable: false });
        expect(host.TabFallbackReason).toContain('microphone only');
        await host.Dispose();
        expect(micTrack.stop).toHaveBeenCalled();

        const micTrack2 = createFakeTrack('audio');
        const videoOnlyTrack = createFakeTrack('video');
        const noAudioDevices: NotetakerMediaDevicesLike = {
            getUserMedia: vi.fn(async () => createFakeStream([micTrack2])),
            getDisplayMedia: vi.fn(async () => createFakeStream([], [videoOnlyTrack])),
        };
        const host2 = new BrowserNotetakerMediaHost({ MediaDevices: noAudioDevices });
        const res2 = await host2.RequestTracks({ CaptureMic: true, CaptureTabAudio: true });
        expect(res2).toEqual({ MicAvailable: true, TabAudioAvailable: false });
        expect(host2.TabFallbackReason).toContain('Share tab audio');
        await host2.Dispose();
        expect(micTrack2.stop).toHaveBeenCalled();
    });

    it('MixAudioBufferToMono averages stereo channels without dropping the right channel', () => {
        const fakeBuffer = {
            numberOfChannels: 2,
            getChannelData: (c: number) =>
                c === 0 ? new Float32Array([0.2, 0.4]) : new Float32Array([0.6, 0.8]),
        } as unknown as AudioBuffer;
        const mono = MixAudioBufferToMono(fakeBuffer);
        expect(mono[0]).toBeCloseTo(0.4, 5);
        expect(mono[1]).toBeCloseTo(0.6, 5);
    });

    it('resets IsCapturing to false on failed Start() so subsequent Start() calls do not no-op', async () => {
        const micTrack1 = createFakeTrack('audio');
        const micTrack2 = createFakeTrack('audio');
        let callCount = 0;
        let failEncoder = true;

        const host = new BrowserNotetakerMediaHost({
            MediaDevices: {
                getUserMedia: vi.fn(async () =>
                    createFakeStream([callCount++ === 0 ? micTrack1 : micTrack2]),
                ),
            },
            CreateAudioContext: () => new FakeAudioContext(RECORDING_SAMPLE_RATE) as unknown as AudioContext,
            SelectEncoder: async () => {
                if (failEncoder) {
                    throw new Error('Encoder init failed');
                }
                return new FakeOpusEncoder();
            },
            ShardFlushIntervalMs: 60_000,
        });

        await host.RequestTracks({ CaptureMic: true, CaptureTabAudio: false });
        await expect(host.Start(async () => undefined)).rejects.toThrow('Encoder init failed');
        expect(host.IsCapturing).toBe(false);
        expect(micTrack1.stop).toHaveBeenCalledTimes(1);

        // Retry succeeds instead of silently returning early due to stale active=true
        failEncoder = false;
        await host.RequestTracks({ CaptureMic: true, CaptureTabAudio: false });
        await host.Start(async () => undefined);
        expect(host.IsCapturing).toBe(true);
        await host.Stop();
        expect(host.IsCapturing).toBe(false);
    });

    it('stops both mic and tab MediaStreamTracks synchronously BEFORE awaiting slow or failing shard uploads', async () => {
        const micTrack = createFakeTrack('audio');
        const tabAudioTrack = createFakeTrack('audio');
        const tabVideoTrack = createFakeTrack('video');
        const contexts: FakeAudioContext[] = [];
        const tabEndedSpy = vi.fn();
        let rejectFirstUpload!: (err: Error) => void;
        let firstUploadFailed = false;
        let markUploadStarted!: () => void;
        const uploadStartedPromise = new Promise<void>((resolve) => {
            markUploadStarted = resolve;
        });

        // Simulate a browser where calling stop() also triggers ended listeners — must not emit fallback notice.
        tabAudioTrack.stop.mockImplementation(() => {
            tabAudioTrack.triggerEnded();
        });

        const host = new BrowserNotetakerMediaHost({
            MediaDevices: {
                getUserMedia: vi.fn(async () => createFakeStream([micTrack])),
                getDisplayMedia: vi.fn(async () => createFakeStream([tabAudioTrack], [tabVideoTrack])),
            },
            CreateAudioContext: () => {
                const ctx = new FakeAudioContext(RECORDING_SAMPLE_RATE);
                contexts.push(ctx);
                return ctx as unknown as AudioContext;
            },
            SelectEncoder: async () => new FakeOpusEncoder(),
            ShardFlushIntervalMs: 60_000,
            OnTabTrackEnded: tabEndedSpy,
        });

        await host.RequestTracks({ CaptureMic: true, CaptureTabAudio: true });
        await host.Start(() => {
            if (firstUploadFailed) {
                return Promise.reject(new Error('Shard upload timeout'));
            }
            return new Promise<void>((_resolve, reject) => {
                markUploadStarted();
                rejectFirstUpload = (err) => {
                    firstUploadFailed = true;
                    reject(err);
                };
            });
        });

        contexts[0].emitPcm(new Float32Array(RECORDING_FRAME_SAMPLES).fill(0.25));
        contexts[1].emitPcm(new Float32Array(RECORDING_FRAME_SAMPLES).fill(0.25));

        const stopPromise = host.Stop();
        // Even BEFORE Stop()'s first await completes, BOTH hardware tracks MUST already be stopped!
        expect(micTrack.stop).toHaveBeenCalledTimes(1);
        expect(tabAudioTrack.stop).toHaveBeenCalledTimes(1);
        expect(tabEndedSpy).not.toHaveBeenCalled();

        // Wait until the terminal shard upload has actually started; tracks remain stopped while upload hangs.
        await uploadStartedPromise;
        expect(micTrack.stop).toHaveBeenCalledTimes(1);
        expect(tabAudioTrack.stop).toHaveBeenCalledTimes(1);

        // Now fail the pending upload — Stop() surfaces the upload error cleanly.
        rejectFirstUpload(new Error('Shard upload timeout'));
        await expect(stopPromise).rejects.toThrow(/Shard upload timeout/);
        expect(contexts[0].close).toHaveBeenCalledTimes(1);
        expect(contexts[1].close).toHaveBeenCalledTimes(1);
    });
});
