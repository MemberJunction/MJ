import {
    EncodeRecordingShard,
    RECORDING_FRAME_SAMPLES,
    RECORDING_PACKET_LENGTH_PREFIX_BYTES,
    RECORDING_SAMPLE_RATE,
    RECORDING_SHARD_HEADER_BYTES,
    RECORDING_SHARD_MAX_PACKETS,
    RECORDING_TERMINAL_MAX_BYTES,
} from '@memberjunction/ai-core-plus';
import type { IBrowserNotetakerMediaHost } from '@memberjunction/realtime-runtime';
import { LinearResampler } from '../services/recording/linear-resampler';
import { type IOpusPacketEncoder, SelectOpusPacketEncoder } from '../services/recording/opus-packet-encoder';
import { BrowserNotetakerAudioTap } from './browser-notetaker-audio-tap';
import type { NotetakerAudioLevelSample } from './notetaker-types';

/** Track channels produced by {@link BrowserNotetakerMediaHost}. */
export type NotetakerCaptureTrack = 'Mic' | 'System';

/** Callback receiving each sealed `MJOPUS1` shard for upload. */
export type NotetakerShardEmitCallback = (
    track: 'Mic' | 'System' | 'Mixed',
    bytes: Uint8Array,
    recordedAt: Date,
) => Promise<void> | void;

/** Minimal browser MediaDevices surface needed by {@link BrowserNotetakerMediaHost} (injectable for tests). */
export interface NotetakerMediaDevicesLike {
    // case-violation-ok-legacy-back-compat: mirrors browser MediaDevices.getUserMedia API
    getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
    // case-violation-ok-legacy-back-compat: mirrors browser MediaDevices.getDisplayMedia API
    getDisplayMedia?(constraints?: DisplayMediaStreamOptions): Promise<MediaStream>;
}

/** Injectable options for {@link BrowserNotetakerMediaHost}. */
export interface BrowserNotetakerMediaHostOptions {
    /** Defaults to `navigator.mediaDevices` when available in browser. */
    MediaDevices?: NotetakerMediaDevicesLike | null;
    /** Factory for creating a Web Audio `AudioContext`; defaults to global `AudioContext`. */
    CreateAudioContext?: (prefer48k: boolean) => AudioContext;
    /** Factory selecting an Opus packet encoder; defaults to WebCodecs with WASM libopus fallback. */
    SelectEncoder?: () => Promise<IOpusPacketEncoder>;
    /** Clock function for shard `recordedAt` timestamps; defaults to `() => new Date()`. */
    Now?: () => Date;
    /** Interval (ms) for sealing & uploading pending shards; defaults to 5000 ms. */
    ShardFlushIntervalMs?: number;
    /** Optional callback for live audio level updates during recording. */
    OnAudioLevel?: (sample: NotetakerAudioLevelSample) => void;
    /** Optional callback invoked if a background shard upload throws. */
    OnShardError?: (error: Error) => void;
    /** Optional callback invoked if the user stops sharing the browser tab mid-recording. */
    OnTabTrackEnded?: () => void;
}

/** Internal per-track shard sealer producing monotonic `MJOPUS1` shards for one channel. */
class ChannelShardAccumulator {
    private pending: Uint8Array[] = [];
    private pendingBytes = RECORDING_SHARD_HEADER_BYTES;
    private nextIndex = 0;
    private sealedSamples = 0;

    public Append(packets: Uint8Array[]): Uint8Array[] {
        const sealed: Uint8Array[] = [];
        for (const packet of packets) {
            const cost = RECORDING_PACKET_LENGTH_PREFIX_BYTES + packet.length;
            if (this.pending.length > 0 && this.pendingBytes + cost > RECORDING_TERMINAL_MAX_BYTES) {
                sealed.push(this.seal(this.pending.length * RECORDING_FRAME_SAMPLES));
            }
            this.pending.push(packet);
            this.pendingBytes += cost;
            if (this.pending.length >= RECORDING_SHARD_MAX_PACKETS) {
                sealed.push(this.seal(this.pending.length * RECORDING_FRAME_SAMPLES));
            }
        }
        return sealed;
    }

