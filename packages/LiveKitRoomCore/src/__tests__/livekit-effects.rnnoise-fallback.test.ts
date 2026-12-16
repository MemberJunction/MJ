import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  LocalAudioTrack,
  LocalVideoTrack,
  Track,
  TrackPublication,
  type AudioProcessorOptions,
  type TrackProcessor,
} from 'livekit-client';
import {
  ApplyBackgroundEffect,
  ApplyNoiseFilter,
  ApplyNoiseFilterWithFallback,
  DetectKrispLicenseAvailable,
  IsLiveKitCloudServerUrl,
  RNNOISE_WORKLET_PROCESSOR_NAME,
  RnnoiseAudioWorkletProcessor,
} from '../livekit-effects';
import { LiveKitRoomController, type ILiveKitRoomSdk } from '../livekit-room-controller';
import { FakeLiveKitRoomSdk } from '../fake-livekit-room-sdk';

vi.mock('@livekit/krisp-noise-filter', () => ({
  isKrispNoiseFilterSupported: vi.fn(() => true),
  KrispNoiseFilter: vi.fn(() => ({
    name: 'livekit-noise-filter',
    init: vi.fn(async () => undefined),
    restart: vi.fn(async () => undefined),
    destroy: vi.fn(async () => undefined),
  })),
}));

vi.mock('@livekit/track-processors', () => ({
  supportsBackgroundProcessors: vi.fn(() => true),
  BackgroundProcessor: vi.fn((opts: { mode: string }) => ({
    name: `bg-${opts.mode}`,
    init: vi.fn(async () => undefined),
    restart: vi.fn(async () => undefined),
    destroy: vi.fn(async () => undefined),
  })),
}));

class FakeMediaStreamTrack implements MediaStreamTrack {
  public contentHint = '';
  public enabled = true;
  public readonly id: string;
  public readonly kind: 'audio' | 'video';
  public readonly label = 'Fake Track';
  public readonly muted = false;
  public onended: ((this: MediaStreamTrack, ev: Event) => void) | null = null;
  public onmute: ((this: MediaStreamTrack, ev: Event) => void) | null = null;
  public onunmute: ((this: MediaStreamTrack, ev: Event) => void) | null = null;
  public readonly readyState: MediaStreamTrackState = 'live';
  public applyConstraints = vi.fn(async (_constraints?: MediaTrackConstraints): Promise<void> => undefined);
  constructor(kind: 'audio' | 'video', id: string) {
    this.kind = kind;
    this.id = id;
  }
  public clone(): MediaStreamTrack {
    return new FakeMediaStreamTrack(this.kind, `${this.id}-clone`);
  }
  public getCapabilities(): MediaTrackCapabilities {
    return {};
  }
  public getConstraints(): MediaTrackConstraints {
    return {};
  }
  public getSettings(): MediaTrackSettings {
    return {};
  }
  public stop(): void {}
  public addEventListener(): void {}
  public removeEventListener(): void {}
  public dispatchEvent(): boolean {
    return true;
  }
}

