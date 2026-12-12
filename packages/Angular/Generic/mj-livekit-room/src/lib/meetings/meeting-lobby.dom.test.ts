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
import { MJMeetingLobbyComponent, type MJMeetingLobbyJoinPrefs } from './meeting-lobby.component';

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
    (query(fixture, '[data-testid="greenroom-bg-virtual"]') as HTMLButtonElement).click();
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
    expect(wakeLockRelease).toHaveBeenCalled();
    fixture.destroy();
  });

  it('contains zero window.localStorage or sessionStorage references in meeting-lobby.component.ts (no-localStorage)', () => {
    const source = readFileSync(resolve(__dirname, 'meeting-lobby.component.ts'), 'utf8');
    expect(source).not.toMatch(/\blocalStorage\b/);
    expect(source).not.toMatch(/\bsessionStorage\b/);
    expect(source).toContain('UserInfoEngine');
  });
});