    public SealTail(sampleCount?: number): Uint8Array | null {
        if (this.pending.length === 0) {
            return null;
        }
        const max = this.pending.length * RECORDING_FRAME_SAMPLES;
        const wanted = sampleCount ?? max;
        const clamped = Math.min(Math.max(Math.floor(wanted), 0), max);
        return this.seal(clamped);
    }

    private seal(sampleCount: number): Uint8Array {
        const bytes = EncodeRecordingShard({
            ShardIndex: this.nextIndex,
            StartSample: this.sealedSamples,
            SampleCount: sampleCount,
            PacketCount: this.pending.length,
            Packets: this.pending,
        });
        this.nextIndex += 1;
        this.sealedSamples += sampleCount;
        this.pending = [];
        this.pendingBytes = RECORDING_SHARD_HEADER_BYTES;
        return bytes;
    }
}

interface TrackPipeline {
    Track: NotetakerCaptureTrack;
    Stream: MediaStream | null;
    AudioContext: AudioContext;
    SourceNode: MediaStreamAudioSourceNode;
    ProcessorNode: ScriptProcessorNode | AudioWorkletNode;
    DestinationNode: MediaStreamAudioDestinationNode;
    Resampler: LinearResampler | null;
    Encoder: IOpusPacketEncoder;
    Accumulator: ChannelShardAccumulator;
    CapturedSamples: number;
    LastLevel: number;
}

/** Default 5-second shard flush cadence matching MJ's recording shard window design. */
const DEFAULT_SHARD_FLUSH_INTERVAL_MS = 5000;
/** ScriptProcessor fallback frame size (power-of-two Web Audio buffer size). */
const SCRIPT_PROCESSOR_BUFFER_SIZE = 4096;
/** ScriptProcessor input channel count (stereo so multi-channel tab audio is downmixed, never dropped). */
const SCRIPT_PROCESSOR_INPUT_CHANNELS = 2;
/** RMS gain multiplier for normalizing conversational speech into a 0..1 visual meter. */
const AUDIO_LEVEL_VISUAL_GAIN = 4;
/** AudioWorklet processor downmixing multi-channel input to mono Float32 PCM chunks off the audio thread. */
const PCM_WORKLET_PROCESSOR_SOURCE = `
class MJNotetakerPcmProcessor extends AudioWorkletProcessor {
    process(inputs) {
        const input = inputs[0];
        if (!input || input.length === 0 || !input[0] || input[0].length === 0) {
            return true;
        }
        if (input.length === 1) {
            this.port.postMessage(input[0].slice(0));
            return true;
        }
        const frames = input[0].length;
        const channels = input.length;
        const mixed = new Float32Array(frames);
        const inv = 1 / channels;
        for (let c = 0; c < channels; c++) {
            const ch = input[c];
            if (!ch) continue;
            for (let i = 0; i < frames; i++) {
                mixed[i] += ch[i] * inv;
            }
        }
        this.port.postMessage(mixed);
        return true;
    }
}
registerProcessor('mj-notetaker-pcm-capture', MJNotetakerPcmProcessor);
`;

/** Downmixes an `AudioBuffer` (mono or multi-channel) into a mono `Float32Array`. */
export function MixAudioBufferToMono(buffer: AudioBuffer): Float32Array {
    const channels = buffer.numberOfChannels;
    if (channels <= 0) {
        return new Float32Array(0);
    }
    const ch0 = buffer.getChannelData(0);
    if (channels === 1) {
        return ch0.slice(0);
    }
    const frames = ch0.length;
    const mixed = new Float32Array(frames);
    const inv = 1 / channels;
    for (let c = 0; c < channels; c++) {
        const data = buffer.getChannelData(c);
        for (let i = 0; i < frames; i++) {
            mixed[i] += data[i] * inv;
        }
    }
    return mixed;
}