class FakeMediaStream implements MediaStream {
  public readonly active = true;
  public readonly id = 'fake-media-stream';
  public onaddtrack: ((this: MediaStream, ev: MediaStreamTrackEvent) => void) | null = null;
  public onremovetrack: ((this: MediaStream, ev: MediaStreamTrackEvent) => void) | null = null;
  private readonly tracks: MediaStreamTrack[];
  constructor(tracks: MediaStreamTrack[] = []) {
    this.tracks = tracks;
  }
  public addTrack(track: MediaStreamTrack): void {
    this.tracks.push(track);
  }
  public clone(): MediaStream {
    return new FakeMediaStream([...this.tracks]);
  }
  public getAudioTracks(): MediaStreamTrack[] {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  public getTrackById(trackId: string): MediaStreamTrack | null {
    return this.tracks.find((t) => t.id === trackId) ?? null;
  }
  public getTracks(): MediaStreamTrack[] {
    return [...this.tracks];
  }
  public getVideoTracks(): MediaStreamTrack[] {
    return this.tracks.filter((t) => t.kind === 'video');
  }
  public removeTrack(track: MediaStreamTrack): void {
    const idx = this.tracks.indexOf(track);
    if (idx >= 0) {
      this.tracks.splice(idx, 1);
    }
  }
  public addEventListener(): void {}
  public removeEventListener(): void {}
  public dispatchEvent(): boolean {
    return true;
  }
}

if (typeof globalThis.MediaStream === 'undefined') {
  globalThis.MediaStream = FakeMediaStream;
}

class FakeLocalAudioTrackPublication extends TrackPublication {
  public readonly isLocal = true;
  private readonly localAudio: LocalAudioTrack;
  constructor(audioTrack: LocalAudioTrack) {
    super(Track.Kind.Audio, 'pub-mic-1', 'mic');
    this.localAudio = audioTrack;
    this.setTrack(audioTrack);
  }
  public override get audioTrack(): LocalAudioTrack {
    return this.localAudio;
  }
  public override get isMuted(): boolean {
    return false;
  }
}

interface FakeAudioTrackHarness {
  Track: LocalAudioTrack;
  SetProcessor: ReturnType<typeof vi.fn>;
  StopProcessor: ReturnType<typeof vi.fn>;
  ApplyConstraints: ReturnType<typeof vi.fn>;
}

function makeFakeAudioTrack(): FakeAudioTrackHarness {
  const rawTrack = new FakeMediaStreamTrack('audio', 'mic-1');
  const track = new LocalAudioTrack(rawTrack);
  const setProcessor = vi.spyOn(track, 'setProcessor').mockResolvedValue(undefined);
  const stopProcessor = vi.spyOn(track, 'stopProcessor').mockResolvedValue(undefined);
  return {
    Track: track,
    SetProcessor: setProcessor,
    StopProcessor: stopProcessor,
    ApplyConstraints: rawTrack.applyConstraints,
  };
}

function makeFakeVideoTrack(): { Track: LocalVideoTrack; SetProcessor: ReturnType<typeof vi.fn>; StopProcessor: ReturnType<typeof vi.fn> } {
  const rawTrack = new FakeMediaStreamTrack('video', 'cam-1');
  const track = new LocalVideoTrack(rawTrack);
  const setProcessor = vi.spyOn(track, 'setProcessor').mockResolvedValue(undefined);
  const stopProcessor = vi.spyOn(track, 'stopProcessor').mockResolvedValue(undefined);
  return { Track: track, SetProcessor: setProcessor, StopProcessor: stopProcessor };
}

describe('livekit-effects: Krisp-to-RNNoise AudioWorklet fallback (D1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('IsLiveKitCloudServerUrl & DetectKrispLicenseAvailable', () => {
    it('recognizes LiveKit Cloud hostnames and rejects self-hosted URLs', () => {
      expect(IsLiveKitCloudServerUrl('wss://acme.livekit.cloud')).toBe(true);
      expect(IsLiveKitCloudServerUrl('https://dev.livekit.run')).toBe(true);
      expect(IsLiveKitCloudServerUrl('wss://livekit.internal.company.com')).toBe(false);
      expect(IsLiveKitCloudServerUrl('ws://localhost:7880')).toBe(false);
      expect(IsLiveKitCloudServerUrl('')).toBe(false);
      expect(IsLiveKitCloudServerUrl(undefined)).toBe(false);
    });

    it('respects explicit HasKrispLicense overrides over URL heuristics', () => {
      expect(DetectKrispLicenseAvailable({ ServerUrl: 'wss://acme.livekit.cloud', HasKrispLicense: false })).toBe(false);
      expect(DetectKrispLicenseAvailable({ ServerUrl: 'wss://selfhosted.org', HasKrispLicense: true })).toBe(true);
      expect(DetectKrispLicenseAvailable({ ServerUrl: 'wss://selfhosted.org', ForceKrisp: true })).toBe(true);
    });
  });

  describe('ApplyNoiseFilterWithFallback', () => {
    it('uses Krisp when connected to LiveKit Cloud and Krisp is supported', async () => {
      const harness = makeFakeAudioTrack();
      const result = await ApplyNoiseFilterWithFallback(harness.Track, true, {
        ServerUrl: 'wss://myorg.livekit.cloud',
      });
      expect(result.Applied).toBe(true);
      expect(result.Backend).toBe('krisp');
      expect(harness.SetProcessor).toHaveBeenCalledTimes(1);
    });

    it('falls back seamlessly to OSS RNNoise AudioWorklet + WebRTC noiseSuppression:true on self-hosted LiveKit', async () => {
      const harness = makeFakeAudioTrack();
      const rnnoiseProcessor: TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> = {
        name: RNNOISE_WORKLET_PROCESSOR_NAME,
        init: vi.fn(async () => undefined),
        restart: vi.fn(async () => undefined),
        destroy: vi.fn(async () => undefined),
      };
      const result = await ApplyNoiseFilterWithFallback(harness.Track, true, {
        ServerUrl: 'wss://meet.selfhosted.org:7880',
        RnnoiseWorkletFactory: async () => rnnoiseProcessor,
      });

      expect(result.Applied).toBe(true);
      expect(result.Backend).toBe('rnnoise-worklet');
      expect(result.FallbackReason).toMatch(/self-hosted|krisp/i);
      expect(harness.ApplyConstraints).toHaveBeenCalledWith({
        noiseSuppression: true,
        echoCancellation: true,
        autoGainControl: true,
      });
      expect(harness.SetProcessor).toHaveBeenCalledWith(rnnoiseProcessor);
    });

    it('falls back to RNNoise AudioWorklet when Krisp reports unsupported or throws license error', async () => {
      const krispMod = await import('@livekit/krisp-noise-filter');
      vi.mocked(krispMod.isKrispNoiseFilterSupported).mockReturnValueOnce(false);

      const harness = makeFakeAudioTrack();
      const result = await ApplyNoiseFilterWithFallback(harness.Track, true, {
        ServerUrl: 'wss://acme.livekit.cloud',
      });
      expect(result.Applied).toBe(true);
      expect(result.Backend).toBe('rnnoise-worklet');
      expect(result.FallbackReason).toContain('unsupported');
      expect(harness.SetProcessor).toHaveBeenCalledTimes(1);
      const installed = harness.SetProcessor.mock.calls[0]?.[0];
      expect(installed?.name).toBe(new RnnoiseAudioWorkletProcessor().Name);
    });

    it('falls back to WebRTC native noiseSuppression:true when AudioWorklet processor fails', async () => {
      const harness = makeFakeAudioTrack();
      const result = await ApplyNoiseFilterWithFallback(harness.Track, true, {
        ServerUrl: 'wss://meet.selfhosted.org',
        RnnoiseWorkletFactory: async () => {
          throw new Error('AudioWorklet unsupported');
        },
      });
      expect(result.Applied).toBe(true);
      expect(result.Backend).toBe('webrtc-native');
      expect(harness.ApplyConstraints).toHaveBeenCalledWith({
        noiseSuppression: true,
        echoCancellation: true,
        autoGainControl: true,
      });
    });

    it('stops active processor when disabled and returns Backend=none', async () => {
      const harness = makeFakeAudioTrack();
      const result = await ApplyNoiseFilterWithFallback(harness.Track, false);
      expect(result).toEqual({ Applied: true, Backend: 'none' });
      expect(harness.StopProcessor).toHaveBeenCalledOnce();
      expect(await ApplyNoiseFilter(harness.Track, false)).toBe(true);
    });
  });

  describe('ApplyBackgroundEffect', () => {
    it('applies blur and virtual background images and clears with none', async () => {
      const video = makeFakeVideoTrack();
      expect(await ApplyBackgroundEffect(video.Track, { Kind: 'blur', Radius: 12 })).toBe(true);
      expect(await ApplyBackgroundEffect(video.Track, { Kind: 'image', ImageUrl: 'https://cdn.example/bg.jpg' })).toBe(true);
      expect(await ApplyBackgroundEffect(video.Track, { Kind: 'none' })).toBe(true);
      expect(video.SetProcessor).toHaveBeenCalledTimes(2);
      expect(video.StopProcessor).toHaveBeenCalledTimes(1);
    });
  });

  describe('LiveKitRoomController noise filter integration', () => {
    it('surfaces NoiseFilterBackend=rnnoise-worklet on self-hosted rooms via state and noiseFilterChanged event', async () => {
      const fakeSdk = new FakeLiveKitRoomSdk('selfhosted-room');
      const sdk: ILiveKitRoomSdk = fakeSdk;
      const micHarness = makeFakeAudioTrack();
      vi.spyOn(sdk.localParticipant, 'getTrackPublication').mockReturnValue(
        new FakeLocalAudioTrackPublication(micHarness.Track),
      );

      const controller = new LiveKitRoomController({ RoomFactory: () => fakeSdk });
      const events: Array<{ Enabled: boolean; Backend?: string }> = [];
      controller.Events.On('noiseFilterChanged', (evt) => events.push({ Enabled: evt.Enabled, Backend: evt.Backend }));

      await controller.Connect('wss://selfhosted.livekit.local', 'token');
      const applied = await controller.SetNoiseFilterEnabled(true);

      expect(applied).toBe(true);
      expect(controller.State.NoiseFilterEnabled).toBe(true);
      expect(controller.State.NoiseFilterBackend).toBe('rnnoise-worklet');
      expect(events).toEqual([{ Enabled: true, Backend: 'rnnoise-worklet' }]);
    });
  });
});
