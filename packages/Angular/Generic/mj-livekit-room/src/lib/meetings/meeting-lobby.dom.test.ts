import '@angular/compiler';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BehaviorSubject } from 'rxjs';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { renderComponentFixture, query, queryAll } from '@memberjunction/ng-test-utils';
import { LOCAL_MEDIA_CONTROLLER_FACTORY } from '@memberjunction/ng-realtime-media';
import {
  GREEN_ROOM_DEFAULTS_PREF_KEY,
  type GreenRoomAudioContextLike,
  type ILocalMediaController,
  type LocalMediaKind,
  type LocalMediaResult,
  type LocalMediaState,
  type MediaDevice,
} from '@memberjunction/ai-realtime-client/media';
import type { MeetingInfo } from '@memberjunction/graphql-dataprovider';
import type {
  ILiveKitPreviewBackgroundEffects,
  LiveKitBackgroundEffect,
  LiveKitPreviewEffectResult,
} from '@memberjunction/livekit-room-core';
import {
  GREEN_ROOM_EFFECTS_UNSUPPORTED_HINT,
  GREEN_ROOM_PREVIEW_EFFECTS_FACTORY,
  MJMeetingLobbyComponent,
  type MJMeetingLobbyJoinPrefs,
} from './meeting-lobby.component';

const SAMPLE_MEETING: MeetingInfo = {
  ID: 'mtg-greenroom-1',
  Title: 'Architecture Review',
  Description: 'Green room hardware & defaults test',
  HostUserID: 'user-host-1',
  HostUserName: 'Alice Host',
  RoomName: 'mj-mtg-greenroom-1',
  Status: 'Scheduled',
  AllowGuestAccess: false,
  AllowPhoneDialIn: true,
  DialInPhoneNumber: '+1-555-0100',
  DialInCode: '9988',
  Participants: [],
};

function makeFakeMediaController(): ILocalMediaController {
  const devices: MediaDevice[] = [
    { DeviceID: 'mic-1', Kind: 'microphone', Label: 'Desk Mic', GroupID: 'g1' },
    { DeviceID: 'cam-1', Kind: 'camera', Label: 'Built-in Camera', GroupID: 'g2' },
  ];
  const stateSubject = new BehaviorSubject<LocalMediaState>({
    Devices: devices,
    Microphone: { Status: 'off' },
    Camera: { Status: 'off' },
  });
  return {
    State$: stateSubject.asObservable(),
    get State() {
      return stateSubject.value;
    },
    GetStream: vi.fn(() => null),
    RefreshDevices: vi.fn(async () => devices),
    Start: vi.fn(async (kind: LocalMediaKind, deviceId?: string) => {
      const next =
        kind === 'microphone'
          ? { ...stateSubject.value, Microphone: { Status: 'live' as const, DeviceID: deviceId ?? 'mic-1', Muted: false } }
          : { ...stateSubject.value, Camera: { Status: 'live' as const, DeviceID: deviceId ?? 'cam-1', Muted: false } };
      stateSubject.next(next);
      return { Status: 'started' as const, DeviceID: deviceId ?? (kind === 'microphone' ? 'mic-1' : 'cam-1') } as LocalMediaResult;
    }),
    SwitchDevice: vi.fn(async (kind: LocalMediaKind, deviceId: string) => {
      return { Status: 'started' as const, DeviceID: deviceId } as LocalMediaResult;
    }),
    Stop: vi.fn((kind: LocalMediaKind) => {
      const next =
        kind === 'microphone'
          ? { ...stateSubject.value, Microphone: { Status: 'off' as const } }
          : { ...stateSubject.value, Camera: { Status: 'off' as const } };
      stateSubject.next(next);
    }),
    Dispose: vi.fn(),
  };
}