function computeNormalizedRms(samples: Float32Array): number {
    if (samples.length === 0) {
        return 0;
    }
    let sumSq = 0;
    for (let i = 0; i < samples.length; i++) {
        sumSq += samples[i] * samples[i];
    }
    const rms = Math.sqrt(sumSq / samples.length);
    return Math.min(1, rms * AUDIO_LEVEL_VISUAL_GAIN);
}

function defaultCreateAudioContext(prefer48k: boolean): AudioContext {
    if (prefer48k) {
        try {
            return new AudioContext({ sampleRate: RECORDING_SAMPLE_RATE });
        } catch {
            // Fall through to device sample rate with LinearResampler.
        }
    }
    return new AudioContext();
}

function stopMediaStreamTracks(stream: MediaStream | null): void {
    if (!stream) {
        return;
    }
    for (const track of stream.getTracks()) {
        try {
            track.stop();
        } catch {
            // Track already ended.
        }
    }
}

function safeDisconnect(node: AudioNode | null): void {
    if (!node) {
        return;
    }
    try {
        node.disconnect();
    } catch {
        // Already disconnected or never connected.
    }
}

/**
 * Browser media capture adapter implementing {@link IBrowserNotetakerMediaHost}.
 *
 * Captures the user's microphone (`getUserMedia`) and optional browser tab/system audio
 * (`getDisplayMedia`, with graceful fallback to mic-only when unsupported or declined),
 * downmixes multi-channel audio to mono, retries at device sample rate when a forced-48 kHz
 * context rejects a source stream (e.g. Firefox), resamples PCM frames to 48 kHz mono,
 * encodes continuous Opus packets per channel (WebCodecs native or libopus WASM fallback),
 * seals valid `MJOPUS1` shards on a regular cadence and on stop, propagates terminal shard
 * upload failures rather than swallowing them, and guards async setup against concurrent
 * `Dispose()` / `Stop()` calls.
 */
export class BrowserNotetakerMediaHost implements IBrowserNotetakerMediaHost {
    private readonly mediaDevices: NotetakerMediaDevicesLike | null;
    private readonly createAudioContext: (prefer48k: boolean) => AudioContext;
    private readonly selectEncoder: () => Promise<IOpusPacketEncoder>;
    private readonly nowFn: () => Date;
    private readonly flushIntervalMs: number;
    private readonly onAudioLevel?: (sample: NotetakerAudioLevelSample) => void;
    private readonly onShardError?: (error: Error) => void;
    private readonly onTabTrackEnded?: () => void;

    private micStream: MediaStream | null = null;
    private tabStream: MediaStream | null = null;
    private tabFallbackReason: string | null = null;
    private pipelines: TrackPipeline[] = [];
    private onShardCallback: NotetakerShardEmitCallback | null = null;
    private flushTimer: ReturnType<typeof setInterval> | null = null;
    private inFlightUpload: Promise<void> = Promise.resolve();
    private shardUploadErrors: Error[] = [];
    private setupGeneration = 0;
    private paused = false;
    private active = false;
    private readonly realtimeTaps = new Set<BrowserNotetakerAudioTap>();

    constructor(options: BrowserNotetakerMediaHostOptions = {}) {
        const defaultDevices =
            typeof navigator !== 'undefined' && navigator.mediaDevices
                ? (navigator.mediaDevices as unknown as NotetakerMediaDevicesLike)
                : null;
        this.mediaDevices = options.MediaDevices !== undefined ? options.MediaDevices : defaultDevices;
        this.createAudioContext = options.CreateAudioContext ?? defaultCreateAudioContext;
        this.selectEncoder = options.SelectEncoder ?? (() => SelectOpusPacketEncoder());
        this.nowFn = options.Now ?? (() => new Date());
        this.flushIntervalMs = options.ShardFlushIntervalMs ?? DEFAULT_SHARD_FLUSH_INTERVAL_MS;
        this.onAudioLevel = options.OnAudioLevel;
        this.onShardError = options.OnShardError;
        this.onTabTrackEnded = options.OnTabTrackEnded;
    }

