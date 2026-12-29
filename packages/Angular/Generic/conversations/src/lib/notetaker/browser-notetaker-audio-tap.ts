import type {
    INotetakerAudioTap,
    NotetakerActiveSpeaker,
    NotetakerAudioFrameEvent,
    NotetakerSpeakerActivityEvent,
    NotetakerSpeakerRole,
} from '@memberjunction/realtime-runtime';
import { LinearResampler } from '../services/recording/linear-resampler';

/** Target sample rate (Hz) for PCM16 frames emitted by {@link BrowserNotetakerAudioTap}. */
export const REALTIME_AUDIO_TAP_SAMPLE_RATE = 16_000; // 16 kHz mono signed PCM16 rate expected by realtime STT/audio tap consumers

/** Raw Float32 RMS threshold above which a track is treated as carrying active speech. */
export const NOTETAKER_VAD_RMS_THRESHOLD = 0.025; // ~-32 dBFS floor separating conversational speech from ambient room noise

/** Minimum continuous duration (ms) above threshold before declaring speech onset. */
export const NOTETAKER_VAD_ONSET_MS = 180; // rejects transient clicks, keystrokes, and mic pops while preserving natural turn starts

/** Duration (ms) speech remains active after RMS falls below threshold. */
export const NOTETAKER_VAD_HANGOVER_MS = 800; // bridges brief inter-word pauses without chopping a speaker's turn

/** Aggregate dual-track speaker state computed across local mic (`user`) and system/tab (`remote`). */
export type BrowserNotetakerActiveSpeakerState = 'user' | 'remote' | 'both' | 'silence';

/** Minimal host contract supplied by {@link BrowserNotetakerMediaHost} to each live audio tap. */
export interface BrowserNotetakerAudioTapHost {
    GetMicStream(): MediaStream | null;
    GetTabStream(): MediaStream | null;
    CreateMixerAudioContext(): AudioContext;
    NowMs(): number;
    DetachTap(tap: BrowserNotetakerAudioTap): void;
}

interface TrackVadState {
    Speaking: boolean;
    OnsetStartMs: number | null;
    LastAboveMs: number | null;
}

/** Computes raw (un-gained) Root Mean Square energy in `[0, 1]` for a mono Float32 PCM buffer. */
export function ComputeRawRms(samples: Float32Array): number {
    if (samples.length === 0) {
        return 0;
    }
    let sumSq = 0;
    for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        sumSq += s * s;
    }
    return Math.min(1, Math.sqrt(sumSq / samples.length));
}

/** Converts mono Float32 PCM samples in `[-1, 1]` into signed 16-bit little-endian PCM16. */
export function ConvertFloat32ToPcm16(samples: Float32Array): Int16Array {
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
        const clamped = Math.max(-1, Math.min(1, samples[i]));
        out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    }
    return out;
}

/**
 * Dual-track RMS Voice Activity Detector with onset and hangover hysteresis.
 * Tracks `'user'` (local mic) and `'remote'` (system/tab) independently and derives
 * the aggregate {@link BrowserNotetakerActiveSpeakerState} (`'user' | 'remote' | 'both' | 'silence'`).
 */
export class DualTrackSpeakerVad {
    private readonly userState: TrackVadState = { Speaking: false, OnsetStartMs: null, LastAboveMs: null };
    private readonly remoteState: TrackVadState = { Speaking: false, OnsetStartMs: null, LastAboveMs: null };
    private lastActivatedRole: 'user' | 'remote' | null = null;

    constructor(
        private readonly rmsThreshold: number = NOTETAKER_VAD_RMS_THRESHOLD,
        private readonly onsetMs: number = NOTETAKER_VAD_ONSET_MS,
        private readonly hangoverMs: number = NOTETAKER_VAD_HANGOVER_MS,
    ) {}

    /** Aggregate dual-track speaker state (`'user' | 'remote' | 'both' | 'silence'`). */
    public get ActiveSpeakerState(): BrowserNotetakerActiveSpeakerState {
        if (this.userState.Speaking && this.remoteState.Speaking) {
            return 'both';
        }
        if (this.userState.Speaking) {
            return 'user';
        }
        if (this.remoteState.Speaking) {
            return 'remote';
        }
        return 'silence';
    }

