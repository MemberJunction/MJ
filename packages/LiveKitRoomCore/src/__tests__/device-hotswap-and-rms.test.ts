import { describe, it, expect, vi } from 'vitest';
import { Room } from 'livekit-client';
import { LiveKitDeviceHotSwapMonitor, type MediaDevicesHotSwapSource } from '../device-hotswap';
import {
  ComputeRmsLevel,
  MUTED_SPEECH_ALERT_MESSAGE,
  MutedSpeechDetector,
} from '../muted-speech-detector';
import { LiveKitRoomController } from '../livekit-room-controller';
import { FakeLiveKitRoomSdk } from '../fake-livekit-room-sdk';
import type { LiveKitDevice, LiveKitDeviceHotSwapEvent } from '../types';

describe('BT/USB device hot-swap recovery & local WebAudio RMS muted-speech detector', () => {
  describe('LiveKitDeviceHotSwapMonitor (devicechange)', () => {
    it('switches to fallback device on disconnect and switches back on reconnect with toast messages', async () => {
      let currentMicId: string | null = 'usb-headset';
      let availableMics: LiveKitDevice[] = [
        { DeviceId: 'usb-headset', Label: 'Jabra USB Headset', Kind: 'audioinput' },
        { DeviceId: 'builtin-mic', Label: 'MacBook Pro Microphone', Kind: 'audioinput' },
      ];
      const listeners = new Set<() => void>();
      const fakeMediaDevices: MediaDevicesHotSwapSource = {
        addEventListener: (_type, fn) => listeners.add(fn),
        removeEventListener: (_type, fn) => listeners.delete(fn),
      };
      const switched: Array<{ Kind: LiveKitDevice['Kind']; DeviceId: string }> = [];
      const hotswapEvents: LiveKitDeviceHotSwapEvent[] = [];

      const monitor = new LiveKitDeviceHotSwapMonitor({
        MediaDevices: fakeMediaDevices,
        DebounceMs: 0,
        GetActiveDeviceId: (kind) => (kind === 'audioinput' ? currentMicId : null),
        ListDevices: async (kind) => (kind === 'audioinput' ? availableMics : []),
        SwitchDevice: async (kind, id) => {
          switched.push({ Kind: kind, DeviceId: id });
          if (kind === 'audioinput') {
            currentMicId = id;
          }
        },
        OnHotSwap: (evt) => hotswapEvents.push(evt),
      });

      await monitor.Start();

      // Unplug USB headset -> triggers devicechange
      availableMics = [{ DeviceId: 'builtin-mic', Label: 'MacBook Pro Microphone', Kind: 'audioinput' }];
      listeners.forEach((fn) => fn());
      await new Promise((r) => setTimeout(r, 15));

      expect(switched).toEqual([{ Kind: 'audioinput', DeviceId: 'builtin-mic' }]);
      expect(hotswapEvents[0]).toMatchObject({
        Kind: 'audioinput',
        Action: 'switched-fallback',
        PreviousDeviceId: 'usb-headset',
        ActiveDeviceId: 'builtin-mic',
      });
      expect(hotswapEvents[0].Message).toContain('Jabra USB Headset disconnected');
      expect(hotswapEvents[0].Message).toContain('MacBook Pro Microphone');

      // Reconnect USB headset -> restores preferred device automatically
      availableMics = [
        { DeviceId: 'usb-headset', Label: 'Jabra USB Headset', Kind: 'audioinput' },
        { DeviceId: 'builtin-mic', Label: 'MacBook Pro Microphone', Kind: 'audioinput' },
      ];
      await monitor.HandleDeviceChange();

      expect(switched[1]).toEqual({ Kind: 'audioinput', DeviceId: 'usb-headset' });
      expect(hotswapEvents[1]).toMatchObject({
        Kind: 'audioinput',
        Action: 'reconnected',
        ActiveDeviceId: 'usb-headset',
      });
      expect(hotswapEvents[1].Message).toContain('Jabra USB Headset reconnected');

      monitor.Dispose();
      expect(listeners.size).toBe(0);
    });

    it('emits missing action when active device disconnects and no fallback remains', async () => {
      let mics: LiveKitDevice[] = [{ DeviceId: 'bt-buds', Label: 'AirPods', Kind: 'audioinput' }];
      const events: LiveKitDeviceHotSwapEvent[] = [];

      const monitor = new LiveKitDeviceHotSwapMonitor({
        MediaDevices: null,
        GetActiveDeviceId: (kind) => (kind === 'audioinput' ? 'bt-buds' : null),
        ListDevices: async (kind) => (kind === 'audioinput' ? mics : []),
        SwitchDevice: async () => undefined,
        OnHotSwap: (evt) => events.push(evt),
      });

      await monitor.Start();
      mics = [];
      await monitor.HandleDeviceChange();

      expect(events).toHaveLength(1);
      expect(events[0].Action).toBe('missing');
      expect(events[0].Message).toContain('AirPods disconnected');
    });

    it('does not attach a leaked devicechange listener when Stop runs while Start awaits ListDevices', async () => {
      let resolveList!: (devices: LiveKitDevice[]) => void;
      const listPromise = new Promise<LiveKitDevice[]>((resolve) => {
        resolveList = resolve;
      });
      const listeners = new Set<() => void>();
      const fakeMediaDevices: MediaDevicesHotSwapSource = {
        addEventListener: (_type, fn) => listeners.add(fn),
        removeEventListener: (_type, fn) => listeners.delete(fn),
      };

      const monitor = new LiveKitDeviceHotSwapMonitor({
        MediaDevices: fakeMediaDevices,
        GetActiveDeviceId: (kind) => (kind === 'audioinput' ? 'usb-headset' : null),
        ListDevices: async (kind) => (kind === 'audioinput' ? listPromise : []),
        SwitchDevice: async () => undefined,
        OnHotSwap: () => undefined,
      });

      const startPromise = monitor.Start();
      monitor.Stop();
      resolveList([{ DeviceId: 'usb-headset', Label: 'USB Headset', Kind: 'audioinput' }]);
      await startPromise;

      expect(listeners.size).toBe(0);
    });

    it('stops reconciling and emits no hot-swap events when Stop runs mid-HandleDeviceChange', async () => {
      let resolveList!: (devices: LiveKitDevice[]) => void;
      let firstCall = true;
      const switched: string[] = [];
      const events: LiveKitDeviceHotSwapEvent[] = [];

      const monitor = new LiveKitDeviceHotSwapMonitor({
        MediaDevices: null,
        GetActiveDeviceId: (kind) => (kind === 'audioinput' ? 'usb-headset' : null),
        ListDevices: async (kind) => {
          if (kind !== 'audioinput') {
            return [];
          }
          if (firstCall) {
            firstCall = false;
            return [
              { DeviceId: 'usb-headset', Label: 'USB Headset', Kind: 'audioinput' },
              { DeviceId: 'builtin', Label: 'Built-in Mic', Kind: 'audioinput' },
            ];
          }
          return new Promise<LiveKitDevice[]>((resolve) => {
            resolveList = resolve;
          });
        },
        SwitchDevice: async (_kind, id) => {
          switched.push(id);
        },
        OnHotSwap: (evt) => events.push(evt),
      });

      await monitor.Start();
      const handlePromise = monitor.HandleDeviceChange();
      monitor.Stop();
      resolveList([{ DeviceId: 'builtin', Label: 'Built-in Mic', Kind: 'audioinput' }]);
      await handlePromise;

      expect(switched).toEqual([]);
      expect(events).toEqual([]);
    });

    it('serializes overlapping HandleDeviceChange passes so ListDevices does not race concurrently', async () => {
      let inFlight = 0;
      let maxConcurrent = 0;
      let releaseFirst!: () => void;
      let gated = false;

      const monitor = new LiveKitDeviceHotSwapMonitor({
        MediaDevices: null,
        GetActiveDeviceId: (kind) => (kind === 'audioinput' ? 'usb-headset' : null),
        ListDevices: async (kind) => {
          if (kind !== 'audioinput') {
            return [];
          }
          inFlight++;
          maxConcurrent = Math.max(maxConcurrent, inFlight);
          try {
            if (!gated) {
              gated = true;
              await new Promise<void>((resolve) => {
                releaseFirst = resolve;
              });
            }
            return [{ DeviceId: 'usb-headset', Label: 'USB Headset', Kind: 'audioinput' }];
          } finally {
            inFlight--;
          }
        },
        SwitchDevice: async () => undefined,
        OnHotSwap: () => undefined,
      });

      const p1 = monitor.HandleDeviceChange();
      const p2 = monitor.HandleDeviceChange();
      releaseFirst();
      await Promise.all([p1, p2]);

      expect(maxConcurrent).toBe(1);
    });
  });

  describe('ComputeRmsLevel & MutedSpeechDetector', () => {
    it('computes accurate RMS energy for silence and sine/constant waveforms', () => {
      expect(ComputeRmsLevel([])).toBe(0);
      expect(ComputeRmsLevel(new Float32Array([0, 0, 0, 0]))).toBe(0);
      expect(ComputeRmsLevel(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5, 5);
    });

    it('triggers muted-speech alert only after sustained speech while muted and clears immediately on unmute', () => {
      const updates: Array<{ Speaking: boolean; Rms: number }> = [];
      const detector = new MutedSpeechDetector({
        Threshold: 0.03,
        HoldFrames: 3,
        CooldownMs: 5000,
        OnMutedSpeechChange: (speaking, rms) => updates.push({ Speaking: speaking, Rms: rms }),
      });

      // Unmuted: never triggers
      expect(detector.EvaluateRms(0.2, 1000)).toBe(false);
      expect(updates).toHaveLength(0);

      // Muted: 2 frames are below HoldFrames (3) -> no trigger yet
      detector.SetMuted(true);
      expect(detector.EvaluateRms(0.12, 1100)).toBe(false);
      expect(detector.EvaluateRms(0.15, 1160)).toBe(false);
      expect(detector.IsAlertActive).toBe(false);

      // 3rd consecutive frame triggers
      expect(detector.EvaluateRms(0.14, 1220)).toBe(true);
      expect(detector.IsAlertActive).toBe(true);
      expect(updates).toEqual([{ Speaking: true, Rms: 0.14 }]);

      // Unmuting clears alert immediately
      detector.SetMuted(false);
      expect(detector.IsAlertActive).toBe(false);
      expect(updates).toEqual([
        { Speaking: true, Rms: 0.14 },
        { Speaking: false, Rms: 0 },
      ]);
      expect(MUTED_SPEECH_ALERT_MESSAGE).toBe('You appear to be speaking — press Space to unmute');
    });
  });

  describe('LiveKitRoomController integration for hot-swap & muted-speech', () => {
    it('wires deviceHotSwap and mutedSpeechDetected events on the controller', async () => {
      const fakeSdk = new FakeLiveKitRoomSdk('hotswap-room');
      await fakeSdk.switchActiveDevice('audioinput', 'usb-mic');

      let currentMics: LiveKitDevice[] = [
        { DeviceId: 'usb-mic', Label: 'USB Mic', Kind: 'audioinput' },
        { DeviceId: 'default', Label: 'System Default Mic', Kind: 'audioinput' },
      ];
      const getDevicesSpy = vi.spyOn(Room, 'getLocalDevices').mockImplementation(async (kind) => {
        if (kind === 'audioinput') {
          return currentMics.map((d) => ({ deviceId: d.DeviceId, label: d.Label, kind: d.Kind }) as MediaDeviceInfo);
        }
        return [];
      });

      try {
        const controller = new LiveKitRoomController({ RoomFactory: () => fakeSdk, MediaDevices: null });
        const hotSwapEvents: LiveKitDeviceHotSwapEvent[] = [];
        const speechEvents: Array<{ Speaking: boolean; Rms: number }> = [];
        controller.Events.On('deviceHotSwap', (e) => hotSwapEvents.push(e));
        controller.Events.On('mutedSpeechDetected', (e) => speechEvents.push(e));

        await controller.Connect('wss://selfhosted.test', 'token', { EnableMicrophone: false });

        // Simulate hot-swap disconnect
        currentMics = [{ DeviceId: 'default', Label: 'System Default Mic', Kind: 'audioinput' }];
        await controller.HandleDeviceChange();
        expect(hotSwapEvents).toHaveLength(1);
        expect(hotSwapEvents[0].Action).toBe('switched-fallback');
        expect(hotSwapEvents[0].ActiveDeviceId).toBe('default');

        // Simulate muted-speech RMS frames while mic is disabled
        controller.EvaluateMutedSpeechRms(0.1);
        controller.EvaluateMutedSpeechRms(0.1);
        const triggered = controller.EvaluateMutedSpeechRms(0.12);
        expect(triggered).toBe(true);
        expect(controller.State.MutedSpeechDetected).toBe(true);
        expect(speechEvents[0]).toEqual({ Speaking: true, Rms: 0.12 });

        controller.DismissMutedSpeechAlert();
        expect(controller.State.MutedSpeechDetected).toBe(false);
      } finally {
        getDevicesSpy.mockRestore();
      }
    });
  });
});