    /** Human-readable reason if tab audio was requested but gracefully degraded to mic-only. */
    public get TabFallbackReason(): string | null {
        return this.tabFallbackReason;
    }

    /** True while capture is actively running (and not paused). */
    public get IsCapturing(): boolean {
        return this.active && !this.paused;
    }

    /** True while capture is paused. */
    public get IsPaused(): boolean {
        return this.paused;
    }

    /** Most recent shard upload failure observed during the current capture run, or `null`. */
    public get LastShardUploadError(): Error | null {
        return this.shardUploadErrors.length > 0
            ? this.shardUploadErrors[this.shardUploadErrors.length - 1]
            : null;
    }

    /**
     * Requests microphone and optional browser tab audio tracks.
     * If `Dispose()` runs concurrently while permissions are pending, acquired tracks are
     * stopped immediately and an error is thrown so no hardware tracks leak.
     */
    public async RequestTracks(options: {
        CaptureMic: boolean;
        CaptureTabAudio: boolean;
    }): Promise<{ MicAvailable: boolean; TabAudioAvailable: boolean }> {
        this.releaseStreamsOnly();
        this.tabFallbackReason = null;
        const generation = this.setupGeneration;

        if (!this.mediaDevices) {
            throw new Error('Browser media capture (navigator.mediaDevices) is unavailable in this environment.');
        }

        let micStream: MediaStream | null = null;
        let tabStream: MediaStream | null = null;

        try {
            if (options.CaptureMic) {
                micStream = await this.mediaDevices.getUserMedia({
                    audio: {
                        echoCancellation: true,
                        noiseSuppression: true,
                        autoGainControl: true,
                    },
                    video: false,
                });
                if (generation !== this.setupGeneration) {
                    throw new Error('Media capture was cancelled while requesting microphone access.');
                }
            }

            if (options.CaptureTabAudio) {
                tabStream = await this.tryAcquireTabAudioTrack(generation);
                if (generation !== this.setupGeneration) {
                    throw new Error('Media capture was cancelled while requesting tab audio access.');
                }
            }
        } catch (error) {
            stopMediaStreamTracks(micStream);
            stopMediaStreamTracks(tabStream);
            throw error;
        }

        this.micStream = micStream;
        this.tabStream = tabStream;

        return {
            MicAvailable: Boolean(this.micStream && this.micStream.getAudioTracks().length > 0),
            TabAudioAvailable: Boolean(this.tabStream && this.tabStream.getAudioTracks().length > 0),
        };
    }

    /** Starts per-track PCM capture, Opus encoding, and periodic `MJOPUS1` shard emission. */
    public async Start(onShard: NotetakerShardEmitCallback): Promise<void> {
        if (this.active) {
            return;
        }
        if (!this.micStream && !this.tabStream) {
            throw new Error('No audio tracks available. Call RequestTracks() before Start().');
        }

        const generation = this.setupGeneration;
        this.onShardCallback = onShard;
        this.shardUploadErrors = [];
        this.inFlightUpload = Promise.resolve();
        this.paused = false;
        this.active = true;
        this.pipelines = [];

        try {
            if (this.micStream && this.micStream.getAudioTracks().length > 0) {
                const micPipeline = await this.buildTrackPipeline('Mic', this.micStream, generation);
                this.pipelines.push(micPipeline);
            }
            if (this.tabStream && this.tabStream.getAudioTracks().length > 0) {
                const tabPipeline = await this.buildTrackPipeline('System', this.tabStream, generation);
                this.pipelines.push(tabPipeline);
            }
            if (generation !== this.setupGeneration) {
                throw new Error('Media capture was disposed while starting audio pipelines.');
            }
            if (this.pipelines.length === 0) {
                throw new Error('No usable audio track pipelines could be initialized.');
            }
            this.flushTimer = setInterval(() => {
                this.scheduleFlush();
            }, this.flushIntervalMs);
        } catch (error) {
            await this.cleanupAll();
            throw error;
        }
    }

