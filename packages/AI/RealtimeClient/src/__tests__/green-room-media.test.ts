import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    ApplyAudioSinkId,
    DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS,
    EnumerateSpeakerDevices,
    GREEN_ROOM_DEFAULTS_PREF_KEY,
    GreenRoomMediaPrefs,
    GreenRoomWakeLockManager,
    IsIosAudioUnlockNeeded,
    ParseGreenRoomMediaDefaults,
    SerializeGreenRoomMediaDefaults,
    TestSpeakerTone,
    UnlockIosAudio,
    type GreenRoomAudioContextLike,
    type SinkRoutableMediaElement,
    type VisibilityDocumentLike,
    type WakeLockProviderLike,
    type WakeLockSentinelLike,
} from '../media/greenRoomMedia';

function createFakeAudioBuffer(): AudioBuffer {
    const channelData = new Float32Array(1);
    return {
        duration: 1 / 22050,
        length: 1,
        numberOfChannels: 1,
        sampleRate: 22050,
        copyFromChannel: vi.fn(),
        copyToChannel: vi.fn(),
        getChannelData: vi.fn(() => channelData),
    };
}

describe('greenRoomMedia', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    describe('GreenRoomMediaPrefs', () => {
        it('returns default values when store is empty or malformed', () => {
            expect(ParseGreenRoomMediaDefaults(undefined)).toEqual(DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS);
            expect(ParseGreenRoomMediaDefaults('{broken')).toEqual(DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS);
            expect(ParseGreenRoomMediaDefaults('[]')).toEqual(DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS);
        });

        it('reads and writes defaults via GetSetting and SetSettingDebounced', () => {
            const store = new Map<string, string>();
            const getSetting = vi.fn((k: string) => store.get(k));
            const setSettingDebounced = vi.fn((k: string, v: string) => {
                store.set(k, v);
            });

            const prefs = new GreenRoomMediaPrefs(() => ({
                GetSetting: getSetting,
                SetSettingDebounced: setSettingDebounced,
            }));

            expect(prefs.Load()).toEqual(DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS);

            const updated = prefs.Save({
                MicrophoneOn: false,
                CameraOn: true,
                SpeakerDeviceID: 'spk-studio',
                BackgroundEffect: 'blur',
                NoiseFilterEnabled: false,
            });

            expect(updated).toEqual({
                MicrophoneOn: false,
                CameraOn: true,
                MicrophoneDeviceID: null,
                CameraDeviceID: null,
                SpeakerDeviceID: 'spk-studio',
                BackgroundEffect: 'blur',
                BackgroundImageUrl: null,
                NoiseFilterEnabled: false,
            });
            expect(setSettingDebounced).toHaveBeenCalledWith(
                GREEN_ROOM_DEFAULTS_PREF_KEY,
                SerializeGreenRoomMediaDefaults(updated)
            );
            expect(prefs.Load()).toEqual(updated);
        });

        it('tolerates throwing store gracefully without throwing', () => {
            const prefs = new GreenRoomMediaPrefs(() => {
                throw new Error('UserInfoEngine not loaded');
            });
            expect(prefs.Load()).toEqual(DEFAULT_GREEN_ROOM_MEDIA_DEFAULTS);
            expect(prefs.Save({ CameraOn: true }).CameraOn).toBe(true);
        });
    });

    describe('EnumerateSpeakerDevices & TestSpeakerTone (setSinkId)', () => {
        it('filters audiooutput devices into speaker MediaDevices', async () => {
            const devices = await EnumerateSpeakerDevices({
                enumerateDevices: async () =>
                    [
                        { deviceId: 'mic-1', kind: 'audioinput', label: 'Mic', groupId: 'g1' },
                        { deviceId: 'spk-1', kind: 'audiooutput', label: 'MacBook Speakers', groupId: 'g2' },
                        { deviceId: 'spk-2', kind: 'audiooutput', label: 'AirPods Pro', groupId: 'g3' },
                    ] as MediaDeviceInfo[],
            });
            expect(devices).toEqual([
                { DeviceID: 'spk-1', Kind: 'speaker', Label: 'MacBook Speakers', GroupID: 'g2' },
                { DeviceID: 'spk-2', Kind: 'speaker', Label: 'AirPods Pro', GroupID: 'g3' },
            ]);
        });

        it('routes test tone through HTMLAudioElement.setSinkId when SpeakerDeviceId is provided', async () => {
            const setSinkId = vi.fn(async () => undefined);
            const play = vi.fn(async () => undefined);
            const pause = vi.fn();
            const fakeAudio: SinkRoutableMediaElement = { setSinkId, play, pause, srcObject: null };

            const oscStop = vi.fn();
            const oscStart = vi.fn();
            const oscConnect = vi.fn();
            const oscDisconnect = vi.fn();
            const gainConnect = vi.fn();
            const gainDisconnect = vi.fn();
            const ctxClose = vi.fn(async () => undefined);
            const fakeStream = {} as MediaStream;

            const fakeCtx: GreenRoomAudioContextLike = {
                state: 'running',
                currentTime: 0,
                destination: {},
                createOscillator: () => ({
                    type: 'sine',
                    frequency: { setValueAtTime: vi.fn() },
                    connect: oscConnect,
                    disconnect: oscDisconnect,
                    start: oscStart,
                    stop: oscStop,
                }),
                createGain: () => ({
                    gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
                    connect: gainConnect,
                    disconnect: gainDisconnect,
                }),
                createMediaStreamDestination: () => ({ stream: fakeStream }),
                close: ctxClose,
            };

            const handle = await TestSpeakerTone({
                SpeakerDeviceId: 'spk-airpods',
                DurationMs: 200,
                CreateAudioContext: () => fakeCtx,
                CreateAudioElement: () => fakeAudio,
            });

            expect(handle.Played).toBe(true);
            expect(handle.SinkApplied).toBe(true);
            expect(setSinkId).toHaveBeenCalledWith('spk-airpods');
            expect(play).toHaveBeenCalledTimes(1);

            await vi.advanceTimersByTimeAsync(300);
            await handle.Finished;
            expect(pause).toHaveBeenCalled();
            expect(ctxClose).toHaveBeenCalled();
        });

        it('returns false from ApplyAudioSinkId when setSinkId is unsupported or deviceId is empty', async () => {
            expect(await ApplyAudioSinkId({}, 'spk-1')).toBe(false);
            expect(await ApplyAudioSinkId({ setSinkId: vi.fn() }, null)).toBe(false);
        });
    });

    describe('iOS audio unlock & Wake Lock lifecycle', () => {
        it('detects iOS / iPadOS user agents requiring audio unlock', () => {
            expect(IsIosAudioUnlockNeeded('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 'iPhone', 5)).toBe(true);
            expect(IsIosAudioUnlockNeeded('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel', 5)).toBe(true);
            expect(IsIosAudioUnlockNeeded('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel', 0)).toBe(false);
        });

        it('resumes AudioContext on UnlockIosAudio', async () => {
            const resume = vi.fn(async () => undefined);
            const start = vi.fn();
            const close = vi.fn(async () => undefined);
            const ok = await UnlockIosAudio(
                (): GreenRoomAudioContextLike => ({
                    state: 'suspended',
                    currentTime: 0,
                    destination: {},
                    resume,
                    createOscillator: () => ({
                        type: 'sine',
                        frequency: { setValueAtTime: vi.fn() },
                        connect: vi.fn(),
                        start: vi.fn(),
                        stop: vi.fn(),
                    }),
                    createGain: () => ({
                        gain: { setValueAtTime: vi.fn() },
                        connect: vi.fn(),
                    }),
                    createBuffer: () => createFakeAudioBuffer(),
                    createBufferSource: () => ({ buffer: null, connect: vi.fn(), start }),
                    close,
                })
            );
            expect(ok).toBe(true);
            expect(resume).toHaveBeenCalledTimes(1);
            expect(start).toHaveBeenCalledTimes(1);
            expect(close).toHaveBeenCalledTimes(1);
        });

        it('acquires wake lock, re-acquires on visibilitychange, and releases cleanly on Dispose', async () => {
            const listeners = new Map<string, Set<() => void>>();
            const doc: VisibilityDocumentLike = {
                visibilityState: 'visible',
                addEventListener: (type, fn) => {
                    const set = listeners.get(type) ?? new Set();
                    set.add(fn);
                    listeners.set(type, set);
                },
                removeEventListener: (type, fn) => {
                    listeners.get(type)?.delete(fn);
                },
            };

            const sentinels: Array<{ released: boolean; release: ReturnType<typeof vi.fn>; emitRelease: () => void }> = [];
            const wakeLock: WakeLockProviderLike = {
                request: vi.fn(async () => {
                    const releaseCbs = new Set<() => void>();
                    const sentinel: WakeLockSentinelLike & { released: boolean; emitRelease: () => void } = {
                        released: false,
                        release: vi.fn(async () => {
                            sentinel.released = true;
                        }),
                        addEventListener: (_type, cb) => releaseCbs.add(cb),
                        removeEventListener: (_type, cb) => releaseCbs.delete(cb),
                        emitRelease: () => {
                            sentinel.released = true;
                            releaseCbs.forEach((cb) => cb());
                        },
                    };
                    sentinels.push(sentinel);
                    return sentinel;
                }),
            };

            const manager = new GreenRoomWakeLockManager(wakeLock, doc);
            expect(await manager.Acquire()).toBe(true);
            expect(manager.IsHeld).toBe(true);

            // Simulate browser reclaiming wake lock while backgrounded, then returning visible
            sentinels[0].emitRelease();
            expect(manager.IsHeld).toBe(false);
            listeners.get('visibilitychange')?.forEach((fn) => fn());
            await Promise.resolve();
            expect(sentinels).toHaveLength(2);
            expect(manager.IsHeld).toBe(true);

            await manager.Dispose();
            expect(sentinels[1].release).toHaveBeenCalledTimes(1);
            expect(manager.IsHeld).toBe(false);
            expect(listeners.get('visibilitychange')?.size ?? 0).toBe(0);
        });
    });
});