/** A fake camera MediaStream whose video track can be swapped, like LocalMediaController's kept-across-switch stream. */
function makeFakeCameraStream(trackId: string): { Stream: MediaStream; Swap(nextId: string): MediaStreamTrack; Track(): MediaStreamTrack } {
  let track = { id: trackId, kind: 'video', readyState: 'live' } as Partial<MediaStreamTrack> as MediaStreamTrack;
  const stream = {
    id: `stream-${trackId}`,
    getVideoTracks: () => [track],
    getAudioTracks: () => [],
    getTracks: () => [track],
  } as Partial<MediaStream> as MediaStream;
  return {
    Stream: stream,
    Swap(nextId: string) {
      track = { id: nextId, kind: 'video', readyState: 'live' } as Partial<MediaStreamTrack> as MediaStreamTrack;
      return track;
    },
    Track: () => track,
  };
}

/** Controller whose camera Start/SwitchDevice yields a real-shaped stream, reporting model-accurate `'on'` status. */
function makeCameraMediaController(camera: ReturnType<typeof makeFakeCameraStream>): ILocalMediaController {
  const devices: MediaDevice[] = [
    { DeviceID: 'mic-1', Kind: 'microphone', Label: 'Desk Mic', GroupID: 'g1' },
    { DeviceID: 'cam-1', Kind: 'camera', Label: 'Built-in Camera', GroupID: 'g2' },
    { DeviceID: 'cam-2', Kind: 'camera', Label: 'USB Camera', GroupID: 'g3' },
  ];
  const state = new BehaviorSubject<LocalMediaState>({ Devices: devices, Microphone: { Status: 'off' }, Camera: { Status: 'off' } });
  const setKind = (kind: LocalMediaKind, next: LocalMediaState['Camera']): void => {
    state.next(kind === 'camera' ? { ...state.value, Camera: next } : { ...state.value, Microphone: next });
  };
  return {
    State$: state.asObservable(),
    get State() {
      return state.value;
    },
    GetStream: vi.fn(() => null),
    RefreshDevices: vi.fn(async () => devices),
    Start: vi.fn(async (kind: LocalMediaKind, deviceId?: string) => {
      setKind(kind, { Status: 'on', DeviceID: deviceId ?? (kind === 'camera' ? 'cam-1' : 'mic-1') });
      return { Status: 'started', Stream: camera.Stream } as LocalMediaResult;
    }),
    SwitchDevice: vi.fn(async (kind: LocalMediaKind, deviceId: string) => {
      camera.Swap(`${deviceId}-track`);
      setKind(kind, { Status: 'on', DeviceID: deviceId });
      return { Status: 'started', Stream: camera.Stream } as LocalMediaResult;
    }),
    Stop: vi.fn((kind: LocalMediaKind) => setKind(kind, { Status: 'off' })),
    Dispose: vi.fn(),
  };
}

/** Fake preview effects pipeline: records Apply calls and returns a processed stream per raw track. */
class FakePreviewEffects implements ILiveKitPreviewBackgroundEffects {
  public readonly Calls: Array<{ Raw: MediaStreamTrack | null; Effect: LiveKitBackgroundEffect }> = [];
  public readonly Dispose = vi.fn(async () => undefined);
  public readonly Processed = new Map<MediaStreamTrack, MediaStream>();
  public constructor(private readonly supported = true) {}
  public async Apply(raw: MediaStreamTrack | null, effect: LiveKitBackgroundEffect): Promise<LiveKitPreviewEffectResult> {
    this.Calls.push({ Raw: raw, Effect: effect });
    if (!raw || effect.Kind === 'none') {
      return { Stream: null, Status: 'none' };
    }
    if (!this.supported) {
      return { Stream: null, Status: 'unsupported' };
    }
    let processed = this.Processed.get(raw);
    if (!processed) {
      processed = { id: `processed-${raw.id}`, getVideoTracks: () => [] } as Partial<MediaStream> as MediaStream;
      this.Processed.set(raw, processed);
    }
    return { Stream: processed, Status: 'applied' };
  }
  public get LastCall(): { Raw: MediaStreamTrack | null; Effect: LiveKitBackgroundEffect } | undefined {
    return this.Calls[this.Calls.length - 1];
  }
}

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

