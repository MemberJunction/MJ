/**
 * @fileoverview GREEN ROOM MEDIA UTILITIES: framework-agnostic speaker enumeration, WebAudio speaker tone
 * testing (`setSinkId`), iOS audio-context unlock, Screen Wake Lock lifecycle management, and per-user
 * Green Room media preference serialization backed by `UserInfoEngine` (via {@link MediaLayoutSettings}).
 *
 * @module @memberjunction/ai-realtime-client/media
 */

import type { MediaLayoutSettings } from './mediaLayout';
import type { MediaDevice } from './model';

/** `MJ: User Settings` key storing the user's Meet Green Room defaults. */
export const GREEN_ROOM_DEFAULTS_PREF_KEY = 'mj.meet.greenRoom.defaults.v1';

/** Supported camera background effect modes in the Pre-Join Green Room. */
export type GreenRoomBackgroundMode = 'none' | 'blur' | 'image';

/** All valid background effect modes for tolerant preference parsing. */
export const GREEN_ROOM_BACKGROUND_MODES: readonly GreenRoomBackgroundMode[] = ['none', 'blur', 'image'];

/** Persisted Green Room media & effect defaults (stored per user via `UserInfoEngine`). */
export interface GreenRoomMediaDefaults {
    /** Whether the microphone starts unmuted on join. */
    MicrophoneOn: boolean;
    /** Whether the camera starts enabled on join. */
    CameraOn: boolean;
    /** Preferred microphone `deviceId`, or `null` for system default. */
    MicrophoneDeviceID: string | null;
    /** Preferred camera `deviceId`, or `null` for system default. */
    CameraDeviceID: string | null;
    /** Preferred speaker `deviceId`, or `null` for system default. */
    SpeakerDeviceID: string | null;
    /** Selected background effect (`'none'`, `'blur'`, or `'image'`). */
    BackgroundEffect: GreenRoomBackgroundMode;
    /** Selected virtual background image URL when {@link BackgroundEffect} is `'image'`. */
    BackgroundImageUrl: string | null;
    /** Whether microphone noise cancellation (Krisp / RNNoise fallback) starts enabled. */
    NoiseFilterEnabled: boolean;
}

/** Built-in Green Room defaults when the user has not saved preferences yet. */
export const DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS: Readonly<GreenRoomMediaDefaults> = Object.freeze({
    MicrophoneOn: true,
    CameraOn: false,
    MicrophoneDeviceID: null,
    CameraDeviceID: null,
    SpeakerDeviceID: null,
    BackgroundEffect: 'none',
    BackgroundImageUrl: null,
    NoiseFilterEnabled: true,
});

/** Default test tone frequency in Hz (concert A4 chime). */
const DEFAULT_TEST_TONE_FREQ_HZ = 440; // Standard A4 reference pitch for speaker verification tone
/** Default second chime note frequency in Hz (major third C#5). */
const DEFAULT_TEST_TONE_HARMONIC_HZ = 554.37; // C#5 chime interval following A4 for clear dual-tone feedback
/** Default test tone duration in milliseconds. */
const DEFAULT_TEST_TONE_DURATION_MS = 650; // Short 650ms chime so speaker test completes promptly without jarring audio
/** Default test tone output gain (0..1). */
const DEFAULT_TEST_TONE_GAIN = 0.25; // Moderate 25% gain to avoid startling users on headphones

/** Scalar or missing JSON property value used when tolerantly parsing persisted Green Room preferences. */
type GreenRoomJsonField = string | number | boolean | null | undefined;

/** Expected shape of a parsed Green Room defaults JSON object before field-level validation. */
interface RawGreenRoomMediaDefaultsPayload {
    MicrophoneOn?: GreenRoomJsonField;
    CameraOn?: GreenRoomJsonField;
    MicrophoneDeviceID?: GreenRoomJsonField;
    CameraDeviceID?: GreenRoomJsonField;
    SpeakerDeviceID?: GreenRoomJsonField;
    BackgroundEffect?: GreenRoomJsonField;
    BackgroundImageUrl?: GreenRoomJsonField;
    NoiseFilterEnabled?: GreenRoomJsonField;
}

