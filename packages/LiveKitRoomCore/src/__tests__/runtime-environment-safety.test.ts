import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  ApplyBackgroundEffect,
  ApplyNoiseFilterWithFallback,
  LiveKitDeviceHotSwapMonitor,
  LiveKitRoomController,
  MutedSpeechDetector,
  RnnoiseAudioWorkletProcessor,
} from '../index';
import { FakeLiveKitRoomSdk } from '../fake-livekit-room-sdk';
import type { LocalAudioTrack, LocalVideoTrack } from 'livekit-client';

describe('@memberjunction/livekit-room-core: non-browser / Hermes / Node runtime safety', () => {
  const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  afterEach(() => {
    if (originalNavigatorDescriptor) {
      Object.defineProperty(globalThis, 'navigator', originalNavigatorDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, 'navigator');
    }
    vi.restoreAllMocks();
  });

  it('imports and instantiates controller & monitors cleanly without DOM, WebAudio, or navigator.mediaDevices', async () => {
    // Simulate React Native / Hermes where navigator exists (product: 'ReactNative') but mediaDevices is undefined
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { product: 'ReactNative' },
    });

    expect(typeof globalThis.document).toBe('undefined');

    const controller = new LiveKitRoomController({ RoomFactory: () => new FakeLiveKitRoomSdk('rn-room') });
    await controller.Connect('wss://livekit.northstar-demo.example', 'signed-token');
    expect(controller.Status).toBe('connected');

    const monitor = new LiveKitDeviceHotSwapMonitor({
      GetActiveDeviceId: () => 'mic-1',
      ListDevices: async () => [],
      SwitchDevice: async () => undefined,
      OnHotSwap: vi.fn(),
    });
    await expect(monitor.Start()).resolves.toBeUndefined();
    monitor.Stop();

    const detector = new MutedSpeechDetector({ OnMutedSpeechChange: vi.fn() });
    detector.SetMuted(true);
    expect(() => detector.AttachTrack(null)).not.toThrow();
    expect(() => detector.AttachTrack({ id: 'mic-track-1' } as MediaStreamTrack)).not.toThrow();
    detector.Dispose();

    await controller.Disconnect();
    controller.Dispose();
  });

  it('degrades noise filter cleanly when WebAudio AudioWorklet / MediaStream are unavailable', async () => {
    const applyConstraints = vi.fn(async () => undefined);
    const fakeTrack = {
      mediaStreamTrack: { applyConstraints },
      setProcessor: vi.fn(async () => {
        throw new Error('Processors unavailable in Hermes');
      }),
      stopProcessor: vi.fn(async () => undefined),
    } as unknown as LocalAudioTrack;

    const result = await ApplyNoiseFilterWithFallback(fakeTrack, true, {
      ServerUrl: 'wss://selfhosted.northstar-demo.example',
    });

    expect(result.Applied).toBe(true);
    expect(result.Backend).toBe('webrtc-native');
    expect(applyConstraints).toHaveBeenCalledOnce();
  });

  it('rejects RnnoiseAudioWorkletProcessor.Init cleanly when AudioWorklet/MediaStream are unavailable', async () => {
    const proc = new RnnoiseAudioWorkletProcessor();
    await expect(
      proc.Init({ audioContext: undefined as unknown as AudioContext, track: {} as MediaStreamTrack }),
    ).rejects.toThrow(/AudioWorklet is unavailable/i);
  });

  it('returns false from ApplyBackgroundEffect when track processor setup fails in headless runtimes', async () => {
    const fakeVideoTrack = {
      getProcessor: () => undefined,
      setProcessor: vi.fn(async () => {
        throw new Error('Canvas/WebGL unavailable');
      }),
      stopProcessor: vi.fn(async () => undefined),
    } as unknown as LocalVideoTrack;

    const applied = await ApplyBackgroundEffect(fakeVideoTrack, { Kind: 'blur', Radius: 8 });
    expect(applied).toBe(false);
  });
});
