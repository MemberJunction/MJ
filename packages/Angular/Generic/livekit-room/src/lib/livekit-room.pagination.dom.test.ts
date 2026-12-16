import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { BehaviorSubject, EMPTY } from 'rxjs';
import { Participant } from 'livekit-client';
import { renderComponentFixture, query, queryAll, clearOverlayContainers } from '@memberjunction/ng-test-utils';
import {
  LiveKitRoomEventBus,
  type ILiveKitRoomController,
  type LiveKitParticipantView,
  type LiveKitRoomState,
} from '@memberjunction/livekit-room-core';
import { LiveKitRoomComponent, LIVEKIT_ROOM_CONTROLLER_FACTORY } from './livekit-room.component';

function makePerson(identity: string, overrides: Partial<LiveKitParticipantView> = {}): LiveKitParticipantView {
  const raw = new Participant(identity, identity, identity);
  vi.spyOn(raw, 'getTrackPublication').mockImplementation(() => undefined);
  return {
    Identity: identity,
    DisplayName: identity,
    IsLocal: false,
    Role: 'participant',
    IsSpeaking: false,
    AudioLevel: 0,
    HasAudio: true,
    HasVideo: true,
    IsScreenSharing: false,
    ConnectionQuality: 'good',
    Raw: raw,
    ...overrides,
  };
}

function makeRoomController(initial: LiveKitRoomState) {
  const state = new BehaviorSubject<LiveKitRoomState>(initial);
  const events = new LiveKitRoomEventBus();
  const setHostSpotlight = vi.fn(async (identity: string | null) => {
    const next: LiveKitRoomState = { ...state.value, HostSpotlightIdentity: identity };
    state.next(next);
    events.Emit('stateChanged', next);
    return true;
  });

  const controller: ILiveKitRoomController = {
    Events: events,
    State$: state.asObservable(),
    TextStreams$: EMPTY,
    ByteStreams$: EMPTY,
    get State() {
      return state.value;
    },
    get Status() {
      return state.value.Status;
    },
    Connect: vi.fn(async () => undefined),
    Disconnect: vi.fn(async () => true),
    Dispose: vi.fn(),
    SetMicrophoneEnabled: vi.fn(async () => undefined),
    SetCameraEnabled: vi.fn(async () => undefined),
    SetScreenShareEnabled: vi.fn(async () => undefined),
    ChangeScreenShare: vi.fn(async () => undefined),
    ToggleMicrophone: vi.fn(async () => true),
    ToggleCamera: vi.fn(async () => true),
    ToggleScreenShare: vi.fn(async () => true),
    StartAudio: vi.fn(async () => undefined),
    SwitchDevice: vi.fn(async () => undefined),
    SetNoiseFilterEnabled: vi.fn(async () => true),
    SetBackgroundEffect: vi.fn(async () => true),
    SendData: vi.fn(async () => true),
    SendText: vi.fn(async () => true),
    StreamText: vi.fn(async () => null),
    SendFile: vi.fn(async () => true),
    RegisterRpcMethod: vi.fn(() => () => undefined),
    UnregisterRpcMethod: vi.fn(),
    PerformRpc: vi.fn(async () => ''),
    GetTelemetrySnapshot: vi.fn(() => ({
      CapturedAt: 0,
      ConnectedCount: 0,
      DisconnectedCount: 0,
      ReconnectCount: 0,
      Topics: {},
      RpcMethods: {},
    })),
    GetConnectionStats: vi.fn(async () => ({
      CapturedAt: 0,
      RttMs: 12,
      PacketLossPercent: 0,
      JitterMs: 1,
      InboundBitrateKbps: 300,
      OutboundBitrateKbps: 150,
      TotalBitrateKbps: 450,
      AudioCodec: 'opus',
      VideoCodec: 'vp8',
      CodecSummary: 'opus / vp8',
      Quality: 'good',
      HasActiveStats: true,
    })),
    SetHostSpotlight: setHostSpotlight,
  };

  return { controller, state, events, setHostSpotlight };
}