/** Parses serialized Green Room defaults tolerantly, falling back to {@link DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS}. */
export function ParseGreenRoomMediaDefaults(raw: string | null | undefined): GreenRoomMediaDefaults {
    if (!raw) {
        return { ...DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS };
    }
    try {
        const parsed = JSON.parse(raw) as RawGreenRoomMediaDefaultsPayload | GreenRoomJsonField | GreenRoomJsonField[];
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            return { ...DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS };
        }
        return {
            MicrophoneOn: typeof parsed.MicrophoneOn === 'boolean' ? parsed.MicrophoneOn : DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS.MicrophoneOn,
            CameraOn: typeof parsed.CameraOn === 'boolean' ? parsed.CameraOn : DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS.CameraOn,
            MicrophoneDeviceID: normalizeNullableId(parsed.MicrophoneDeviceID),
            CameraDeviceID: normalizeNullableId(parsed.CameraDeviceID),
            SpeakerDeviceID: normalizeNullableId(parsed.SpeakerDeviceID),
            BackgroundEffect: isBackgroundMode(parsed.BackgroundEffect) ? parsed.BackgroundEffect : DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS.BackgroundEffect,
            BackgroundImageUrl: normalizeNullableId(parsed.BackgroundImageUrl),
            NoiseFilterEnabled:
                typeof parsed.NoiseFilterEnabled === 'boolean' ? parsed.NoiseFilterEnabled : DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS.NoiseFilterEnabled,
        };
    } catch {
        return { ...DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS };
    }
}

/** Serializes Green Room defaults to JSON for per-user storage. */
export function SerializeGreenRoomMediaDefaults(defaults: GreenRoomMediaDefaults): string {
    return JSON.stringify({
        MicrophoneOn: defaults.MicrophoneOn,
        CameraOn: defaults.CameraOn,
        MicrophoneDeviceID: defaults.MicrophoneDeviceID,
        CameraDeviceID: defaults.CameraDeviceID,
        SpeakerDeviceID: defaults.SpeakerDeviceID,
        BackgroundEffect: defaults.BackgroundEffect,
        BackgroundImageUrl: defaults.BackgroundImageUrl,
        NoiseFilterEnabled: defaults.NoiseFilterEnabled,
    });
}

/**
 * Per-user Green Room preferences store backed by `UserInfoEngine` ({@link MediaLayoutSettings}).
 * Never reads or writes `window.localStorage` or `window.sessionStorage`.
 */
export class GreenRoomMediaPrefs {
    constructor(
        private readonly store: () => MediaLayoutSettings,
        private readonly prefKey: string = GREEN_ROOM_DEFAULTS_PREF_KEY
    ) {}

    /** Loads saved Green Room defaults, or returns {@link DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS} if unset/unready. */
    public Load(): GreenRoomMediaDefaults {
        try {
            return ParseGreenRoomMediaDefaults(this.store().GetSetting(this.prefKey));
        } catch {
            return { ...DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS };
        }
    }

    /** Merges and persists updated Green Room defaults via `SetSettingDebounced`, returning the merged state. */
    public Save(patch: Partial<GreenRoomMediaDefaults>): GreenRoomMediaDefaults {
        const merged: GreenRoomMediaDefaults = {
            ...this.Load(),
            ...patch,
        };
        try {
            this.store().SetSettingDebounced(this.prefKey, SerializeGreenRoomMediaDefaults(merged));
        } catch {
            // Store not yet loaded or failed to save; keep in-memory state for this session.
        }
        return merged;
    }
}

/** Enumerates audio output (speaker) devices via `navigator.mediaDevices.enumerateDevices()`. */
export async function EnumerateSpeakerDevices(mediaDevices?: Pick<MediaDevices, 'enumerateDevices'> | null): Promise<MediaDevice[]> {
    const provider = mediaDevices === undefined ? (typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined) : mediaDevices;
    if (!provider?.enumerateDevices) {
        return [];
    }
    try {
        const list = await provider.enumerateDevices();
        return list
            .filter((d) => d.kind === 'audiooutput')
            .map((d) => ({
                DeviceID: d.deviceId,
                Kind: 'speaker' as const,
                Label: d.label,
                GroupID: d.groupId,
            }));
    } catch {
        return [];
    }
}

/** Media element shape with optional Chromium `setSinkId` audio output routing API. */
export interface SinkRoutableMediaElement {
    setSinkId?: (sinkId: string) => Promise<void>;
    play?: () => Promise<void>;
    pause?: () => void;
    srcObject?: MediaProvider | null;
}