function streamOf(source: { Kind: string; Stream?: MediaStream } | null): MediaStream | null {
  return source && source.Kind === 'stream' ? (source.Stream ?? null) : null;
}

describe('MJMeetingLobbyComponent Green Room & UserInfoEngine persistence (DOM)', () => {
  const settingsMap = new Map<string, string>();
  let getSettingSpy: ReturnType<typeof vi.spyOn>;
  let setSettingDebouncedSpy: ReturnType<typeof vi.spyOn>;
  let wakeLockRelease: ReturnType<typeof vi.fn>;
  let wakeLockRequest: ReturnType<typeof vi.fn>;
  let originalWakeLock: PropertyDescriptor | undefined;
  let originalMediaDevices: PropertyDescriptor | undefined;
  let originalAudioContext: typeof globalThis.AudioContext | undefined;

  beforeEach(() => {
    settingsMap.clear();
    getSettingSpy = vi
      .spyOn(UserInfoEngine.Instance, 'GetSetting')
      .mockImplementation((key: string) => settingsMap.get(key));
    setSettingDebouncedSpy = vi
      .spyOn(UserInfoEngine.Instance, 'SetSettingDebounced')
      .mockImplementation((key: string, value: string) => {
        settingsMap.set(key, value);
      });

    wakeLockRelease = vi.fn(async () => undefined);
    wakeLockRequest = vi.fn(async () => ({
      released: false,
      release: wakeLockRelease,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    originalWakeLock = Object.getOwnPropertyDescriptor(navigator, 'wakeLock');
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: wakeLockRequest },
    });

    originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices: vi.fn(async () => [
          { kind: 'audiooutput', deviceId: 'spk-headset', label: 'USB Headset', groupId: 'g-spk' },
          { kind: 'audiooutput', deviceId: 'spk-hdmi', label: 'Studio Monitor', groupId: 'g-hdmi' },
        ]),
      },
    });

    originalAudioContext = globalThis.AudioContext;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalWakeLock) {
      Object.defineProperty(navigator, 'wakeLock', originalWakeLock);
    } else {
      Reflect.deleteProperty(navigator, 'wakeLock');
    }
    if (originalMediaDevices) {
      Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
    } else {
      Reflect.deleteProperty(navigator, 'mediaDevices');
    }
    if (originalAudioContext) {
      globalThis.AudioContext = originalAudioContext;
    } else {
      Reflect.deleteProperty(globalThis, 'AudioContext');
    }
  });

  it('renders live <mj-camera-check>, loads UserInfoEngine defaults, and eliminates legacy placeholder box', async () => {
    settingsMap.set(
      GREEN_ROOM_DEFAULTS_PREF_KEY,
      JSON.stringify({
        MicrophoneOn: false,
        CameraOn: true,
        MicrophoneDeviceID: 'mic-1',
        CameraDeviceID: 'cam-1',
        SpeakerDeviceID: 'spk-headset',
        BackgroundEffect: 'blur',
        BackgroundImageUrl: null,
        NoiseFilterEnabled: false,
      })
    );

    const mediaCtrl = makeFakeMediaController();
    const fixture = renderComponentFixture(MJMeetingLobbyComponent, {
      providers: [{ provide: LOCAL_MEDIA_CONTROLLER_FACTORY, useValue: () => mediaCtrl }],
      inputs: { Meeting: SAMPLE_MEETING },
    });
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(getSettingSpy).toHaveBeenCalledWith(GREEN_ROOM_DEFAULTS_PREF_KEY);
    expect(query(fixture, 'mj-camera-check')).not.toBeNull();
    expect(query(fixture, '.mj-mtg-lobby__video-placeholder')).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('Camera is enabled');

    expect(fixture.componentInstance.StartWithAudio).toBe(false);
    expect(fixture.componentInstance.StartWithVideo).toBe(true);
    expect(fixture.componentInstance.BackgroundMode).toBe('blur');
    expect(fixture.componentInstance.NoiseFilterEnabled).toBe(false);
    expect(fixture.componentInstance.SpeakerDevices).toHaveLength(2);

    // Wake Lock acquired on mount and cleanly released on destroy
    expect(wakeLockRequest).toHaveBeenCalledWith('screen');
    fixture.destroy();
    await Promise.resolve();
    expect(wakeLockRelease).toHaveBeenCalled();
  });

  it('tests speaker output via setSinkId, toggles effects/noise, unlocks iOS audio, and persists to UserInfoEngine', async () => {
    const mediaCtrl = makeFakeMediaController();
    const setSinkIdSpy = vi.fn(async () => undefined);
    const audioElPlaySpy = vi.fn(async () => undefined);
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = originalCreateElement(tagName);
      if (tagName.toLowerCase() === 'audio') {
        Object.assign(el, {
          setSinkId: setSinkIdSpy,
          play: audioElPlaySpy,
          pause: vi.fn(),
        });
      }
      return el;
    });

    const channelData = new Float32Array(1);
    const fakeBuffer: AudioBuffer = {
      duration: 1 / 22050,
      length: 1,
      numberOfChannels: 1,
      sampleRate: 22050,
      copyFromChannel: vi.fn(),
      copyToChannel: vi.fn(),
      getChannelData: vi.fn(() => channelData),
    };
    class MockAudioContext implements GreenRoomAudioContextLike {
      public readonly state: AudioContextState = 'running';
      public readonly currentTime = 0;
      public readonly destination = {};
      public readonly resume = vi.fn(async () => undefined);
      public readonly close = vi.fn(async () => undefined);
      public readonly createBuffer = vi.fn(() => fakeBuffer);
      public readonly createBufferSource = vi.fn(() => ({ buffer: null as AudioBuffer | null, connect: vi.fn(), start: vi.fn() }));
      public readonly createOscillator = vi.fn(() => ({
        type: 'sine' as OscillatorType,
        frequency: { setValueAtTime: vi.fn() },
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null as (() => void) | null,
      }));
      public readonly createGain = vi.fn(() => ({
        gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
      }));
      public readonly createMediaStreamDestination = vi.fn(() => ({ stream: {} as MediaStream }));
    }
    Reflect.set(globalThis, 'AudioContext', MockAudioContext);

    // Simulate iPhone user agent so iOS audio unlock banner renders
    const uaSpy = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)');

    const fixture = renderComponentFixture(MJMeetingLobbyComponent, {
      providers: [{ provide: LOCAL_MEDIA_CONTROLLER_FACTORY, useValue: () => mediaCtrl }],
      inputs: { Meeting: SAMPLE_MEETING },
    });
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    // iOS audio unlock prompt present and interactive
    const iosBanner = query(fixture, '[data-testid="greenroom-ios-unlock-banner"]');
    expect(iosBanner).not.toBeNull();
    (query(fixture, '[data-testid="greenroom-ios-unlock-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
    expect(fixture.componentInstance.IosAudioUnlocked).toBe(true);
    expect(query(fixture, '[data-testid="greenroom-ios-unlock-banner"]')).toBeNull();
    uaSpy.mockRestore();

    // Speaker selection + Test Speaker tone with setSinkId
    fixture.componentInstance.OnSpeakerSelected('spk-hdmi');
    const testHandle = await fixture.componentInstance.TestSpeaker();
    await testHandle.Finished;
    fixture.detectChanges();
    expect(setSinkIdSpy).toHaveBeenCalledWith('spk-hdmi');
    expect(query(fixture, '[data-testid="greenroom-speaker-status"]')?.textContent).toContain('selected speaker');

    // Effect & noise filter toggles persist via UserInfoEngine.Instance.SetSettingDebounced
    (query(fixture, '[data-testid="greenroom-bg-studio"]') as HTMLButtonElement).click();
    (query(fixture, '[data-testid="greenroom-noise-toggle"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(fixture.componentInstance.BackgroundMode).toBe('image');
    expect(fixture.componentInstance.NoiseFilterEnabled).toBe(false);
    expect(queryAll(fixture, '[data-testid="greenroom-bg-presets"] button').length).toBeGreaterThan(0);

    // Join emits full JoinPrefsConfirmed and JoinConfirmed, persists to UserInfoEngine, and releases WakeLock
    const prefsSpy = vi.fn();
    fixture.componentInstance.JoinPrefsConfirmed.subscribe((p: MJMeetingLobbyJoinPrefs) => prefsSpy(p));
    (query(fixture, '[data-testid="greenroom-join-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();

    expect(prefsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        speakerDeviceId: 'spk-hdmi',
        noiseFilterEnabled: false,
        backgroundEffect: expect.objectContaining({ Kind: 'image' }),
      })
    );
    expect(setSettingDebouncedSpy).toHaveBeenCalledWith(
      GREEN_ROOM_DEFAULTS_PREF_KEY,
      expect.stringContaining('"SpeakerDeviceID":"spk-hdmi"')
    );
    // The join can still fail: the Green Room keeps its wake lock and preview until it is torn down (H1-R2).
    expect(wakeLockRelease).not.toHaveBeenCalled();
    fixture.destroy();
    await Promise.resolve();
    expect(wakeLockRelease).toHaveBeenCalled();
  });

  it('contains zero window.localStorage or sessionStorage references in meeting-lobby.component.ts (no-localStorage)', () => {
    const source = readFileSync(resolve(__dirname, 'meeting-lobby.component.ts'), 'utf8');
    expect(source).not.toMatch(/\blocalStorage\b/);
    expect(source).not.toMatch(/\bsessionStorage\b/);
    expect(source).toContain('UserInfoEngine');
  });

  describe('live background effects on the Green Room preview camera', () => {
    let playSpy: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => undefined);
      settingsMap.set(
        GREEN_ROOM_DEFAULTS_PREF_KEY,
        JSON.stringify({ MicrophoneOn: false, CameraOn: true, BackgroundEffect: 'none', NoiseFilterEnabled: true })
      );
    });
    afterEach(() => playSpy.mockRestore());

    async function renderLobby(effects: FakePreviewEffects, camera = makeFakeCameraStream('cam-1-track')) {
      const mediaCtrl = makeCameraMediaController(camera);
      const fixture = renderComponentFixture(MJMeetingLobbyComponent, {
        providers: [
          { provide: LOCAL_MEDIA_CONTROLLER_FACTORY, useValue: () => mediaCtrl },
          { provide: GREEN_ROOM_PREVIEW_EFFECTS_FACTORY, useValue: () => effects },
        ],
        inputs: { Meeting: SAMPLE_MEETING },
      });
      await flushAsync();
      fixture.detectChanges();
      return { fixture, camera, mediaCtrl };
    }

    it('applies Blur and Virtual BG to the live preview track, feeds the processed stream to mj-camera-check, and clears on Off', async () => {
      const effects = new FakePreviewEffects();
      const { fixture, camera } = await renderLobby(effects);
      const lobby = fixture.componentInstance;
      expect(streamOf(lobby.EffectivePreviewCameraSource)).toBe(camera.Stream);

      (query(fixture, '[data-testid="greenroom-bg-blur"]') as HTMLButtonElement).click();
      await flushAsync();
      fixture.detectChanges();
      expect(effects.LastCall).toEqual({ Raw: camera.Track(), Effect: { Kind: 'blur' } });
      const processed = effects.Processed.get(camera.Track());
      expect(processed).toBeDefined();
      expect(streamOf(lobby.EffectivePreviewCameraSource)).toBe(processed);
      expect(lobby.PreviewEffectStatus).toBe('applied');

      (query(fixture, '[data-testid="greenroom-bg-studio"]') as HTMLButtonElement).click();
      await flushAsync();
      fixture.detectChanges();
      const imageEffect = effects.LastCall?.Effect;
      expect(imageEffect?.Kind).toBe('image');
      expect(imageEffect && imageEffect.Kind === 'image' ? imageEffect.ImageUrl : '').toContain('data:image/svg+xml');
      expect(streamOf(lobby.EffectivePreviewCameraSource)).toBe(processed);

      // Choosing a different preset re-applies with that backdrop.
      const presetButtons = queryAll(fixture, '[data-testid="greenroom-bg-presets"] button') as HTMLButtonElement[];
      presetButtons[1].click();
      await flushAsync();
      expect(effects.LastCall?.Effect).toEqual({ Kind: 'image', ImageUrl: lobby.VirtualBackgroundPresets[1].ImageUrl });

      (query(fixture, '[data-testid="greenroom-bg-none"]') as HTMLButtonElement).click();
      await flushAsync();
      fixture.detectChanges();
      expect(effects.LastCall?.Effect).toEqual({ Kind: 'none' });
      expect(streamOf(lobby.EffectivePreviewCameraSource)).toBe(camera.Stream);
      expect(lobby.PreviewEffectStatus).toBe('none');
      expect(query(fixture, '[data-testid="greenroom-effects-hint"]')).toBeNull();

      fixture.destroy();
      expect(effects.Dispose).toHaveBeenCalledTimes(1);
    });

    it('applies a saved Blur preference as soon as the preview camera starts', async () => {
      settingsMap.set(
        GREEN_ROOM_DEFAULTS_PREF_KEY,
        JSON.stringify({ MicrophoneOn: false, CameraOn: true, BackgroundEffect: 'blur', NoiseFilterEnabled: true })
      );
      const effects = new FakePreviewEffects();
      const { fixture, camera } = await renderLobby(effects);
      expect(effects.Calls.some((c) => c.Raw === camera.Track() && c.Effect.Kind === 'blur')).toBe(true);
      expect(streamOf(fixture.componentInstance.EffectivePreviewCameraSource)).toBe(effects.Processed.get(camera.Track()));
      fixture.destroy();
    });

    it('re-applies to the new track on camera switch and releases on camera off', async () => {
      const effects = new FakePreviewEffects();
      const { fixture, camera } = await renderLobby(effects);
      const lobby = fixture.componentInstance;
      lobby.OnBackgroundModeChange('blur');
      await flushAsync();
      const firstTrack = camera.Track();

      lobby.OnCameraCheckDeviceSelected({ Kind: 'camera', DeviceID: 'cam-2' });
      await flushAsync();
      const secondTrack = camera.Track();
      expect(secondTrack).not.toBe(firstTrack);
      expect(effects.LastCall).toEqual({ Raw: secondTrack, Effect: { Kind: 'blur' } });
      expect(streamOf(lobby.EffectivePreviewCameraSource)).toBe(effects.Processed.get(secondTrack));

      lobby.ToggleVideo();
      await flushAsync();
      expect(effects.LastCall).toEqual({ Raw: null, Effect: { Kind: 'blur' } });
      expect(lobby.EffectivePreviewCameraSource).toBeNull();
      fixture.destroy();
    });

    it('keeps the preview and effects alive on Join until the join succeeds (H1-R2)', async () => {
      const joinEffects = new FakePreviewEffects();
      const joined = await renderLobby(joinEffects);
      joined.fixture.componentInstance.OnBackgroundModeChange('blur');
      await flushAsync();
      joined.fixture.componentInstance.OnJoin();
      // The join may still fail: the Green Room keeps a WORKING preview.
      expect(joinEffects.Dispose).not.toHaveBeenCalled();
      expect(joined.fixture.componentInstance.PreviewEffectStatus).toBe('applied');
      // The successful transition to the live room destroys the lobby, which releases everything.
      joined.fixture.destroy();
      expect(joinEffects.Dispose).toHaveBeenCalledTimes(1);
    });

    it('ReleasePreview releases the effects pipeline explicitly', async () => {
      const joinEffects = new FakePreviewEffects();
      const joined = await renderLobby(joinEffects);
      joined.fixture.componentInstance.OnBackgroundModeChange('blur');
      await flushAsync();
      joined.fixture.componentInstance.ReleasePreview();
      expect(joinEffects.Dispose).toHaveBeenCalledTimes(1);
      expect(streamOf(joined.fixture.componentInstance.EffectivePreviewCameraSource)).toBe(joined.camera.Stream);
      expect(joined.fixture.componentInstance.PreviewEffectStatus).toBe('none');
      joined.fixture.destroy();
    });

    it('ignores a second Join while the host join is in flight (Joining)', async () => {
      const joined = await renderLobby(new FakePreviewEffects());
      const lobby = joined.fixture.componentInstance;
      const events: boolean[] = [];
      lobby.JoinConfirmed.subscribe(() => events.push(true));
      lobby.Joining = true;
      lobby.OnJoin();
      expect(events).toEqual([]);
      lobby.Joining = false;
      lobby.OnJoin();
      expect(events).toEqual([true]);
      joined.fixture.destroy();
    });

    it('releases the effects pipeline on Back', async () => {
      const backEffects = new FakePreviewEffects();
      const back = await renderLobby(backEffects);
      back.fixture.componentInstance.OnBackgroundModeChange('image');
      await flushAsync();
      back.fixture.componentInstance.OnBack();
      expect(backEffects.Dispose).toHaveBeenCalledTimes(1);
      back.fixture.destroy();
    });

    it('degrades gracefully when background processors are unsupported: raw camera stays visible with a hint', async () => {
      const effects = new FakePreviewEffects(false);
      const { fixture, camera } = await renderLobby(effects);
      (query(fixture, '[data-testid="greenroom-bg-blur"]') as HTMLButtonElement).click();
      await flushAsync();
      fixture.detectChanges();

      const lobby = fixture.componentInstance;
      expect(lobby.BackgroundMode).toBe('blur');
      expect(lobby.PreviewEffectStatus).toBe('unsupported');
      expect(streamOf(lobby.EffectivePreviewCameraSource)).toBe(camera.Stream);
      expect(query(fixture, '[data-testid="greenroom-effects-hint"]')?.textContent).toContain(GREEN_ROOM_EFFECTS_UNSUPPORTED_HINT);

      (query(fixture, '[data-testid="greenroom-bg-none"]') as HTMLButtonElement).click();
      await flushAsync();
      fixture.detectChanges();
      expect(query(fixture, '[data-testid="greenroom-effects-hint"]')).toBeNull();
      fixture.destroy();
    });

    it('ignores a stale effect result that resolves after a newer selection', async () => {
      const camera = makeFakeCameraStream('cam-1-track');
      const resolvers: Array<(r: LiveKitPreviewEffectResult) => void> = [];
      const slow: ILiveKitPreviewBackgroundEffects = {
        Apply: vi.fn(
          (_raw: MediaStreamTrack | null, _effect: LiveKitBackgroundEffect) =>
            new Promise<LiveKitPreviewEffectResult>((resolve) => resolvers.push(resolve))
        ),
        Dispose: vi.fn(async () => undefined),
      };
      const mediaCtrl = makeCameraMediaController(camera);
      const fixture = renderComponentFixture(MJMeetingLobbyComponent, {
        providers: [
          { provide: LOCAL_MEDIA_CONTROLLER_FACTORY, useValue: () => mediaCtrl },
          { provide: GREEN_ROOM_PREVIEW_EFFECTS_FACTORY, useValue: () => slow },
        ],
        inputs: { Meeting: SAMPLE_MEETING },
      });
      await flushAsync();
      const lobby = fixture.componentInstance;
      lobby.OnBackgroundModeChange('blur');
      lobby.OnBackgroundModeChange('none');
      const staleBlur = { id: 'stale' } as Partial<MediaStream> as MediaStream;
      // Resolve every pending request out of order: the blur result arrives last.
      const pending = [...resolvers];
      pending[pending.length - 1]({ Stream: null, Status: 'none' });
      pending[pending.length - 2]({ Stream: staleBlur, Status: 'applied' });
      await flushAsync();
      expect(streamOf(lobby.EffectivePreviewCameraSource)).toBe(camera.Stream);
      fixture.destroy();
    });
  });
});