    public async Pause(): Promise<void> {
        this.paused = true;
        this.emitAudioLevels(0, 0);
    }

    public async Resume(): Promise<void> {
        this.paused = false;
    }

    /**
     * Stops capture, flushes encoders, seals and uploads all final tail shards, and releases
     * every `MediaStreamTrack`, `AudioNode`, `AudioContext`, and timer.
     *
     * Throws if any recording shard failed to upload (including during the terminal flush)
     * so callers never finalize and purge incomplete audio.
     */
    public async Stop(): Promise<void> {
        if (!this.active && this.pipelines.length === 0 && !this.micStream && !this.tabStream) {
            return;
        }
        this.active = false;
        this.paused = false;
        if (this.flushTimer !== null) {
            clearInterval(this.flushTimer);
            this.flushTimer = null;
        }

        let failedErrors: Error[] = [];
        try {
            // Disconnect capture nodes and stop EVERY MediaStreamTrack (mic + browser tab/display)
            // synchronously BEFORE flushing encoders or awaiting in-flight network shard uploads.
            // Encoders already hold all captured PCM frames once nodes disconnect, so Chrome's
            // "Sharing this tab" banner and mic indicator clear immediately (<10 ms) even if
            // shard uploads take time or fail.
            this.disconnectAudioNodesOnly();
            this.releaseStreamsOnly();
            this.emitAudioLevels(0, 0);

            for (const pipeline of this.pipelines) {
                await pipeline.Encoder.Flush();
                pipeline.Encoder.Close();
            }
            this.scheduleFlush();
            await this.inFlightUpload;
            failedErrors = [...this.shardUploadErrors];
        } finally {
            await this.cleanupAll();
        }

        if (failedErrors.length > 0) {
            const lastError = failedErrors[failedErrors.length - 1];
            throw new Error(
                `Failed to upload ${failedErrors.length} recording shard(s): ${lastError.message}`,
            );
        }
    }

    /** Immediately tears down streams, audio contexts, and timers without flushing remaining shards. */
    public async Dispose(): Promise<void> {
        this.active = false;
        this.paused = false;
        await this.cleanupAll();
    }

    /**
     * Creates a non-invasive dual-track realtime audio tap (`INotetakerAudioTap`) attached to this
     * media host's live `Mic` (`user`) and `System` (`remote`) pipelines.
     *
     * Leaves Notetaker's `MJOPUS1` recording shards untouched, avoids duplicate `getUserMedia` calls,
     * mixes streams lazily on demand for WebRTC drivers, and detaches cleanly on `tap.Dispose()`
     * without interrupting active recording.
     */
    public CreateRealtimeAudioTap(): BrowserNotetakerAudioTap {
        const tap = new BrowserNotetakerAudioTap({
            GetMicStream: () => this.micStream,
            GetTabStream: () => this.tabStream,
            CreateMixerAudioContext: () => this.createAudioContext(false),
            NowMs: () => this.nowFn().getTime(),
            DetachTap: (target) => {
                this.realtimeTaps.delete(target);
            },
        });
        this.realtimeTaps.add(tap);
        return tap;
    }