/** Routes an `HTMLAudioElement` or `HTMLMediaElement` to a specific speaker via `setSinkId` when supported. */
export async function ApplyAudioSinkId(
    element: SinkRoutableMediaElement | null | undefined,
    speakerDeviceId: string | null | undefined
): Promise<boolean> {
    if (!element || typeof element.setSinkId !== 'function' || !speakerDeviceId) {
        return false;
    }
    try {
        await element.setSinkId(speakerDeviceId);
        return true;
    } catch {
        return false;
    }
}

/** Minimal WebAudio `AudioParam` surface used by speaker testing. */
export interface GreenRoomAudioParamLike {
    setValueAtTime(value: number, startTime: number): void;
    exponentialRampToValueAtTime?(value: number, endTime: number): void;
}

/** Minimal WebAudio `AudioNode` surface used by speaker testing and iOS audio unlock. */
export interface GreenRoomAudioNodeLike {
    connect(destination: object): void;
    disconnect?(): void;
}

/** Minimal WebAudio `OscillatorNode` surface used by {@link TestSpeakerTone}. */
export interface GreenRoomOscillatorLike extends GreenRoomAudioNodeLike {
    type: OscillatorType;
    frequency: GreenRoomAudioParamLike;
    start(when?: number): void;
    stop(when?: number): void;
}

/** Minimal WebAudio `GainNode` surface used by {@link TestSpeakerTone}. */
export interface GreenRoomGainLike extends GreenRoomAudioNodeLike {
    gain: GreenRoomAudioParamLike;
}

/** Minimal WebAudio `AudioBufferSourceNode` surface used by {@link UnlockIosAudio}. */
export interface GreenRoomAudioBufferSourceLike extends GreenRoomAudioNodeLike {
    buffer: AudioBuffer | null;
    start(when?: number): void;
}

/** Minimal WebAudio `AudioContext` contract satisfied by browser `AudioContext` and deterministic test doubles. */
export interface GreenRoomAudioContextLike {
    readonly state: AudioContextState;
    readonly currentTime: number;
    readonly destination: object;
    resume?: () => Promise<void>;
    close?: () => Promise<void>;
    createOscillator: () => GreenRoomOscillatorLike;
    createGain: () => GreenRoomGainLike;
    createMediaStreamDestination?: () => { readonly stream: MediaProvider };
    createBuffer?: (numberOfChannels: number, length: number, sampleRate: number) => AudioBuffer;
    createBufferSource?: () => GreenRoomAudioBufferSourceLike;
}

/** Constructor type for `AudioContext` or compatible mock implementations. */
export type GreenRoomAudioContextCtor = new () => GreenRoomAudioContextLike;

/** Dependencies injectable for deterministic testing of {@link TestSpeakerTone}. */
export interface SpeakerTestOptions {
    /** Selected audio output device ID (`setSinkId`), or `null`/`undefined` for system default. */
    SpeakerDeviceId?: string | null;
    /** Base tone frequency in Hz (default 440). */
    FrequencyHz?: number;
    /** Duration in milliseconds (default 650). */
    DurationMs?: number;
    /** Optional `AudioContext` factory override for testing. */
    CreateAudioContext?: () => GreenRoomAudioContextLike;
    /** Optional audio element factory override for testing `setSinkId`. */
    CreateAudioElement?: () => SinkRoutableMediaElement;
}

interface WindowWithAudioContext extends Window {
    AudioContext?: GreenRoomAudioContextCtor;
    webkitAudioContext?: GreenRoomAudioContextCtor;
}

function resolveAudioContextCtor(): GreenRoomAudioContextCtor | undefined {
    if (typeof globalThis !== 'undefined' && typeof globalThis.AudioContext === 'function') {
        return globalThis.AudioContext;
    }
    if (typeof window !== 'undefined') {
        const w = window as WindowWithAudioContext;
        return w.AudioContext ?? w.webkitAudioContext;
    }
    return undefined;
}
/** Result and lifecycle handle for a running speaker test tone. */
export interface SpeakerTestHandle {
    /** True when audio playback started cleanly. */
    Played: boolean;
    /** True when `setSinkId` routed the test tone to the requested speaker device. */
    SinkApplied: boolean;
    /** Stops playback early and disposes WebAudio/element resources. */
    Stop: () => void;
    /** Resolves when the tone finishes naturally or is stopped. */
    Finished: Promise<void>;
}

/**
 * Plays a short WebAudio verification chime routed through the chosen speaker device (`setSinkId` when supported).
 * Automatically tears down oscillators, audio elements, and the temporary `AudioContext` on finish or {@link SpeakerTestHandle.Stop}.
 */
