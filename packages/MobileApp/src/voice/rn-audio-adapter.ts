import { Platform } from 'react-native';
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync, setAudioModeAsync } from 'expo-audio';
import { getCameraPermissionsAsync, requestCameraPermissionsAsync } from 'expo-image-picker';
import { AndroidAudioTypePresets, AudioSession } from '@livekit/react-native';

/**
 * @fileoverview Microphone/camera permissions and LiveKit native audio-session management
 * for React Native voice calls and MJ Meet rooms.
 *
 * Wraps `@livekit/react-native`'s `AudioSession` (`configureAudio`, `startAudioSession`,
 * `stopAudioSession`, `selectAudioOutput`, `setDefaultRemoteAudioTrackVolume`) alongside
 * `expo-audio` / `expo-image-picker` permission prompts.
 *
 * ## One audio session, many overlapping calls
 *
 * The native audio session is process-wide. Each active voice/Meet session identifies itself
 * by object reference when calling {@link ConfigureVoiceAudioSession} and
 * {@link ResetVoiceAudioSession}, so an abandoned session tearing down late never stops the
 * audio session of a newer live call.
 */

/** User-selectable audio output route during a live mobile call. */
export type MobileAudioRoute = 'speaker' | 'earpiece';

/** Options applied when activating the native voice audio session. */
export interface VoiceAudioSessionOptions {
    /** Initial output route (`'speaker'` for hands-free agent calls, `'earpiece'` for handset). */
    DefaultRoute?: MobileAudioRoute;
    /** Initial default volume (`0..1`) for newly subscribed remote audio tracks. */
    RemoteVolume?: number;
}

const openCalls = new Set<object>();
let audioSessionStarted = false;

/**
 * Requests (or confirms) microphone permission.
 *
 * Checks the current grant first so an already-granted user is never re-prompted, and honours
 * `canAskAgain` so a permanently-denied user is not sent into a prompt the OS will not show.
 * Never throws — resolves to `false` on error so the caller can surface a clear permission UI.
 */
export async function RequestMicrophonePermission(): Promise<boolean> {
    try {
        const current = await getRecordingPermissionsAsync();
        if (current.granted) {
            return true;
        }
        if (!current.canAskAgain) {
            return false;
        }
        const requested = await requestRecordingPermissionsAsync();
        return requested.granted;
    } catch {
        return false;
    }
}

/**
 * Requests (or confirms) camera permission for optional video in MJ Meet rooms.
 * Never throws — resolves to `false` on error.
 */
export async function RequestCameraPermission(): Promise<boolean> {
    try {
        const current = await getCameraPermissionsAsync();
        if (current.granted) {
            return true;
        }
        if (!current.canAskAgain) {
            return false;
        }
        const requested = await requestCameraPermissionsAsync();
        return requested.granted;
    } catch {
        return false;
    }
}

/**
 * Activates and configures the native LiveKit audio session for a live call or Meet room.
 *
 * Must run before connecting to the LiveKit room so the platform applies the right category,
 * background audio mode, Bluetooth/speaker routing, and echo cancellation from the first frame.
 * Reference-counted per call object via `openCalls` so overlapping sessions never tear down
 * each other's active audio session.
 */
export async function ConfigureVoiceAudioSession(
    call: object,
    options: VoiceAudioSessionOptions = {},
): Promise<void> {
    const defaultRoute: MobileAudioRoute = options.DefaultRoute ?? 'speaker';
    openCalls.add(call);

    await configureLiveKitAudio(defaultRoute);
    if (!audioSessionStarted) {
        audioSessionStarted = true;
        await startLiveKitAudioSession();
    }
    if (typeof options.RemoteVolume === 'number') {
        await SetVoiceRemoteAudioVolume(options.RemoteVolume);
    }
    await applyExpoAudioMode(true);
}

/**
 * Releases a call's hold on the native audio session and stops it once the last active call ends.
 * Idempotent and best-effort (never throws).
 */
export async function ResetVoiceAudioSession(call: object): Promise<void> {
    if (!openCalls.delete(call) || openCalls.size > 0) {
        return;
    }
    if (audioSessionStarted) {
        audioSessionStarted = false;
        await stopLiveKitAudioSession();
    }
    await applyExpoAudioMode(false);
}

/**
 * Routes live call audio to either `'speaker'` or `'earpiece'`.
 * Maps to platform-specific `@livekit/react-native` `AudioSession.selectAudioOutput` identifiers
 * (`'force_speaker'` / `'default'` on iOS, `'speaker'` / `'earpiece'` on Android).
 */
export async function SelectVoiceAudioRoute(route: MobileAudioRoute): Promise<void> {
    const deviceId = ResolveNativeAudioOutputId(route, Platform.OS);
    try {
        await AudioSession.selectAudioOutput(deviceId);
    } catch {
        /* non-fatal on simulators or devices without the requested route */
    }
}

/** Maps a logical {@link MobileAudioRoute} onto the native LiveKit `AudioSession` device ID. */
export function ResolveNativeAudioOutputId(route: MobileAudioRoute, platformOs: string): string {
    if (platformOs === 'ios') {
        return route === 'speaker' ? 'force_speaker' : 'default';
    }
    return route === 'speaker' ? 'speaker' : 'earpiece';
}

/**
 * Sets the default playout volume (`0..1`) for newly subscribed remote LiveKit audio tracks.
 * Used when toggling `pref.voiceResponses` ("Speak agent replies aloud").
 */
export async function SetVoiceRemoteAudioVolume(volume: number): Promise<void> {
    const clamped = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
    try {
        await AudioSession.setDefaultRemoteAudioTrackVolume(clamped);
    } catch {
        /* non-fatal on platforms/simulators where volume control is unsupported */
    }
}

async function configureLiveKitAudio(defaultRoute: MobileAudioRoute): Promise<void> {
    const preferredAndroid: Array<'bluetooth' | 'headset' | 'speaker' | 'earpiece'> =
        defaultRoute === 'speaker'
            ? ['bluetooth', 'headset', 'speaker', 'earpiece']
            : ['bluetooth', 'headset', 'earpiece', 'speaker'];
    try {
        await AudioSession.configureAudio({
            android: {
                preferredOutputList: preferredAndroid,
                audioTypeOptions: AndroidAudioTypePresets.communication,
            },
            ios: {
                defaultOutput: defaultRoute,
            },
        });
    } catch {
        /* non-fatal — keep the prior audio configuration */
    }
}

async function startLiveKitAudioSession(): Promise<void> {
    try {
        await AudioSession.startAudioSession();
    } catch {
        /* non-fatal — simulator or non-native test harness */
    }
}

async function stopLiveKitAudioSession(): Promise<void> {
    try {
        await AudioSession.stopAudioSession();
    } catch {
        /* non-fatal */
    }
}

async function applyExpoAudioMode(inCall: boolean): Promise<void> {
    try {
        await setAudioModeAsync(inCall ? { allowsRecording: true, playsInSilentMode: true } : { allowsRecording: false });
    } catch {
        /* non-fatal — keep the prior audio session category */
    }
}
