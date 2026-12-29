import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Tests for LiveKit native AudioSession lifecycle, reference-counted overlapping calls,
 * platform audio route mapping, remote volume control, and microphone/camera permissions.
 */
const device = vi.hoisted(() => ({
    modes: [] as unknown[],
    configureCalls: [] as unknown[],
    startCount: 0,
    stopCount: 0,
    selectedOutputs: [] as string[],
    remoteVolumes: [] as number[],
    micGranted: true,
    micCanAskAgain: true,
    camGranted: true,
    camCanAskAgain: true,
}));

vi.mock('expo-audio', () => ({
    getRecordingPermissionsAsync: async () => ({ granted: device.micGranted, canAskAgain: device.micCanAskAgain }),
    requestRecordingPermissionsAsync: async () => ({ granted: device.micGranted }),
    setAudioModeAsync: async (mode: unknown) => {
        device.modes.push(mode);
    },
}));

vi.mock('expo-image-picker', () => ({
    getCameraPermissionsAsync: async () => ({ granted: device.camGranted, canAskAgain: device.camCanAskAgain }),
    requestCameraPermissionsAsync: async () => ({ granted: device.camGranted }),
}));

vi.mock('@livekit/react-native', () => ({
    AndroidAudioTypePresets: {
        communication: { audioMode: 'inCommunication', audioAttributesUsageType: 'voiceCommunication' },
        media: { audioMode: 'normal', audioAttributesUsageType: 'media' },
    },
    AudioSession: {
        configureAudio: async (cfg: unknown) => {
            device.configureCalls.push(cfg);
        },
        startAudioSession: async () => {
            device.startCount += 1;
        },
        stopAudioSession: async () => {
            device.stopCount += 1;
        },
        selectAudioOutput: async (id: string) => {
            device.selectedOutputs.push(id);
        },
        setDefaultRemoteAudioTrackVolume: async (vol: number) => {
            device.remoteVolumes.push(vol);
        },
    },
}));

const CALL = { allowsRecording: true, playsInSilentMode: true };
const NORMAL = { allowsRecording: false };

let adapter: typeof import('@/voice/rn-audio-adapter');

beforeEach(async () => {
    device.modes = [];
    device.configureCalls = [];
    device.startCount = 0;
    device.stopCount = 0;
    device.selectedOutputs = [];
    device.remoteVolumes = [];
    device.micGranted = true;
    device.micCanAskAgain = true;
    device.camGranted = true;
    device.camCanAskAgain = true;
    vi.resetModules();
    adapter = await import('@/voice/rn-audio-adapter');
});

describe('LiveKit voice audio session shared by every call', () => {
    it('configures and starts AudioSession once, then stops when the call releases it', async () => {
        const call = {};
        await adapter.ConfigureVoiceAudioSession(call, { DefaultRoute: 'speaker', RemoteVolume: 1 });
        expect(device.configureCalls).toHaveLength(1);
        expect(device.startCount).toBe(1);
        expect(device.stopCount).toBe(0);
        expect(device.remoteVolumes).toEqual([1]);
        expect(device.modes).toEqual([CALL]);

        await adapter.ResetVoiceAudioSession(call);
        expect(device.stopCount).toBe(1);
        expect(device.modes).toEqual([CALL, NORMAL]);
    });

    it('keeps AudioSession running when one of two overlapping calls releases it', async () => {
        const first = {};
        const second = {};
        await adapter.ConfigureVoiceAudioSession(first);
        await adapter.ConfigureVoiceAudioSession(second);
        expect(device.startCount).toBe(1);

        await adapter.ResetVoiceAudioSession(first);
        expect(device.stopCount).toBe(0);
        expect(device.modes).toEqual([CALL, CALL]);

        await adapter.ResetVoiceAudioSession(second);
        expect(device.stopCount).toBe(1);
        expect(device.modes).toEqual([CALL, CALL, NORMAL]);
    });

    it('does nothing on a release when no call is open or a call releases twice', async () => {
        await adapter.ResetVoiceAudioSession({});
        expect(device.stopCount).toBe(0);
        expect(device.modes).toEqual([]);

        const first = {};
        const second = {};
        await adapter.ConfigureVoiceAudioSession(first);
        await adapter.ConfigureVoiceAudioSession(second);
        await adapter.ResetVoiceAudioSession(first);
        await adapter.ResetVoiceAudioSession(first);
        expect(device.stopCount).toBe(0);
        await adapter.ResetVoiceAudioSession(second);
        expect(device.stopCount).toBe(1);
    });

    it('maps logical speaker/earpiece routes to iOS and Android AudioSession device IDs', async () => {
        expect(adapter.ResolveNativeAudioOutputId('speaker', 'ios')).toBe('force_speaker');
        expect(adapter.ResolveNativeAudioOutputId('earpiece', 'ios')).toBe('default');
        expect(adapter.ResolveNativeAudioOutputId('speaker', 'android')).toBe('speaker');
        expect(adapter.ResolveNativeAudioOutputId('earpiece', 'android')).toBe('earpiece');

        // rn-stub sets Platform.OS = 'ios'
        await adapter.SelectVoiceAudioRoute('speaker');
        await adapter.SelectVoiceAudioRoute('earpiece');
        expect(device.selectedOutputs).toEqual(['force_speaker', 'default']);
    });

    it('clamps remote audio track volume to [0, 1]', async () => {
        await adapter.SetVoiceRemoteAudioVolume(0);
        await adapter.SetVoiceRemoteAudioVolume(1.5);
        await adapter.SetVoiceRemoteAudioVolume(-0.4);
        expect(device.remoteVolumes).toEqual([0, 1, 0]);
    });

    it('checks and requests microphone and camera permissions cleanly', async () => {
        device.micGranted = true;
        expect(await adapter.RequestMicrophonePermission()).toBe(true);

        device.micGranted = false;
        device.micCanAskAgain = false;
        expect(await adapter.RequestMicrophonePermission()).toBe(false);

        device.camGranted = true;
        expect(await adapter.RequestCameraPermission()).toBe(true);

        device.camGranted = false;
        device.camCanAskAgain = false;
        expect(await adapter.RequestCameraPermission()).toBe(false);
    });
});