    private async tryAcquireTabAudioTrack(generation: number): Promise<MediaStream | null> {
        if (!this.mediaDevices || typeof this.mediaDevices.getDisplayMedia !== 'function') {
            this.tabFallbackReason = 'Browser tab audio capture is not supported in this browser; recording microphone only.';
            return null;
        }
        try {
            // Browsers require requesting video alongside audio for getDisplayMedia tab-audio pickers.
            const displayStream = await this.mediaDevices.getDisplayMedia({
                audio: true,
                video: true,
            });
            if (generation !== this.setupGeneration) {
                stopMediaStreamTracks(displayStream);
                return null;
            }
            // Stop unneeded video tracks immediately so we capture audio only.
            for (const videoTrack of displayStream.getVideoTracks()) {
                videoTrack.stop();
                displayStream.removeTrack(videoTrack);
            }
            const audioTracks = displayStream.getAudioTracks();
            if (audioTracks.length === 0) {
                stopMediaStreamTracks(displayStream);
                this.tabFallbackReason = 'No tab audio track was shared (enable "Share tab audio"); recording microphone only.';
                return null;
            }
            for (const audioTrack of audioTracks) {
                audioTrack.addEventListener('ended', () => {
                    this.handleTabAudioTrackEnded();
                });
            }
            return displayStream;
        } catch {
            this.tabFallbackReason = 'Tab audio permission was declined or cancelled; recording microphone only.';
            return null;
        }
    }

    private handleTabAudioTrackEnded(): void {
        if (!this.active) {
            return;
        }
        const systemPipeline = this.pipelines.find((p) => p.Track === 'System');
        if (systemPipeline) {
            systemPipeline.LastLevel = 0;
        }
        this.emitCurrentLevels();
        for (const tap of [...this.realtimeTaps]) {
            tap.NotifyTrackEnded('System');
        }
        this.onTabTrackEnded?.();
    }

    /**
     * Builds one track pipeline, retrying once at the device sample rate (with `LinearResampler`)
     * if a forced-48 kHz `AudioContext` rejects `createMediaStreamSource` (e.g. Firefox).
     */
    private async buildTrackPipeline(
        track: NotetakerCaptureTrack,
        stream: MediaStream,
        generation: number,
    ): Promise<TrackPipeline> {
        const attempt = await this.tryBuildTrackPipeline(track, stream, true, generation);
        if (attempt.Status === 'ok') {
            return attempt.Pipeline;
        }
        const retry = await this.tryBuildTrackPipeline(track, stream, false, generation);
        if (retry.Status === 'ok') {
            return retry.Pipeline;
        }
        throw retry.Error;
    }

    private async tryBuildTrackPipeline(
        track: NotetakerCaptureTrack,
        stream: MediaStream,
        prefer48k: boolean,
        generation: number,
    ): Promise<{ Status: 'ok'; Pipeline: TrackPipeline } | { Status: 'source-rejected'; Error: Error }> {
        const audioContext = this.createAudioContext(prefer48k);
        const forced48k = prefer48k && audioContext.sampleRate === RECORDING_SAMPLE_RATE;
        let encoder: IOpusPacketEncoder | null = null;
        let sourceNode: MediaStreamAudioSourceNode | null = null;
        let processorNode: AudioWorkletNode | ScriptProcessorNode | null = null;

        const releasePartial = async (): Promise<void> => {
            safeDisconnect(sourceNode);
            if (processorNode) {
                if ('port' in processorNode) {
                    processorNode.port.onmessage = null;
                } else {
                    processorNode.onaudioprocess = null;
                }
                safeDisconnect(processorNode);
            }
            encoder?.Close();
            await audioContext.close().catch(() => undefined);
        };

        try {
            if (audioContext.state === 'suspended') {
                await audioContext.resume();
            }
            if (generation !== this.setupGeneration) {
                throw new Error('Media capture was disposed while resuming AudioContext.');
            }

            const destination = audioContext.createMediaStreamDestination();
            encoder = await this.selectEncoder();
            if (generation !== this.setupGeneration) {
                throw new Error('Media capture was disposed while initializing Opus encoder.');
            }

            try {
                sourceNode = audioContext.createMediaStreamSource(stream);
            } catch (sourceErr) {
                await releasePartial();
                const err = sourceErr instanceof Error ? sourceErr : new Error(String(sourceErr));
                if (forced48k) {
                    return { Status: 'source-rejected', Error: err };
                }
                throw err;
            }

            const resampler =
                audioContext.sampleRate === RECORDING_SAMPLE_RATE
                    ? null
                    : new LinearResampler(audioContext.sampleRate, RECORDING_SAMPLE_RATE);

            let pipelineRef: TrackPipeline | null = null;
            processorNode = await this.createCaptureNode(audioContext, destination, (frame) => {
                if (pipelineRef) {
                    this.handleCapturedFrame(pipelineRef, frame);
                }
            });
            if (generation !== this.setupGeneration) {
                throw new Error('Media capture was disposed while loading audio capture node.');
            }

            sourceNode.connect(processorNode);
            const pipeline: TrackPipeline = {
                Track: track,
                Stream: stream,
                AudioContext: audioContext,
                SourceNode: sourceNode,
                ProcessorNode: processorNode,
                DestinationNode: destination,
                Resampler: resampler,
                Encoder: encoder,
                Accumulator: new ChannelShardAccumulator(),
                CapturedSamples: 0,
                LastLevel: 0,
            };
            pipelineRef = pipeline;
            return { Status: 'ok', Pipeline: pipeline };
        } catch (error) {
            await releasePartial();
            throw error;
        }
    }

