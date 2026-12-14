/**
 * @fileoverview Shared external audio tap contract (`INotetakerAudioTap`) allowing a host (such as
 * a desktop meeting notetaker or browser tab-capture pipeline) to feed combined mic + remote-call
 * audio and speaker-activity telemetry into {@link RealtimeSessionRuntime} without the runtime
 * acquiring a competing microphone lock.
 *
 * Framework-free and DOM-free: importable in plain Node tests.
 *
 * @module @memberjunction/realtime-runtime
 */

/** Identifies which side of a call is speaking in external tap audio/activity telemetry. */
export type NotetakerSpeakerRole = 'user' | 'remote' | 'unknown';

/** One PCM-16 audio frame emitted by an external audio tap (e.g. desktop IPC or Web Audio worklet). */
export interface NotetakerAudioFrameEvent {
    /** Signed 16-bit little-endian mono PCM samples. */
    Pcm16: Int16Array;
    /** Sample rate in Hz (e.g. `16000` or `24000`). */
    SampleRate: number;
    /** Best-effort speaker channel attribution for this frame. */
    SpeakerRole: NotetakerSpeakerRole;
    /** Monotonic or epoch timestamp in milliseconds when the frame was captured. */
    TimestampMs: number;
}

/** Speaker-activity transition emitted by an external audio tap (mic vs remote-loopback VAD). */
export interface NotetakerSpeakerActivityEvent {
    /** Which side of the call changed activity (`'user'` = local mic, `'remote'` = system/tab loopback). */
    SpeakerRole: NotetakerSpeakerRole;
    /** Optional human-readable speaker label (e.g. meeting participant name when known). */
    SpeakerLabel?: string;
    /** `true` when speech started on this channel; `false` when speech ended. */
    Active: boolean;
    /** Timestamp in milliseconds when the transition was observed. */
    TimestampMs: number;
}

/** Snapshot of the currently active speaker reported by an external audio tap. */
export interface NotetakerActiveSpeaker {
    /** Active speaker role (`'user'`, `'remote'`, or `'unknown'`). */
    Role: NotetakerSpeakerRole;
    /** Optional display label for the speaker. */
    Label?: string;
}

/**
 * External audio input seam for {@link RealtimeSessionRuntime}.
 *
 * When supplied via `RealtimeSessionStartOptions.ExternalAudioTap`, the runtime:
 * 1. Skips `openMicrophone()` (never acquires a duplicate microphone lock).
 * 2. Feeds the combined stream from {@link GetCombinedMediaStream} to WebRTC drivers, OR streams
 *    PCM frames from {@link SubscribePcmFrames} via `BaseRealtimeClient.SendExternalAudioPcm` when
 *    no `MediaStream` is available (e.g. Electron IPC / headless Node capture).
 * 3. Subscribes to {@link SubscribeSpeakerActivity} to track active speaker transitions and emit
 *    debounced `[speaker-turn]` context notes so the realtime model distinguishes local vs remote
 *    call participants.
 * 4. Unsubscribes cleanly on teardown without stopping tracks owned by the external tap.
 */
export interface INotetakerAudioTap {
    /** Stable identifier for this audio source (e.g. `'notetaker-desktop-v1'`). */
    readonly SourceId: string;
    /**
     * Returns a combined `MediaStream` (local mic + remote loopback mixed) when available in a
     * browser/WebRTC host, or `null` when audio is delivered purely as PCM frames via
     * {@link SubscribePcmFrames}.
     */
    GetCombinedMediaStream(): MediaStream | null;
    /**
     * Subscribes to raw PCM-16 audio frames. Returns an idempotent unsubscribe callback.
     */
    SubscribePcmFrames(listener: (frame: NotetakerAudioFrameEvent) => void): () => void;
    /**
     * Subscribes to speaker-activity transitions (`user` vs `remote`). Returns an idempotent
     * unsubscribe callback.
     */
    SubscribeSpeakerActivity(listener: (event: NotetakerSpeakerActivityEvent) => void): () => void;
    /**
     * Returns the currently active speaker, or `null` when silence / unknown.
     */
    GetActiveSpeaker(): NotetakerActiveSpeaker | null;
    /** Optional cleanup hook when the host delegates tap lifecycle management. */
    Dispose?(): void;
}

/**
 * Creates an empty, trackless `MediaStream` placeholder for PCM-only external taps where
 * `tap.GetCombinedMediaStream()` returns `null`. Uses the native `MediaStream` constructor when
 * present in browser environments, and falls back to a minimal trackless stream object in Node
 * test environments where `MediaStream` is not defined globally.
 */
export function CreateSilentFallbackMediaStream(): MediaStream {
    if (typeof MediaStream === 'function') {
        return new MediaStream();
    }
    const stub = {
        active: false,
        id: 'external-audio-tap-pcm-only',
        getAudioTracks: () => [] as MediaStreamTrack[],
        getVideoTracks: () => [] as MediaStreamTrack[],
        getTracks: () => [] as MediaStreamTrack[],
        getTrackById: () => null,
        addTrack: () => undefined,
        removeTrack: () => undefined,
        clone: () => stub,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
        onaddtrack: null,
        onremovetrack: null,
    };
    return stub as MediaStream;
}