export async function TestSpeakerTone(options: SpeakerTestOptions = {}): Promise<SpeakerTestHandle> {
    let ctx: GreenRoomAudioContextLike;
    if (options.CreateAudioContext) {
        ctx = options.CreateAudioContext();
    } else {
        const AudioCtxCtor = resolveAudioContextCtor();
        if (!AudioCtxCtor) {
            return {
                Played: false,
                SinkApplied: false,
                Stop: () => undefined,
                Finished: Promise.resolve(),
            };
        }
        ctx = new AudioCtxCtor();
    }
    const frequency = options.FrequencyHz ?? DEFAULT_TEST_TONE_FREQ_HZ;
    const durationMs = options.DurationMs ?? DEFAULT_TEST_TONE_DURATION_MS;
    const durationSec = durationMs / 1000;

    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        try {
            await ctx.resume();
        } catch {
            // Continue; caller may still have an unlocked context or fall back.
        }
    }

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    const now = ctx.currentTime;
    osc.frequency.setValueAtTime(frequency, now);
    osc.frequency.setValueAtTime(DEFAULT_TEST_TONE_HARMONIC_HZ, now + durationSec * 0.45);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(DEFAULT_TEST_TONE_GAIN, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, now + durationSec);
    osc.connect(gain);

    let sinkApplied = false;
    let audioEl: SinkRoutableMediaElement | null = null;

    const canRouteViaElement =
        Boolean(options.SpeakerDeviceId) &&
        typeof ctx.createMediaStreamDestination === 'function' &&
        (Boolean(options.CreateAudioElement) || typeof Audio !== 'undefined');

    if (canRouteViaElement) {
        const dest = ctx.createMediaStreamDestination();
        gain.connect(dest);
        audioEl = options.CreateAudioElement ? options.CreateAudioElement() : new Audio();
        audioEl.srcObject = dest.stream;
        sinkApplied = await ApplyAudioSinkId(audioEl, options.SpeakerDeviceId);
        if (typeof audioEl.play === 'function') {
            try {
                await audioEl.play();
            } catch {
                // Element play may reject in headless environments; continue cleanly.
            }
        }
    } else {
        gain.connect(ctx.destination);
    }

    let cleanedUp = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let resolveFinished: () => void = () => undefined;
    const finished = new Promise<void>((resolve) => {
        resolveFinished = resolve;
    });

    const cleanup = (): void => {
        if (cleanedUp) {
            return;
        }
        cleanedUp = true;
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
        try {
            osc.stop();
        } catch {
            // Already stopped
        }
        try {
            osc.disconnect();
            gain.disconnect();
        } catch {
            // Already disconnected
        }
        if (audioEl) {
            try {
                audioEl.pause?.();
                audioEl.srcObject = null;
            } catch {
                // Ignore element cleanup failure
            }
            audioEl = null;
        }
        if (typeof ctx.close === 'function') {
            void ctx.close().catch(() => undefined);
        }
        resolveFinished();
    };

    osc.start(now);
    osc.stop(now + durationSec);
    timer = setTimeout(cleanup, durationMs + 50);

    return {
        Played: true,
        SinkApplied: sinkApplied,
        Stop: cleanup,
        Finished: finished,
    };
}

/**
 * Returns true on iOS / iPadOS Safari browsers where WebAudio playback remains suspended
 * until unlocked by an explicit user tap/click gesture.
 */
export function IsIosAudioUnlockNeeded(
    userAgent: string | undefined = typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
    platform: string | undefined = typeof navigator !== 'undefined' ? navigator.platform : undefined,
    maxTouchPoints: number | undefined = typeof navigator !== 'undefined' ? navigator.maxTouchPoints : undefined
): boolean {
    if (!userAgent) {
        return false;
    }
    if (/iPhone|iPad|iPod/i.test(userAgent)) {
        return true;
    }
    return platform === 'MacIntel' && (maxTouchPoints ?? 0) > 1;
}

/**
 * Unlocks WebAudio on iOS / Safari inside a user gesture handler by resuming an `AudioContext`
 * and playing a zero-amplitude sample buffer.
 */