    private async createCaptureNode(
        audioContext: AudioContext,
        destination: MediaStreamAudioDestinationNode,
        onFrame: (frame: Float32Array) => void,
    ): Promise<AudioWorkletNode | ScriptProcessorNode> {
        const worklet = await this.tryCreateWorkletNode(audioContext, destination, onFrame);
        if (worklet) {
            return worklet;
        }
        if (typeof audioContext.createScriptProcessor !== 'function') {
            throw new Error('Browser does not support AudioWorklet or ScriptProcessor audio capture.');
        }
        const scriptNode = audioContext.createScriptProcessor(
            SCRIPT_PROCESSOR_BUFFER_SIZE,
            SCRIPT_PROCESSOR_INPUT_CHANNELS,
            1,
        );
        scriptNode.onaudioprocess = (event: AudioProcessingEvent) => {
            onFrame(MixAudioBufferToMono(event.inputBuffer));
        };
        scriptNode.connect(destination);
        return scriptNode;
    }

    private async tryCreateWorkletNode(
        audioContext: AudioContext,
        destination: MediaStreamAudioDestinationNode,
        onFrame: (frame: Float32Array) => void,
    ): Promise<AudioWorkletNode | null> {
        if (!audioContext.audioWorklet || typeof AudioWorkletNode === 'undefined' || typeof Blob === 'undefined') {
            return null;
        }
        try {
            const moduleUrl = URL.createObjectURL(
                new Blob([PCM_WORKLET_PROCESSOR_SOURCE], { type: 'application/javascript' }),
            );
            try {
                await audioContext.audioWorklet.addModule(moduleUrl);
            } finally {
                URL.revokeObjectURL(moduleUrl);
            }
            const node = new AudioWorkletNode(audioContext, 'mj-notetaker-pcm-capture', {
                numberOfInputs: 1,
                numberOfOutputs: 1,
            });
            node.port.onmessage = (event: MessageEvent<Float32Array>) => onFrame(event.data);
            node.connect(destination);
            return node;
        } catch {
            return null;
        }
    }

    private handleCapturedFrame(pipeline: TrackPipeline, frame: Float32Array): void {
        if (!this.active || this.paused || frame.length === 0) {
            return;
        }
        pipeline.LastLevel = computeNormalizedRms(frame);
        this.emitCurrentLevels();

        if (this.realtimeTaps.size > 0) {
            const sourceRate = pipeline.AudioContext.sampleRate;
            for (const tap of [...this.realtimeTaps]) {
                tap.PushCapturedFrame(pipeline.Track, frame, sourceRate);
            }
        }

        const samples48k = pipeline.Resampler ? pipeline.Resampler.Process(frame) : frame.slice(0);
        if (samples48k.length === 0) {
            return;
        }
        pipeline.Encoder.Encode(samples48k);
        pipeline.CapturedSamples += samples48k.length;
    }

