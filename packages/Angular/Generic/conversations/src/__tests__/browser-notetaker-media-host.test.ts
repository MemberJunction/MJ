import { describe, expect, it, vi } from 'vitest';
import { ParseRecordingShard, RECORDING_FRAME_SAMPLES, RECORDING_SAMPLE_RATE } from '@memberjunction/ai-core-plus';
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

    constructor(sampleRate = RECORDING_SAMPLE_RATE) {
        this.sampleRate = sampleRate;
    }

    public createMediaStreamDestination(): MediaStreamAudioDestinationNode {
        return {} as MediaStreamAudioDestinationNode;
    }

    public createMediaStreamSource(_stream: MediaStream): MediaStreamAudioSourceNode {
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

    public emitPcm(samples: Float32Array): void {
        if (!this.scriptCallback) {
            return;
        }
        this.scriptCallback({
            inputBuffer: {
                getChannelData: () => samples,
            },
        } as unknown as AudioProcessingEvent);
    }
}

class FakeOpusEncoder implements IOpusPacketEncoder {
    public readonly Kind = 'webcodecs' as const;
    public Packets: Uint8Array[] = [];
    public EncodedSamples = 0;
    public Flushed = false;
    public Closed = false;

    public Encode(pcm48k: Float32Array): void {
        this.EncodedSamples += pcm48k.length;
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
    it('acquires dual mic + tab audio tracks, strips display video track, and streams valid MJOPUS1 shards on both channels', async () => {
        const micTrack = createFakeTrack('audio');
        const tabAudioTrack = createFakeTrack('audio');
        const tabVideoTrack = createFakeTrack('video');
        const contexts: FakeAudioContext[] = [];
        const encoders: FakeOpusEncoder[] = [];
        const levels: number[] = [];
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
            OnAudioLevel: (sample) => levels.push(sample.CombinedLevel),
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
        // Feed 960 samples into mic and system contexts
        const tone = new Float32Array(RECORDING_FRAME_SAMPLES).fill(0.25);
        contexts[0].emitPcm(tone);
        contexts[1].emitPcm(tone);
        expect(levels.some((l) => l > 0.5)).toBe(true);

        // Pause suppresses audio capture until Resume
        await host.Pause();
        expect(host.IsPaused).toBe(true);
        const beforePauseSamples = encoders[0].EncodedSamples;
        contexts[0].emitPcm(tone);
        expect(encoders[0].EncodedSamples).toBe(beforePauseSamples);
        await host.Resume();
        expect(host.IsCapturing).toBe(true);

        // Tab ended callback fires cleanly
        tabAudioTrack.triggerEnded();
        expect(tabEndedSpy).toHaveBeenCalledTimes(1);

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

        // Now test display stream returned without an audio track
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
});