export async function UnlockIosAudio(createAudioContext?: () => GreenRoomAudioContextLike): Promise<boolean> {
    try {
        let ctx: GreenRoomAudioContextLike;
        if (createAudioContext) {
            ctx = createAudioContext();
        } else {
            const AudioCtxCtor = resolveAudioContextCtor();
            if (!AudioCtxCtor) {
                return false;
            }
            ctx = new AudioCtxCtor();
        }
        if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
            await ctx.resume();
        }
        if (typeof ctx.createBuffer === 'function' && typeof ctx.createBufferSource === 'function') {
            const buffer = ctx.createBuffer(1, 1, 22050);
            const source = ctx.createBufferSource();
            source.buffer = buffer;
            source.connect(ctx.destination);
            source.start(0);
        }
        if (typeof ctx.close === 'function') {
            await ctx.close().catch(() => undefined);
        }
        return true;
    } catch {
        return false;
    }
}

/** Minimal Screen Wake Lock sentinel contract matching the W3C Screen Wake Lock API. */
export interface WakeLockSentinelLike {
    readonly released: boolean;
    release(): Promise<void>;
    addEventListener?: (type: string, listener: () => void) => void;
    removeEventListener?: (type: string, listener: () => void) => void;
}

/** Minimal navigator.wakeLock contract for Screen Wake Lock acquisition. */
export interface WakeLockProviderLike {
    request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

/** Minimal document visibility target for re-acquiring a wake lock after tab foregrounding. */
export interface VisibilityDocumentLike {
    readonly visibilityState: DocumentVisibilityState;
    addEventListener(type: 'visibilitychange', listener: () => void): void;
    removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

/**
 * Manages the browser Screen Wake Lock lifecycle across Green Room preview and active call sessions.
 * Automatically re-requests the lock when the tab returns to foreground and releases deterministically on {@link Dispose}.
 */
export class GreenRoomWakeLockManager {
    private sentinel: WakeLockSentinelLike | null = null;
    private active = false;
    private disposed = false;
    private readonly onVisibilityChange = (): void => {
        if (this.active && !this.disposed && this.doc?.visibilityState === 'visible') {
            void this.requestLock();
        }
    };

    constructor(
        private readonly wakeLock: WakeLockProviderLike | null | undefined = typeof navigator !== 'undefined'
            ? ((navigator as Navigator & { wakeLock?: WakeLockProviderLike }).wakeLock ?? null)
            : null,
        private readonly doc: VisibilityDocumentLike | null | undefined = typeof document !== 'undefined' ? document : null
    ) {}

    /** True while a Screen Wake Lock is currently held and unreleased. */
    public get IsHeld(): boolean {
        return this.sentinel !== null && !this.sentinel.released;
    }

    /** True while wake lock retention is requested (even across background tab transitions). */
    public get IsActive(): boolean {
        return this.active;
    }

    /** Requests a screen wake lock and attaches visibility-change re-acquisition. */
    public async Acquire(): Promise<boolean> {
        if (this.disposed) {
            return false;
        }
        if (!this.active) {
            this.active = true;
            this.doc?.addEventListener('visibilitychange', this.onVisibilityChange);
        }
        return this.requestLock();
    }

    /** Releases any held wake lock sentinel and stops listening for visibility changes. */
    public async Release(): Promise<void> {
        this.active = false;
        this.doc?.removeEventListener('visibilitychange', this.onVisibilityChange);
        const current = this.sentinel;
        this.sentinel = null;
        if (current && !current.released) {
            try {
                await current.release();
            } catch {
                // Ignore release errors when browser already reclaimed the sentinel.
            }
        }
    }

    /** Permanently disposes the wake lock manager (safe to call from Angular `ngOnDestroy`). */
    public async Dispose(): Promise<void> {
        this.disposed = true;
        await this.Release();
    }

    private async requestLock(): Promise<boolean> {
        if (!this.wakeLock || typeof this.wakeLock.request !== 'function' || this.disposed) {
            return false;
        }
        if (this.sentinel && !this.sentinel.released) {
            return true;
        }
        try {
            const sentinel = await this.wakeLock.request('screen'); // raw-pool-ok: W3C Screen Wake Lock API request (not a SQL pool)
            if (this.disposed || !this.active) {
                await sentinel.release().catch(() => undefined);
                return false;
            }
            this.sentinel = sentinel;
            sentinel.addEventListener?.('release', () => {
                if (this.sentinel === sentinel) {
                    this.sentinel = null;
                }
            });
            return true;
        } catch {
            return false;
        }
    }
}

function normalizeNullableId(value: GreenRoomJsonField): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function isBackgroundMode(value: GreenRoomJsonField): value is GreenRoomBackgroundMode {
    return typeof value === 'string' && (GREEN_ROOM_BACKGROUND_MODES as readonly string[]).includes(value);
}