    private emitCurrentLevels(): void {
        const mic = this.pipelines.find((p) => p.Track === 'Mic')?.LastLevel ?? 0;
        const sys = this.pipelines.find((p) => p.Track === 'System')?.LastLevel ?? 0;
        this.emitAudioLevels(mic, sys);
    }

    private emitAudioLevels(micLevel: number, systemLevel: number): void {
        this.onAudioLevel?.({
            MicLevel: micLevel,
            SystemLevel: systemLevel,
            CombinedLevel: Math.max(micLevel, systemLevel),
        });
    }

    private scheduleFlush(): void {
        const callback = this.onShardCallback;
        if (!callback) {
            return;
        }
        const pendingUploads: Array<{ Track: NotetakerCaptureTrack; Bytes: Uint8Array; RecordedAt: Date }> = [];
        const timestamp = this.nowFn();

        for (const pipeline of this.pipelines) {
            const packets = pipeline.Encoder.TakePackets();
            if (packets.length > 0) {
                const sealed = pipeline.Accumulator.Append(packets);
                for (const bytes of sealed) {
                    pendingUploads.push({ Track: pipeline.Track, Bytes: bytes, RecordedAt: timestamp });
                }
            }
            // Seal the pending packets each flush tick so shards stream continuously every ~5s.
            const tail = pipeline.Accumulator.SealTail();
            if (tail) {
                pendingUploads.push({ Track: pipeline.Track, Bytes: tail, RecordedAt: timestamp });
            }
        }

        if (pendingUploads.length === 0) {
            return;
        }

        this.inFlightUpload = this.inFlightUpload.then(async () => {
            for (const item of pendingUploads) {
                try {
                    await callback(item.Track, item.Bytes, item.RecordedAt);
                } catch (error) {
                    const normalized = error instanceof Error ? error : new Error(String(error));
                    this.shardUploadErrors.push(normalized);
                    this.onShardError?.(normalized);
                }
            }
        });
    }

    private disconnectAudioNodesOnly(): void {
        for (const pipeline of this.pipelines) {
            safeDisconnect(pipeline.SourceNode);
            if ('port' in pipeline.ProcessorNode) {
                pipeline.ProcessorNode.port.onmessage = null;
            } else {
                pipeline.ProcessorNode.onaudioprocess = null;
            }
            safeDisconnect(pipeline.ProcessorNode);
        }
    }

    private releaseStreamsOnly(): void {
        const streams = new Set<MediaStream>();
        if (this.micStream) {
            streams.add(this.micStream);
        }
        if (this.tabStream) {
            streams.add(this.tabStream);
        }
        for (const pipeline of this.pipelines) {
            if (pipeline.Stream) {
                streams.add(pipeline.Stream);
                pipeline.Stream = null;
            }
        }
        this.micStream = null;
        this.tabStream = null;
        for (const stream of streams) {
            stopMediaStreamTracks(stream);
        }
    }

    private async cleanupAll(): Promise<void> {
        this.active = false;
        this.paused = false;
        this.setupGeneration += 1;
        if (this.flushTimer !== null) {
            clearInterval(this.flushTimer);
            this.flushTimer = null;
        }
        this.disconnectAudioNodesOnly();
        this.releaseStreamsOnly();
        const closePromises: Promise<void>[] = [];
        for (const pipeline of this.pipelines) {
            pipeline.Encoder.Close();
            closePromises.push(pipeline.AudioContext.close().catch(() => undefined));
        }
        this.pipelines = [];
        this.onShardCallback = null;
        for (const tap of [...this.realtimeTaps]) {
            tap.Dispose();
        }
        this.realtimeTaps.clear();
        this.emitAudioLevels(0, 0);
        await Promise.all(closePromises);
    }
}