    /** Primary active speaker snapshot compatible with {@link INotetakerAudioTap.GetActiveSpeaker}. */
    public GetActiveSpeaker(): NotetakerActiveSpeaker | null {
        const state = this.ActiveSpeakerState;
        if (state === 'silence') {
            return null;
        }
        if (state === 'user') {
            return { Role: 'user', Label: 'You' };
        }
        if (state === 'remote') {
            return { Role: 'remote', Label: 'Remote Participant' };
        }
        const role = this.lastActivatedRole ?? 'user';
        return { Role: role, Label: role === 'user' ? 'You' : 'Remote Participant' };
    }

    /**
     * Feeds one raw RMS level observation for a speaker role and returns any speaker-activity
     * transition event produced by onset or hangover expiration.
     */
    public Observe(
        role: 'user' | 'remote',
        rmsLevel: number,
        timestampMs: number,
    ): NotetakerSpeakerActivityEvent | null {
        const state = role === 'user' ? this.userState : this.remoteState;
        const label = role === 'user' ? 'You' : 'Remote Participant';

        if (rmsLevel > this.rmsThreshold) {
            state.LastAboveMs = timestampMs;
            if (state.OnsetStartMs === null) {
                state.OnsetStartMs = timestampMs;
            }
            if (!state.Speaking && timestampMs - state.OnsetStartMs >= this.onsetMs) {
                state.Speaking = true;
                this.lastActivatedRole = role;
                return { SpeakerRole: role, SpeakerLabel: label, Active: true, TimestampMs: timestampMs };
            }
            return null;
        }

        if (!state.Speaking) {
            state.OnsetStartMs = null;
            return null;
        }

        if (state.LastAboveMs !== null && timestampMs - state.LastAboveMs >= this.hangoverMs) {
            state.Speaking = false;
            state.OnsetStartMs = null;
            state.LastAboveMs = null;
            return { SpeakerRole: role, SpeakerLabel: label, Active: false, TimestampMs: timestampMs };
        }
        return null;
    }

    /** Immediately clears speech state for one track (e.g. when user mutes mic or tab audio ends). */
    public ForceInactive(role: 'user' | 'remote', timestampMs: number): NotetakerSpeakerActivityEvent | null {
        const state = role === 'user' ? this.userState : this.remoteState;
        const wasSpeaking = state.Speaking;
        state.Speaking = false;
        state.OnsetStartMs = null;
        state.LastAboveMs = null;
        if (!wasSpeaking) {
            return null;
        }
        const label = role === 'user' ? 'You' : 'Remote Participant';
        return { SpeakerRole: role, SpeakerLabel: label, Active: false, TimestampMs: timestampMs };
    }
}

interface MixerGraph {
    Context: AudioContext;
    Destination: MediaStreamAudioDestinationNode;
    MicSource: MediaStreamAudioSourceNode | null;
    MicGain: GainNode | null;
    TabSource: MediaStreamAudioSourceNode | null;
    MicStreamRef: MediaStream | null;
    TabStreamRef: MediaStream | null;
}

