import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    GREEN_ROOM_DEFAULTS_PREF_KEY,
    GreenRoomMediaPrefs,
    type MediaLayoutSettings,
} from '@memberjunction/ai-realtime-client/media';
import { BrowserRealtimeMediaHost } from './browser-realtime-media-host';

interface FakeTrack {
    kind: 'audio' | 'video';
    enabled: boolean;
    readyState: MediaStreamTrackState;
    getSettings: () => MediaTrackSettings;
    stop: ReturnType<typeof vi.fn>;
    addEventListener: ReturnType<typeof vi.fn>;
    removeEventListener: ReturnType<typeof vi.fn>;
}

function makeTrack(kind: 'audio' | 'video', deviceId: string): FakeTrack {
    return {
        kind,
        enabled: true,
        readyState: 'live',
        getSettings: () => ({ deviceId }),
        stop: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    };
}

function makeStream(track: FakeTrack): MediaStream {
    const tracks: FakeTrack[] = [track];
    return {
        getTracks: () => tracks as unknown as MediaStreamTrack[],
        getAudioTracks: () => (track.kind === 'audio' ? tracks : []) as unknown as MediaStreamTrack[],
        getVideoTracks: () => (track.kind === 'video' ? tracks : []) as unknown as MediaStreamTrack[],
        addTrack: (t: MediaStreamTrack) => {
            tracks.push(t as unknown as FakeTrack);
        },
        removeTrack: (t: MediaStreamTrack) => {
            const idx = tracks.indexOf(t as unknown as FakeTrack);
            if (idx >= 0) {
                tracks.splice(idx, 1);
            }
        },
    } as unknown as MediaStream;
}

function makeInMemorySettings(): { settings: MediaLayoutSettings; data: Map<string, string>; setSpy: ReturnType<typeof vi.fn> } {
    const data = new Map<string, string>();
    const setSpy = vi.fn((key: string, value: string) => {
        data.set(key, value);
    });
    return {
        data,
        setSpy,
        settings: {
            GetSetting: (key: string) => data.get(key),
            SetSettingDebounced: setSpy,
        },
    };
}