describe('LiveKitRoomComponent paginated gallery & Host Spotlight (DOM)', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 0, 1200, 800)
    );
  });

  afterEach(() => {
    clearOverlayContainers();
    vi.restoreAllMocks();
  });

  function renderGalleryRoom(count: number, overrides: Partial<LiveKitRoomState> = {}) {
    const remote = Array.from({ length: count - 1 }, (_, i) =>
      makePerson(`remote-${i + 1}`, {
        HasVideo: i % 2 === 0,
      })
    );
    const initial: LiveKitRoomState = {
      Status: 'connected',
      RoomName: 'gallery-room',
      Local: makePerson('local-host', { IsLocal: true, Role: 'host', HasVideo: true }),
      Remote: remote,
      ActiveSpeakerIdentities: [],
      LastSpokeAtByIdentity: {},
      HostSpotlightIdentity: null,
      LocalMedia: { MicrophoneEnabled: true, CameraEnabled: true, ScreenShareEnabled: false },
      AudioPlaybackBlocked: false,
      NoiseFilterEnabled: false,
      BackgroundEffect: { Kind: 'none' },
      E2EEEnabled: false,
      ...overrides,
    };
    const fake = makeRoomController(initial);
    const fixture = renderComponentFixture(LiveKitRoomComponent, {
      providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fake.controller }],
      inputs: {
        ServerUrl: 'wss://lk.example',
        Token: 'tok',
        AutoConnect: false,
        ShowPreJoin: false,
        Layout: 'grid',
        EnableGalleryToolbar: true,
        GalleryPageSize: 9,
        IsHost: true,
      },
    });
    fixture.detectChanges();
    return { fixture, fake };
  }

  it('paginates 20 participants into 9-tile pages with Prev/Next and bubbles active speakers to page 1', () => {
    const { fixture, fake } = renderGalleryRoom(20, {
      ActiveSpeakerIdentities: ['remote-19'],
      Remote: Array.from({ length: 19 }, (_, i) =>
        makePerson(`remote-${i + 1}`, {
          HasVideo: i % 2 === 0,
          IsSpeaking: i === 18,
        })
      ),
    });

    const tiles = queryAll(fixture, '.lk-room__grid-tile');
    expect(tiles).toHaveLength(9);
    const page1Names = tiles.map((t) => t.querySelector('.tile__name')?.textContent?.trim());
    expect(page1Names[0]).toBe('remote-19');
    expect(query(fixture, '[data-testid="lk-gallery-page-indicator"]')?.textContent?.trim()).toBe('1 / 3');

    (query(fixture, '[data-testid="lk-gallery-next"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(query(fixture, '[data-testid="lk-gallery-page-indicator"]')?.textContent?.trim()).toBe('2 / 3');

    fixture.componentInstance.OnGalleryPageSizeChange(16);
    fixture.detectChanges();
    expect(queryAll(fixture, '.lk-room__grid-tile')).toHaveLength(16);
    expect(query(fixture, '[data-testid="lk-gallery-page-indicator"]')?.textContent?.trim()).toBe('1 / 2');

    // Verify Host Spotlight places host-spotlighted tile first
    fixture.componentInstance.OnSetHostSpotlight('remote-14');
    fixture.detectChanges();
    expect(fake.setHostSpotlight).toHaveBeenCalledWith('remote-14');
    const afterSpot = queryAll(fixture, '.lk-room__grid-tile');
    expect(afterSpot[0].querySelector('.tile__name')?.textContent?.trim()).toBe('remote-14');
    expect(afterSpot[0].classList.contains('lk-room__grid-tile--spotlight')).toBe(true);
    fixture.destroy();
  });

  it('supports Hide Non-Video filter and forwards Green Room device & effect options on Connect', async () => {
    const { fixture, fake } = renderGalleryRoom(6);
    expect(queryAll(fixture, '.lk-room__grid-tile')).toHaveLength(6);

    (query(fixture, '[data-testid="lk-filter-hide-non-video"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    // local-host + even remote indexes (remote-1, remote-3, remote-5 => indexes 0,2,4 have video) = 4 tiles
    expect(queryAll(fixture, '.lk-room__grid-tile')).toHaveLength(4);

    // Simulate idle state before Connect() so Connect() dispatches connect options
    const idleState: LiveKitRoomState = { ...fake.state.value, Status: 'idle' };
    fake.state.next(idleState);
    fake.events.Emit('stateChanged', idleState);
    fixture.componentInstance.PreferredMicrophoneDeviceId = 'mic-studio';
    fixture.componentInstance.PreferredCameraDeviceId = 'cam-4k';
    fixture.componentInstance.PreferredSpeakerDeviceId = 'speaker-usb';
    fixture.componentInstance.EnableNoiseFilter = true;
    fixture.componentInstance.InitialBackgroundEffect = { Kind: 'blur' };
    await fixture.componentInstance.Connect();
    expect(fake.controller.Connect).toHaveBeenCalledWith(
      'wss://lk.example',
      'tok',
      expect.objectContaining({
        MicrophoneDeviceId: 'mic-studio',
        CameraDeviceId: 'cam-4k',
        SpeakerDeviceId: 'speaker-usb',
        NoiseFilterEnabled: true,
        BackgroundEffect: { Kind: 'blur' },
      })
    );
    fixture.destroy();
  });
});