function safeDisconnectAudioNode(node: AudioNode | null): void {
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
 * Dual-track browser audio tap implementing {@link INotetakerAudioTap} on top of
 * {@link BrowserNotetakerMediaHost}.
 *
 * - Re-emits captured audio as 16 kHz mono signed PCM16 tagged `'user'` (Mic) vs `'remote'` (System)
 *   without mutating or cross-contaminating Notetaker's `MJOPUS1` recording shards.
 * - Mixes `micStream` + `tabStream` into a single Web Audio `MediaStreamAudioDestinationNode` for
 *   WebRTC drivers on demand, with zero duplicate `getUserMedia` calls.
 * - Runs dual-track RMS VAD with onset/hangover hysteresis (`DualTrackSpeakerVad`).
 * - `Dispose()` detaches listeners and closes only its own mixer graph without interrupting recording.
 */
export class BrowserNotetakerAudioTap implements INotetakerAudioTap {
    public readonly SourceId = 'notetaker-browser-v1';

    private readonly pcmListeners = new Set<(frame: NotetakerAudioFrameEvent) => void>();
    private readonly speakerListeners = new Set<(event: NotetakerSpeakerActivityEvent) => void>();
    private readonly activeStateListeners = new Set<(state: BrowserNotetakerActiveSpeakerState) => void>();
    private readonly resamplers = new Map<string, LinearResampler>();
    private readonly vad = new DualTrackSpeakerVad();

    private mixer: MixerGraph | null = null;
    private userMicMuted = false;
    private disposed = false;
    private lastEmittedAggregate: BrowserNotetakerActiveSpeakerState = 'silence';

    constructor(private readonly host: BrowserNotetakerAudioTapHost) {}

    /** True once {@link Dispose} has been called. */
    public get IsDisposed(): boolean {
        return this.disposed;
    }

    /** Current aggregate dual-track speaker state (`'user' | 'remote' | 'both' | 'silence'`). */
    public get ActiveSpeakerState(): BrowserNotetakerActiveSpeakerState {
        return this.vad.ActiveSpeakerState;
    }

    /**
     * Returns a combined WebRTC-ready `MediaStream` mixing active mic + tab streams through
     * a single Web Audio `MediaStreamAudioDestinationNode`, or `null` if no tracks are live.
     */
    public GetCombinedMediaStream(): MediaStream | null {
        if (this.disposed) {
            return null;
        }
        const micStream = this.host.GetMicStream();
        const tabStream = this.host.GetTabStream();
        const hasMic = Boolean(micStream && micStream.getAudioTracks().length > 0);
        const hasTab = Boolean(tabStream && tabStream.getAudioTracks().length > 0);
        if (!hasMic && !hasTab) {
            return null;
        }

        if (
            this.mixer &&
            this.mixer.MicStreamRef === (hasMic ? micStream : null) &&
            this.mixer.TabStreamRef === (hasTab ? tabStream : null)
        ) {
            return this.mixer.Destination.stream ?? null;
        }

        this.teardownMixer();
        const graph = this.buildMixerGraph(hasMic ? micStream : null, hasTab ? tabStream : null);
        this.mixer = graph;
        return graph?.Destination.stream ?? null;
    }

    /** Subscribes to 16 kHz mono PCM16 frames tagged `'user'` (Mic) vs `'remote'` (System). */
    public SubscribePcmFrames(listener: (frame: NotetakerAudioFrameEvent) => void): () => void {
        if (this.disposed) {
            return () => undefined;
        }
        this.pcmListeners.add(listener);
        return () => {
            this.pcmListeners.delete(listener);
        };
    }

    /** Subscribes to hysteresis-smoothed speaker-activity transitions (`'user'` / `'remote'`). */
    public SubscribeSpeakerActivity(listener: (event: NotetakerSpeakerActivityEvent) => void): () => void {
        if (this.disposed) {
            return () => undefined;
        }
        this.speakerListeners.add(listener);
        return () => {
            this.speakerListeners.delete(listener);
        };
    }

    /** Subscribes to aggregate dual-track state changes (`'user' | 'remote' | 'both' | 'silence'`). */
    public SubscribeActiveSpeakerState(
        listener: (state: BrowserNotetakerActiveSpeakerState) => void,
    ): () => void {
        if (this.disposed) {
            return () => undefined;
        }
        this.activeStateListeners.add(listener);
        return () => {
            this.activeStateListeners.delete(listener);
        };
    }

    /** Returns the active speaker snapshot for {@link INotetakerAudioTap}. */
    public GetActiveSpeaker(): NotetakerActiveSpeaker | null {
        return this.disposed ? null : this.vad.GetActiveSpeaker();
    }

    /**
     * Mutes or unmutes the local microphone feed sent to the Live Call Agent without affecting
     * Notetaker's separate recording shards.
     */
    public SetUserMicMuted(muted: boolean): void {
        this.userMicMuted = muted;
        if (this.mixer?.MicGain) {
            this.mixer.MicGain.gain.value = muted ? 0 : 1;
        }
        if (muted && !this.disposed) {
            const event = this.vad.ForceInactive('user', this.host.NowMs());
            if (event) {
                this.emitSpeakerTransition(event);
            }
        }
    }

    /**
     * Internal hook invoked by {@link BrowserNotetakerMediaHost} for each captured mono Float32 frame.
     * Never mutates `frame`, preserving full isolation from `MJOPUS1` shard encoding.
     */
    public PushCapturedFrame(track: 'Mic' | 'System', frame: Float32Array, sourceSampleRate: number): void {
        if (this.disposed || frame.length === 0) {
            return;
        }
        const role: 'user' | 'remote' = track === 'Mic' ? 'user' : 'remote';
        if (role === 'user' && this.userMicMuted) {
            return;
        }

        const timestampMs = this.host.NowMs();
        const rawRms = ComputeRawRms(frame);
        const vadEvent = this.vad.Observe(role, rawRms, timestampMs);
        if (vadEvent) {
            this.emitSpeakerTransition(vadEvent);
        }

        if (this.pcmListeners.size === 0) {
            return;
        }

        const resampled = this.resampleTo16k(role, frame, sourceSampleRate);
        if (resampled.length === 0) {
            return;
        }
        const pcm16 = ConvertFloat32ToPcm16(resampled);
        const event: NotetakerAudioFrameEvent = {
            Pcm16: pcm16,
            SampleRate: REALTIME_AUDIO_TAP_SAMPLE_RATE,
            SpeakerRole: role,
            TimestampMs: timestampMs,
        };
        for (const listener of [...this.pcmListeners]) {
            try {
                listener(event);
            } catch {
                // Keep capturing audio even if a subscriber throws.
            }
        }
    }

    /** Internal hook invoked by {@link BrowserNotetakerMediaHost} when tab audio ends mid-recording. */
    public NotifyTrackEnded(track: 'Mic' | 'System'): void {
        if (this.disposed) {
            return;
        }
        const role: 'user' | 'remote' = track === 'Mic' ? 'user' : 'remote';
        const event = this.vad.ForceInactive(role, this.host.NowMs());
        if (event) {
            this.emitSpeakerTransition(event);
        }
        if (track === 'System' && this.mixer?.TabSource) {
            safeDisconnectAudioNode(this.mixer.TabSource);
            this.mixer.TabSource = null;
            this.mixer.TabStreamRef = null;
        }
    }

    /**
     * Detaches all listeners and releases only this tap's mixer audio graph without stopping
     * Notetaker's underlying mic/tab tracks or interrupting recording.
     */
    public Dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.pcmListeners.clear();
        this.speakerListeners.clear();
        this.activeStateListeners.clear();
        this.resamplers.clear();
        this.teardownMixer();
        this.host.DetachTap(this);
    }

    private resampleTo16k(role: 'user' | 'remote', frame: Float32Array, sourceSampleRate: number): Float32Array {
        const safeRate = Number.isInteger(sourceSampleRate) && sourceSampleRate > 0 ? sourceSampleRate : REALTIME_AUDIO_TAP_SAMPLE_RATE;
        if (safeRate === REALTIME_AUDIO_TAP_SAMPLE_RATE) {
            return frame;
        }
        const key = `${role}:${safeRate}`;
        let resampler = this.resamplers.get(key);
        if (!resampler) {
            resampler = new LinearResampler(safeRate, REALTIME_AUDIO_TAP_SAMPLE_RATE);
            this.resamplers.set(key, resampler);
        }
        return resampler.Process(frame);
    }

    private emitSpeakerTransition(event: NotetakerSpeakerActivityEvent): void {
        for (const listener of [...this.speakerListeners]) {
            try {
                listener(event);
            } catch {
                // Isolate subscriber failures from capture pipeline.
            }
        }
        const aggregate = this.vad.ActiveSpeakerState;
        if (aggregate !== this.lastEmittedAggregate) {
            this.lastEmittedAggregate = aggregate;
            for (const listener of [...this.activeStateListeners]) {
                try {
                    listener(aggregate);
                } catch {
                    // Isolate subscriber failures.
                }
            }
        }
    }

    private buildMixerGraph(micStream: MediaStream | null, tabStream: MediaStream | null): MixerGraph | null {
        try {
            const context = this.host.CreateMixerAudioContext();
            const destination = context.createMediaStreamDestination();
            let micSource: MediaStreamAudioSourceNode | null = null;
            let micGain: GainNode | null = null;
            let tabSource: MediaStreamAudioSourceNode | null = null;

            if (micStream) {
                micSource = context.createMediaStreamSource(micStream);
                if (typeof context.createGain === 'function') {
                    micGain = context.createGain();
                    micGain.gain.value = this.userMicMuted ? 0 : 1;
                    micSource.connect(micGain);
                    micGain.connect(destination);
                } else {
                    micSource.connect(destination);
                }
            }
            if (tabStream) {
                tabSource = context.createMediaStreamSource(tabStream);
                tabSource.connect(destination);
            }

            return {
                Context: context,
                Destination: destination,
                MicSource: micSource,
                MicGain: micGain,
                TabSource: tabSource,
                MicStreamRef: micStream,
                TabStreamRef: tabStream,
            };
        } catch {
            return null;
        }
    }

    private teardownMixer(): void {
        const graph = this.mixer;
        this.mixer = null;
        if (!graph) {
            return;
        }
        safeDisconnectAudioNode(graph.MicSource);
        safeDisconnectAudioNode(graph.MicGain);
        safeDisconnectAudioNode(graph.TabSource);
        void graph.Context.close().catch(() => undefined);
    }
}