describe('PreferredDeviceLocalMediaController', () => {
    let getUserMedia: ReturnType<typeof vi.fn>;
    let enumerateDevices: ReturnType<typeof vi.fn>;
    const originalNavigator = globalThis.navigator;

    beforeEach(() => {
        getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
            if (constraints.audio) {
                const audio = typeof constraints.audio === 'object' ? constraints.audio : {};
                const dev = audio.deviceId;
                const id = typeof dev === 'string'
                    ? dev
                    : (dev && typeof dev === 'object' && 'exact' in dev ? String(dev.exact) : (dev && typeof dev === 'object' && 'ideal' in dev ? String(dev.ideal) : 'default'));
                return makeStream(makeTrack('audio', id));
            }
            const video = typeof constraints.video === 'object' ? constraints.video : {};
            const dev = video.deviceId;
            const id = typeof dev === 'string'
                ? dev
                : (dev && typeof dev === 'object' && 'exact' in dev ? String(dev.exact) : (dev && typeof dev === 'object' && 'ideal' in dev ? String(dev.ideal) : 'default-cam'));
            return makeStream(makeTrack('video', id));
        });
        enumerateDevices = vi.fn(async () => []);
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: {
                mediaDevices: {
                    getUserMedia,
                    enumerateDevices,
                    addEventListener: vi.fn(),
                    removeEventListener: vi.fn(),
                },
            },
        });
    });

    afterEach(() => {
        Object.defineProperty(globalThis, 'navigator', {
            configurable: true,
            value: originalNavigator,
        });
        vi.restoreAllMocks();
    });

    it('applies saved microphone and camera IDs as ideal constraints on Start()', async () => {
        const { settings, data, setSpy } = makeInMemorySettings();
        data.set(GREEN_ROOM_DEFAULTS_PREF_KEY, JSON.stringify({
            MicrophoneOn: true,
            CameraOn: false,
            MicrophoneDeviceID: 'usb-webcam-mic',
            CameraDeviceID: 'studio-cam',
            SpeakerDeviceID: 'airpods',
            BackgroundEffect: 'blur',
            BackgroundImageUrl: null,
            NoiseFilterEnabled: true,
        }));
        const host = new BrowserRealtimeMediaHost(new GreenRoomMediaPrefs(() => settings));
        const controller = host.CreateLocalMediaController();

        const micResult = await controller.Start('microphone');
        const camResult = await controller.Start('camera');

        expect(micResult.Status).toBe('started');
        expect(camResult.Status).toBe('started');
        expect(getUserMedia).toHaveBeenNthCalledWith(1, {
            audio: expect.objectContaining({ deviceId: { ideal: 'usb-webcam-mic' } }),
        });
        expect(getUserMedia).toHaveBeenNthCalledWith(2, {
            video: expect.objectContaining({ deviceId: { ideal: 'studio-cam' } }),
        });
        // Auto-applying saved preferences does not trigger a redundant write.
        expect(setSpy).not.toHaveBeenCalled();
        controller.Dispose();
    });

    it('persists a switched microphone/camera while preserving unrelated Green Room fields', async () => {
        const { settings, data } = makeInMemorySettings();
        data.set(GREEN_ROOM_DEFAULTS_PREF_KEY, JSON.stringify({
            MicrophoneOn: false,
            CameraOn: true,
            MicrophoneDeviceID: 'mic-1',
            CameraDeviceID: 'cam-1',
            SpeakerDeviceID: 'spk-1',
            BackgroundEffect: 'blur',
            BackgroundImageUrl: null,
            NoiseFilterEnabled: false,
        }));
        const prefs = new GreenRoomMediaPrefs(() => settings);
        const controller = new BrowserRealtimeMediaHost(prefs).CreateLocalMediaController();

        await controller.Start('microphone');
        const switchedMic = await controller.SwitchDevice('microphone', 'usb-webcam-mic');
        expect(switchedMic.Status).toBe('started');

        await controller.Start('camera');
        const switchedCam = await controller.SwitchDevice('camera', 'cam-2');
        expect(switchedCam.Status).toBe('started');

        expect(prefs.Load()).toEqual({
            MicrophoneOn: false,
            CameraOn: true,
            MicrophoneDeviceID: 'usb-webcam-mic',
            CameraDeviceID: 'cam-2',
            SpeakerDeviceID: 'spk-1',
            BackgroundEffect: 'blur',
            BackgroundImageUrl: null,
            NoiseFilterEnabled: false,
        });
        controller.Dispose();
    });

    it('does not overwrite saved preferences when SwitchDevice fails', async () => {
        const { settings, data, setSpy } = makeInMemorySettings();
        data.set(GREEN_ROOM_DEFAULTS_PREF_KEY, JSON.stringify({
            MicrophoneDeviceID: 'mic-good',
            CameraDeviceID: null,
        }));
        const prefs = new GreenRoomMediaPrefs(() => settings);
        const controller = new BrowserRealtimeMediaHost(prefs).CreateLocalMediaController();

        await controller.Start('microphone');
        getUserMedia.mockImplementationOnce(async () => {
            throw Object.assign(new Error('Device unplugged'), { name: 'NotFoundError' });
        });
        const failed = await controller.SwitchDevice('microphone', 'mic-unplugged');

        expect(failed.Status).toBe('failed');
        expect(setSpy).not.toHaveBeenCalled();
        expect(prefs.Load().MicrophoneDeviceID).toBe('mic-good');
        controller.Dispose();
    });

    it('persists explicit Start(kind, deviceId) (e.g. picking a mic after losing the previous one)', async () => {
        const { settings } = makeInMemorySettings();
        const prefs = new GreenRoomMediaPrefs(() => settings);
        const controller = new BrowserRealtimeMediaHost(prefs).CreateLocalMediaController();

        const started = await controller.Start('microphone', 'mic-recovered');

        expect(started.Status).toBe('started');
        expect(prefs.Load().MicrophoneDeviceID).toBe('mic-recovered');
        controller.Dispose();
    });
});
