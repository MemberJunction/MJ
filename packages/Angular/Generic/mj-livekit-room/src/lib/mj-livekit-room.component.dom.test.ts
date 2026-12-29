import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BehaviorSubject, EMPTY, of, type Observable } from 'rxjs';
import { ConnectionQuality, ConnectionState, Participant, RoomEvent, Track, type RoomEventCallbacks } from 'livekit-client';
import { ChangeDetectorRef, ErrorHandler, type Provider } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { renderComponentFixture, clearOverlayContainers, overlayQueryAll } from '@memberjunction/ng-test-utils';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { GraphQLDataProvider, GraphQLLiveKitClient, GraphQLMeetingClient, type RealtimeModelVoices } from '@memberjunction/graphql-dataprovider';
import { LiveKitRoomComponent, LIVEKIT_ROOM_CONTROLLER_FACTORY } from '@memberjunction/ng-livekit-room';
import { LOCAL_MEDIA_CONTROLLER_FACTORY } from '@memberjunction/ng-realtime-media';
import {
  FakeLiveKitRoomSdk,
  LIVEKIT_PREVIEW_PEOPLE,
  LiveKitPreviewRoomController,
  LiveKitRoomController,
  LiveKitRoomEventBus,
  type ILiveKitRoomController,
  type LiveKitAvatarAudioOnly,
  type LiveKitParticipantView,
  type LiveKitRoomError,
  type LiveKitRoomEventMap,
  type LiveKitRoomState,
} from '@memberjunction/livekit-room-core';
import {
  ParsePipRects,
  ParsePlacementMoves,
  SerializePipRects,
  SerializePlacementMoves,
  type ILocalMediaController,
  type LocalMediaKind,
  type LocalMediaResult,
  type LocalMediaState,
  type LocalTrackState,
  type MediaDevice,
  type MediaPipRect,
} from '@memberjunction/ai-realtime-client/media';
import {
  MJLiveKitRoomComponent,
  LIVEKIT_PIP_PREF_KEY,
  LIVEKIT_PLACEMENT_PREF_KEY,
  LIVEKIT_PREVIEW_PLACEMENT_PREF_KEY,
  LIVEKIT_PREVIEW_SELF_VIEW_HIDDEN_PREF_KEY,
  LIVEKIT_SELF_VIEW_HIDDEN_PREF_KEY,
} from './mj-livekit-room.component';
import { RecordingPolicyService } from './meetings/recording-policy.service';
import { MeetVoicesForModel } from './meetings/meet-model-voice-picker.component';

type TestInputValue = string | number | boolean | object | null | undefined;

class FakeTestMediaStreamTrack implements MediaStreamTrack {
  public contentHint = '';
  public enabled = true;
  public readonly id = 'fake-track';
  public readonly kind = 'video';
  public readonly label = 'Fake Track';
  public readonly muted = false;
  public onended: ((this: MediaStreamTrack, ev: Event) => void) | null = null;
  public onmute: ((this: MediaStreamTrack, ev: Event) => void) | null = null;
  public onunmute: ((this: MediaStreamTrack, ev: Event) => void) | null = null;
  public readonly readyState: MediaStreamTrackState = 'live';
  private readonly displaySurface: string;
  public readonly stop = vi.fn();
  constructor(displaySurface = 'window') {
    this.displaySurface = displaySurface;
  }
  public applyConstraints = async (): Promise<void> => undefined;
  public clone(): MediaStreamTrack { return new FakeTestMediaStreamTrack(this.displaySurface); }
  public getCapabilities(): MediaTrackCapabilities { return {}; }
  public getConstraints(): MediaTrackConstraints { return {}; }
  public getSettings(): MediaTrackSettings { return { displaySurface: this.displaySurface }; }
  public addEventListener(): void {}
  public removeEventListener(): void {}
  public dispatchEvent(): boolean { return true; }
}

class FakeTestMediaStream implements MediaStream {
  public readonly active = true;
  public onaddtrack: ((this: MediaStream, ev: MediaStreamTrackEvent) => void) | null = null;
  public onremovetrack: ((this: MediaStream, ev: MediaStreamTrackEvent) => void) | null = null;
  constructor(
    public readonly id: string,
    private readonly videoTracks: MediaStreamTrack[] = [],
  ) {}
  public addTrack(): void {}
  public clone(): MediaStream { return new FakeTestMediaStream(this.id, this.videoTracks); }
  public getAudioTracks(): MediaStreamTrack[] { return []; }
  public getTrackById(): MediaStreamTrack | null { return null; }
  public getTracks(): MediaStreamTrack[] { return this.videoTracks; }
  public getVideoTracks(): MediaStreamTrack[] { return this.videoTracks; }
  public removeTrack(): void {}
  public addEventListener(): void {}
  public removeEventListener(): void {}
  public dispatchEvent(): boolean { return true; }
}

class FakeUserInfoEngine extends UserInfoEngine {
  public constructor(
    private readonly loadedFlag: boolean,
    private readonly getSettingImpl: (key: string) => string | undefined,
    private readonly setSettingImpl: (key: string) => void,
  ) {
    super();
  }
  public override get Loaded(): boolean {
    return this.loadedFlag;
  }
  public override GetSetting(key: string): string | undefined {
    return this.getSettingImpl(key);
  }
  public override SetSettingDebounced(key: string): void {
    this.setSettingImpl(key);
  }
}

/** A participant without media: the room lays them out, and nothing is attached. */
function person(identity: string, over: { Local?: boolean; Agent?: boolean } = {}): LiveKitParticipantView {
  return {
    Identity: identity,
    DisplayName: identity,
    IsLocal: over.Local ?? false,
    Role: over.Agent ? 'agent' : 'participant',
    IsSpeaking: false,
    AudioLevel: 0,
    HasAudio: true,
    HasVideo: false,
    IsScreenSharing: false,
    ConnectionQuality: 'good',
    Raw: new Participant(identity, identity, identity),
  };
}

/** A connected room with the user, Ada, Bo and the agent, and a controller that does nothing. */
function fakeController(over: Partial<LiveKitRoomState> = {}): ILiveKitRoomController {
  const state: LiveKitRoomState = {
    Status: 'connected',
    Local: person('you', { Local: true }),
    Remote: [person('ada'), person('bo'), person('sage', { Agent: true })],
    ActiveSpeakerIdentities: [],
    LocalMedia: { MicrophoneEnabled: false, CameraEnabled: false, ScreenShareEnabled: false },
    AudioPlaybackBlocked: false,
    NoiseFilterEnabled: false,
    BackgroundEffect: { Kind: 'none' },
    E2EEEnabled: false,
    ...over,
  };
  return {
    Events: new LiveKitRoomEventBus(),
    State$: of(state),
    TextStreams$: EMPTY,
    ByteStreams$: EMPTY,
    State: state,
    Status: state.Status,
    ToggleMicrophone: vi.fn(() => Promise.resolve(true)),
    ToggleCamera: vi.fn(() => Promise.resolve(true)),
    ToggleScreenShare: vi.fn(() => Promise.resolve(true)),
    SetMicrophoneEnabled: vi.fn(() => Promise.resolve()),
    SetCameraEnabled: vi.fn(() => Promise.resolve()),
    SetScreenShareEnabled: vi.fn(() => Promise.resolve()),
    ChangeScreenShare: vi.fn(() => Promise.resolve()),
    Connect: vi.fn(() => Promise.resolve()),
    Disconnect: vi.fn(() => Promise.resolve(true)),
    Dispose: vi.fn(),
    StartAudio: vi.fn(() => Promise.resolve()),
    SwitchDevice: vi.fn(() => Promise.resolve()),
    SetNoiseFilterEnabled: vi.fn(() => Promise.resolve(true)),
    SetBackgroundEffect: vi.fn(() => Promise.resolve(true)),
    SendData: vi.fn(() => Promise.resolve(true)),
    SendText: vi.fn(() => Promise.resolve(true)),
    StreamText: vi.fn(() => Promise.resolve(null)),
    SendFile: vi.fn(() => Promise.resolve(true)),
    RegisterRpcMethod: vi.fn(() => () => undefined),
    UnregisterRpcMethod: vi.fn(),
    PerformRpc: vi.fn(() => Promise.resolve('')),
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
      RttMs: null,
      PacketLossPercent: 0,
      JitterMs: null,
      InboundBitrateKbps: 0,
      OutboundBitrateKbps: 0,
      TotalBitrateKbps: 0,
      AudioCodec: null,
      VideoCodec: null,
      CodecSummary: '—',
      TransportMode: 'unknown' as const,
      ConnectionQuality: 'unknown' as const,
    })),
    ListDevices: vi.fn(() => Promise.resolve([])),
    GetActiveDeviceId: vi.fn(() => null),
  };
}

const BOX: MediaPipRect = { X: 0.6, Y: 0.6, W: 0.3, H: 0.25 };

/**
 * DOM spec for the MJ binding's saved layout: it gives the generic room the user's saved moves and boxes, and saves
 * them, per user under the meeting room's keys, as the user changes them. The room is the real one, driven by a fake
 * controller; the user's settings are a stand-in for `UserInfoEngine`.
 */
describe('MJLiveKitRoomComponent: the saved layout (DOM)', () => {
  let saved: Map<string, string>;
  let writes: [string, string][];

  /** Puts the user's settings in a stand-in for a settings engine. */
  const stubSettings = (engine: UserInfoEngine) => {
    vi.spyOn(engine, 'GetSetting').mockImplementation((key: string) => saved.get(key));
    vi.spyOn(engine, 'SetSettingDebounced').mockImplementation((key: string, value: string) => {
      writes.push([key, value]);
    });
  };

  beforeEach(() => {
    saved = new Map();
    writes = [];
    stubSettings(UserInfoEngine.Instance);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    clearOverlayContainers();
  });

  /** The binding with its room shown, as once its token is resolved. */
  const render = (inputs: Record<string, TestInputValue> = {}, providers: Provider[] = []) => {
    const f = renderComponentFixture(MJLiveKitRoomComponent, {
      providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fakeController() }, ...providers],
      inputs: { AutoStart: false, Mode: 'join', Layout: 'spotlight', ShowPreJoin: false, ...inputs },
    });
    f.componentInstance.ServerUrl = 'wss://example.test';
    f.componentInstance.Token = 'token';
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    f.detectChanges();
    return f;
  };
  const roomOf = (f: ReturnType<typeof render>) => f.debugElement.query(By.directive(LiveKitRoomComponent)).componentInstance as LiveKitRoomComponent;
  const lastWrite = (key: string) => [...writes].reverse().find(([k]) => k === key)?.[1];

  it("gives the room the user's saved moves and boxes", () => {
    saved.set(LIVEKIT_PLACEMENT_PREF_KEY, SerializePlacementMoves([{ SurfaceKey: 'participant:ada', Placement: 'stage' }]));
    saved.set(LIVEKIT_PIP_PREF_KEY, SerializePipRects(new Map([['bo', BOX]])));
    const room = roomOf(render());
    expect(room.PinnedIdentity).toBe('ada');
    expect(room.PipRects.get('bo')).toEqual(BOX);
  });

  it('does not connect an Automatic meeting before consent', async () => {
    const controller = fakeController();
    const f = renderComponentFixture(MJLiveKitRoomComponent, {
      providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => controller }],
      inputs: {
        Mode: 'join',
        RoomName: 'consent-room',
        RecordingPolicy: 'Automatic',
        PreMintedServerUrl: 'wss://example.test',
        PreMintedToken: 'fixture',
        ShowPreJoin: false,
      },
    });
    await f.whenStable();
    f.detectChanges();
    expect(controller.Connect).not.toHaveBeenCalled();
    expect(f.componentInstance.RecordingConsentVisible).toBe(true);
  });

  it("saves the room's moves under the meeting room's key when the user moves a tile", () => {
    const f = render();
    roomOf(f).MoveTile('bo', 'pip');
    expect(ParsePlacementMoves(lastWrite(LIVEKIT_PLACEMENT_PREF_KEY))).toEqual([{ SurfaceKey: 'participant:bo', Placement: 'pip' }]);
    expect(f.componentInstance.TileMoves).toEqual([{ SurfaceKey: 'participant:bo', Placement: 'pip' }]);
  });

  it("saves the boxes under the meeting room's key when the user moves one", () => {
    const f = render();
    roomOf(f).OnPipRectChange({ Key: 'bo', Rect: BOX });
    expect([...ParsePipRects(lastWrite(LIVEKIT_PIP_PREF_KEY))]).toEqual([['bo', BOX]]);
  });

  it('saves an empty layout when the user resets it', () => {
    saved.set(LIVEKIT_PLACEMENT_PREF_KEY, SerializePlacementMoves([{ SurfaceKey: 'participant:ada', Placement: 'pip' }]));
    saved.set(LIVEKIT_PIP_PREF_KEY, SerializePipRects(new Map([['ada', BOX]])));
    roomOf(render()).OnResetLayout();
    expect(ParsePlacementMoves(lastWrite(LIVEKIT_PLACEMENT_PREF_KEY))).toEqual([]);
    expect(ParsePipRects(lastWrite(LIVEKIT_PIP_PREF_KEY)).size).toBe(0);
  });

  describe("the self-view's Hide", () => {
    let reported: Array<Error | string | object>;
    beforeEach(() => {
      reported = [];
    });
    // Cleans up first, so a failure here leaves no stub behind for the next test.
    afterEach(() => {
      vi.restoreAllMocks();
      clearOverlayContainers();
      expect(reported).toEqual([]);
    });

    /** The binding, with any error Angular handles while it runs kept for the check after each test. */
    const renderReporting = () => render({}, [{ provide: ErrorHandler, useValue: { handleError: (error: Error | string | object) => reported.push(error) } }]);
    const selfView = (f: ReturnType<typeof render>) => f.nativeElement.querySelector('mj-self-view');
    const chip = (f: ReturnType<typeof render>) => f.nativeElement.querySelector('.lk-room__self-hidden') as HTMLElement | null;
    const click = (f: ReturnType<typeof render>, selector: string) => {
      (f.nativeElement.querySelector(selector) as HTMLButtonElement).click();
      f.detectChanges();
    };

    it('keeps it under fixed keys, so a saved hide is found again after an upgrade', () => {
      expect(LIVEKIT_SELF_VIEW_HIDDEN_PREF_KEY).toBe('mj.livekit.selfView.hidden.v1');
      expect(LIVEKIT_PREVIEW_SELF_VIEW_HIDDEN_PREF_KEY).toBe('mj.livekit.preview.selfView.hidden.v1');
    });

    it('starts with the self-view hidden when the user hid it before', () => {
      saved.set(LIVEKIT_SELF_VIEW_HIDDEN_PREF_KEY, 'true');
      const f = renderReporting();
      expect(roomOf(f).SelfViewHidden).toBe(true);
      expect(selfView(f)).toBeNull();
      expect(chip(f)?.textContent).toContain('Self-view hidden');
    });

    it("saves the hide under the meeting room's key, and Show clears it", () => {
      const f = renderReporting();
      click(f, 'mj-self-view button.self__hide');
      expect(lastWrite(LIVEKIT_SELF_VIEW_HIDDEN_PREF_KEY)).toBe('true');
      expect(f.componentInstance.SelfViewHidden).toBe(true);
      expect(selfView(f)).toBeNull();

      click(f, '.lk-room__self-hidden button');
      expect(lastWrite(LIVEKIT_SELF_VIEW_HIDDEN_PREF_KEY)).toBe('false');
      expect(f.componentInstance.SelfViewHidden).toBe(false);
      expect(selfView(f)).not.toBeNull();
      expect(chip(f)).toBeNull();
    });

    it('shows a saved hide again on Reset layout, and saves that with the empty layout', () => {
      saved.set(LIVEKIT_SELF_VIEW_HIDDEN_PREF_KEY, 'true');
      const f = renderReporting();
      expect(selfView(f)).toBeNull();
      roomOf(f).OnResetLayout();
      f.detectChanges();
      expect(writes.map(([key]) => key)).toEqual([LIVEKIT_PLACEMENT_PREF_KEY, LIVEKIT_PIP_PREF_KEY, LIVEKIT_SELF_VIEW_HIDDEN_PREF_KEY]);
      expect(lastWrite(LIVEKIT_SELF_VIEW_HIDDEN_PREF_KEY)).toBe('false');
      expect(f.componentInstance.SelfViewHidden).toBe(false);
      expect(selfView(f)).not.toBeNull();
      expect(chip(f)).toBeNull();
    });

    it.each([
      ['nothing is saved', undefined],
      ['false is saved', 'false'],
      ['something other than a boolean is saved', 'yes'],
      ['the saved value is malformed', '{"Hidden":true'],
    ])('shows the self-view when %s', (_case, raw) => {
      if (raw !== undefined) {
        saved.set(LIVEKIT_SELF_VIEW_HIDDEN_PREF_KEY, raw);
      }
      const f = renderReporting();
      expect(roomOf(f).SelfViewHidden).toBe(false);
      expect(selfView(f)).not.toBeNull();
      expect(chip(f)).toBeNull();
    });

    it('keeps the self-view hidden for this session when saving fails', () => {
      vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => {
        throw new Error('offline');
      });
      const f = renderReporting();
      click(f, 'mj-self-view button.self__hide');
      expect(f.componentInstance.SelfViewHidden).toBe(true);
      expect(roomOf(f).SelfViewHidden).toBe(true);
      expect(selfView(f)).toBeNull();
      expect(chip(f)).not.toBeNull();
    });
  });

  /**
   * A provider's own settings engine. `UserInfoEngine.GetProviderInstance` is stubbed: called for a connection it has not
   * seen, it currently constructs the engine class again, which hands back the global engine and resets it.
   */
  const providerEngine = (loaded: boolean, savedForProvider: Map<string, string>, providerWrites: string[]) => {
    const getSettingSpy = vi.fn((key: string) => savedForProvider.get(key));
    const setSettingSpy = vi.fn((key: string) => {
      providerWrites.push(key);
    });
    const engine = new FakeUserInfoEngine(loaded, getSettingSpy, setSettingSpy);
    const lookup = vi.spyOn(UserInfoEngine, 'GetProviderInstance').mockReturnValue(engine);
    return { engine: { GetSetting: getSettingSpy, SetSettingDebounced: setSettingSpy }, lookup };
  };
  class TestRoomProvider extends GraphQLDataProvider {
    constructor(private readonly connectionString: string) {
      super(true);
    }
    public override get InstanceConnectionString(): string {
      return this.connectionString;
    }
  }
  const PROVIDER: IMetadataProvider = new TestRoomProvider('test://mj-livekit-room');

  it("reads and saves through the given provider's settings once they have loaded", () => {
    const forProvider = new Map([[LIVEKIT_PLACEMENT_PREF_KEY, SerializePlacementMoves([{ SurfaceKey: 'participant:sage', Placement: 'pip' }])]]);
    const providerWrites: string[] = [];
    const { lookup } = providerEngine(true, forProvider, providerWrites);
    const f = render({ Provider: PROVIDER });
    expect(lookup).toHaveBeenCalledWith(PROVIDER, UserInfoEngine);
    expect(f.componentInstance.TileMoves).toEqual([{ SurfaceKey: 'participant:sage', Placement: 'pip' }]);
    roomOf(f).MoveTile('ada', 'pip');
    expect(providerWrites).toEqual([LIVEKIT_PLACEMENT_PREF_KEY]);
    expect(writes).toEqual([]);
  });

  it("uses the global settings while the provider's have not loaded", () => {
    const providerWrites: string[] = [];
    const { engine } = providerEngine(false, new Map(), providerWrites);
    saved.set(LIVEKIT_PLACEMENT_PREF_KEY, SerializePlacementMoves([{ SurfaceKey: 'participant:bo', Placement: 'pip' }]));
    const f = render({ Provider: PROVIDER });
    expect(f.componentInstance.TileMoves).toEqual([{ SurfaceKey: 'participant:bo', Placement: 'pip' }]);
    expect(engine.GetSetting).not.toHaveBeenCalled();
  });
});

/** A camera and microphone that start at once and record whether they were released. */
class FakeMedia implements ILocalMediaController {
  public Released = false;
  private readonly state = new BehaviorSubject<LocalMediaState>({ Camera: { Status: 'off' }, Microphone: { Status: 'off' }, Devices: [] });
  public get State(): LocalMediaState {
    return this.state.value;
  }
  public get State$(): Observable<LocalMediaState> {
    return this.state.asObservable();
  }
  public GetStream(): MediaStream | null {
    return null;
  }
  public async RefreshDevices(): Promise<MediaDevice[]> {
    return [];
  }
  public async Start(kind: LocalMediaKind): Promise<LocalMediaResult> {
    this.set(kind, { Status: 'on' });
    // A stand-in stream without audio tracks: nothing to meter or play.
    return { Status: 'started', Stream: new FakeTestMediaStream(kind) };
  }
  public async SwitchDevice(kind: LocalMediaKind): Promise<LocalMediaResult> {
    return this.Start(kind);
  }
  public Stop(kind: LocalMediaKind): void {
    this.set(kind, { Status: 'off' });
  }
  public Dispose(): void {
    this.Released = true;
  }
  private set(kind: LocalMediaKind, track: LocalTrackState): void {
    this.state.next(kind === 'camera' ? { ...this.state.value, Camera: track } : { ...this.state.value, Microphone: track });
  }
}

/**
 * DOM spec for preview mode: the binding opens the real room on the preview controller (your camera and microphone,
 * here a fake, and simulated people) with nothing minted, and keeps the preview's layout apart from meetings'.
 */
describe('MJLiveKitRoomComponent: the preview room (DOM)', () => {
  let saved: Map<string, string>;
  let writes: string[];
  let media: FakeMedia[];

  beforeEach(() => {
    saved = new Map();
    writes = [];
    media = [];
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) => saved.get(key));
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation((key: string) => {
      writes.push(key);
    });
    // jsdom does not play media: a stream source's <video> calls play(), and pause() when it lets go.
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    clearOverlayContainers();
  });

  /** The binding in preview mode, started as on init, with fake devices; rendered once the preview has joined. */
  const render = async (inputs: Record<string, TestInputValue> = {}) => {
    const f = renderComponentFixture(MJLiveKitRoomComponent, {
      providers: [
        {
          provide: LOCAL_MEDIA_CONTROLLER_FACTORY,
          useValue: () => {
            const made = new FakeMedia();
            media.push(made);
            return made;
          },
        },
      ],
      inputs: { Mode: 'preview', ShowPreJoin: false, EnableRecording: true, ...inputs },
    });
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      f.detectChanges();
    }
    return f;
  };
  const roomOf = (f: Awaited<ReturnType<typeof render>>) => f.debugElement.query(By.directive(LiveKitRoomComponent)).componentInstance as LiveKitRoomComponent;

  it('opens the room on the preview controller with nothing minted: you, with the simulated people', async () => {
    const mint = vi.spyOn(GraphQLLiveKitClient.prototype, 'MintClientToken');
    const session = vi.spyOn(GraphQLLiveKitClient.prototype, 'StartAgentRoomSession');
    const room = roomOf(await render({ DisplayName: 'Grace' }));
    expect(room.Controller).toBeInstanceOf(LiveKitPreviewRoomController);
    expect(room.State.Status).toBe('connected');
    expect(room.State.Local?.DisplayName).toBe('Grace');
    expect(room.State.Remote.map((p) => p.DisplayName)).toEqual(LIVEKIT_PREVIEW_PEOPLE.map((p) => p.DisplayName));
    expect(media).toHaveLength(1);
    expect(mint).not.toHaveBeenCalled();
    expect(session).not.toHaveBeenCalled();
  });

  it('joins as the signed-in user when no name is given', async () => {
    vi.spyOn(UserInfoEngine, 'GetProviderInstance').mockReturnValue(UserInfoEngine.Instance);
    const provider = new GraphQLDataProvider(true);
    vi.spyOn(provider, 'InstanceConnectionString', 'get').mockReturnValue('test://preview');
    vi.spyOn(provider, 'CurrentUser', 'get').mockReturnValue(Object.assign(new UserInfo(), { Name: 'Grace Hopper' }));
    const room = roomOf(await render({ Provider: provider }));
    expect(room.State.Local?.DisplayName).toBe('Grace Hopper');
  });

  it('offers no recording, which needs a server', async () => {
    expect(roomOf(await render()).ShowRecordingControl).toBe(false);
  });

  it("keeps the preview's layout under its own keys, apart from meetings'", async () => {
    saved.set(LIVEKIT_PLACEMENT_PREF_KEY, SerializePlacementMoves([{ SurfaceKey: 'participant:ada', Placement: 'stage' }]));
    saved.set(LIVEKIT_PREVIEW_PLACEMENT_PREF_KEY, SerializePlacementMoves([{ SurfaceKey: 'participant:preview-bo', Placement: 'pip' }]));
    const f = await render();
    expect(f.componentInstance.TileMoves).toEqual([{ SurfaceKey: 'participant:preview-bo', Placement: 'pip' }]);
    roomOf(f).MoveTile('preview-ada', 'pip');
    expect(writes).toEqual([LIVEKIT_PREVIEW_PLACEMENT_PREF_KEY]);
  });

  it("keeps the preview's self-view Hide under its own key, apart from meetings'", async () => {
    saved.set(LIVEKIT_SELF_VIEW_HIDDEN_PREF_KEY, 'true');
    const f = await render();
    expect(roomOf(f).SelfViewHidden).toBe(false);
    roomOf(f).OnHideSelfView();
    expect(writes).toEqual([LIVEKIT_PREVIEW_SELF_VIEW_HIDDEN_PREF_KEY]);
  });

  it('starts the preview with the self-view hidden when the user hid it there before', async () => {
    saved.set(LIVEKIT_PREVIEW_SELF_VIEW_HIDDEN_PREF_KEY, 'true');
    const f = await render();
    expect(roomOf(f).SelfViewHidden).toBe(true);
    expect(f.nativeElement.querySelector('mj-self-view')).toBeNull();
  });

  it('frees your devices when it goes away', async () => {
    const f = await render();
    f.destroy();
    expect(media[0].Released).toBe(true);
  });

  it('lets you choose what the agent sees, and the preview room records it at once, without asking MJAPI', async () => {
    const set = vi.spyOn(GraphQLLiveKitClient.prototype, 'SetAgentVision').mockResolvedValue({ Success: true });
    const f = await render();
    f.componentInstance.ResolvedRoomName = 'preview-room';
    const button = (title: string) => f.nativeElement.querySelector(`button[title="${title}"]`) as HTMLButtonElement | null;
    button('Let the agent, and any agent that joins later, see your camera and screen')?.click();
    f.detectChanges();
    expect(roomOf(f).State.LocalMedia.AgentVisionOn).toBe(true);
    button('Stop letting the agent, and any agent that joins later, see your camera and screen')?.click();
    f.detectChanges();
    expect(roomOf(f).State.LocalMedia.AgentVisionOn).toBe(false);
    expect(button('Let the agent, and any agent that joins later, see your camera and screen')).not.toBeNull();
    expect(set).not.toHaveBeenCalled();
  });

  it('offers no switch when the host turns it off', async () => {
    const f = await render({ EnableAgentVisionControl: false });
    expect(f.nativeElement.querySelector('button[title="Let the agent, and any agent that joins later, see your camera and screen"]')).toBeNull();
  });
});

describe('MJLiveKitRoomComponent: End meeting for everyone (DOM)', () => {
  beforeEach(() => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    clearOverlayContainers();
  });

  /** A joined room, optionally for a scheduled meeting. */
  const render = (meetingID: string | null) => {
    const f = renderComponentFixture(MJLiveKitRoomComponent, {
      providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fakeController() }],
      inputs: { AutoStart: false, Mode: 'join', ShowPreJoin: false, MeetingID: meetingID },
    });
    f.componentInstance.ServerUrl = 'wss://example.test';
    f.componentInstance.Token = 'token';
    f.componentInstance.ResolvedRoomName = 'room-1';
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    f.detectChanges();
    return f;
  };

  it('ends the meeting record, not only the room, when the room belongs to a meeting (#7091)', async () => {
    const endMeeting = vi.spyOn(GraphQLMeetingClient.prototype, 'EndMeeting').mockResolvedValue({ Success: true });
    const endRoom = vi.spyOn(GraphQLLiveKitClient.prototype, 'EndRoom').mockResolvedValue(true);
    const f = render('mtg-1');
    await f.componentInstance.EndMeeting();
    expect(endMeeting).toHaveBeenCalledWith('mtg-1');
    // EndMeeting stops the room's agents on the server, so the room-only call is not made as well.
    expect(endRoom).not.toHaveBeenCalled();
  });

  it('renders a sent chat message once after the save returns a different server ID', async () => {
    const serverId = 'C0FFEE00-0000-4000-8000-0000000000AA';
    const send = vi.spyOn(GraphQLMeetingClient.prototype, 'SendMeetingChatMessage').mockResolvedValue({
      Success: true,
      Message: {
        ID: serverId,
        MeetingID: 'mtg-1',
        SenderUserID: 'user-1',
        SenderIdentity: 'user_user-1',
        SenderDisplayName: 'Me',
        Scope: 'Everyone',
        Body: 'Hello room',
        SentAt: new Date().toISOString(),
        IsDeleted: false,
      },
    });
    const f = render('mtg-1');
    const room = f.debugElement.query(By.directive(LiveKitRoomComponent)).componentInstance as LiveKitRoomComponent;
    room.OnSendComposedChat({ Text: 'Hello room', Scope: 'Everyone' });
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    await f.whenStable();
    f.detectChanges();
    expect(room.ChatMessages.map((m) => m.Text)).toEqual(['Hello room']);
    expect(room.ChatMessages[0].ID).toBe(serverId);
  });

  it("projects the in-room controls into the dock's More popover, never as a second toolbar row", () => {
    const f = render('mtg-1');
    const strip = f.nativeElement.querySelector('[data-testid="mj-action-strip"]') as HTMLElement | null;
    expect(strip).not.toBeNull();
    expect(strip?.closest('[data-testid="lk-more-popover"]')).not.toBeNull();
    expect(strip?.querySelector('[data-testid="mj-agents-control"]')).not.toBeNull();
    const footer = strip?.closest('.lk-room__footer') as HTMLElement | null;
    if (footer) {
      expect(Array.from(footer.children)).not.toContain(strip);
    }
  });

  it('ends only the room when it belongs to no meeting', async () => {
    const endMeeting = vi.spyOn(GraphQLMeetingClient.prototype, 'EndMeeting');
    const endRoom = vi.spyOn(GraphQLLiveKitClient.prototype, 'EndRoom').mockResolvedValue(true);
    const f = render(null);
    await f.componentInstance.EndMeeting();
    expect(endRoom).toHaveBeenCalledWith('room-1');
    expect(endMeeting).not.toHaveBeenCalled();
  });

  it("reports a failed end, still stops the room's agents, and still takes the user out of the room", async () => {
    vi.spyOn(GraphQLMeetingClient.prototype, 'EndMeeting').mockResolvedValue({ Success: false, ErrorMessage: 'Unauthorized: only the host or co-host may end this meeting.' });
    const endRoom = vi.spyOn(GraphQLLiveKitClient.prototype, 'EndRoom').mockResolvedValue(true);
    const f = render('mtg-1');
    const errors: string[] = [];
    f.componentInstance.ErrorOccurred.subscribe((e: { Kind: string; Message: string }) => errors.push(`${e.Kind}: ${e.Message}`));
    await f.componentInstance.EndMeeting();
    expect(errors).toEqual(["end-meeting: Couldn't end the meeting: Unauthorized: only the host or co-host may end this meeting."]);
    // The meeting record did not end, but its agents must not keep running in an empty room.
    expect(endRoom).toHaveBeenCalledWith('room-1');
    expect(f.componentInstance.EndingMeeting).toBe(false);
  });
});

/**
 * DOM spec for the agent-vision switch in a meeting: the binding asks MJAPI to record the user's choice for the room,
 * and when MJAPI can't, says why in a notice over the room, which stays open. The room is the real one, on a fake
 * controller whose agent watches; MJAPI is a stand-in for `GraphQLLiveKitClient.SetAgentVision`.
 */
describe('MJLiveKitRoomComponent: what the agent sees, in a meeting (DOM)', () => {
  const LET = 'button[title="Let the agent, and any agent that joins later, see your camera and screen"]';

  beforeEach(() => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    clearOverlayContainers();
  });

  /** The binding in a meeting whose agent watches, with its room shown. */
  const render = (over: Partial<LiveKitRoomState> = {}) => {
    const f = renderComponentFixture(MJLiveKitRoomComponent, {
      providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fakeController({ AgentWatching: true, ...over }) }],
      inputs: { AutoStart: false, Mode: 'join', ShowPreJoin: false },
    });
    f.componentInstance.ServerUrl = 'wss://example.test';
    f.componentInstance.Token = 'token';
    f.componentInstance.ResolvedRoomName = 'room-1';
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    f.detectChanges();
    return f;
  };
  /** Clicks the switch, then lets MJAPI's answer arrive. */
  const flip = async (f: ReturnType<typeof render>, button = LET) => {
    (f.nativeElement.querySelector(button) as HTMLButtonElement).click();
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      f.detectChanges();
    }
  };
  const notice = (f: ReturnType<typeof render>) => f.nativeElement.querySelector('mj-alert') as HTMLElement | null;

  it("asks MJAPI to record the user's choice for this room, and says nothing when it does", async () => {
    const set = vi.spyOn(GraphQLLiveKitClient.prototype, 'SetAgentVision').mockResolvedValue({ Success: true });
    const f = render();
    await flip(f);
    expect(set).toHaveBeenCalledWith('room-1', true);
    expect(notice(f)).toBeNull();
  });

  it('asks MJAPI to withdraw it when the user turns the switch off', async () => {
    const set = vi.spyOn(GraphQLLiveKitClient.prototype, 'SetAgentVision').mockResolvedValue({ Success: true });
    const f = render({ LocalMedia: { MicrophoneEnabled: false, CameraEnabled: false, ScreenShareEnabled: false, AgentVisionOn: true } });
    await flip(f, 'button[title="Stop letting the agent, and any agent that joins later, see your camera and screen"]');
    expect(set).toHaveBeenCalledWith('room-1', false);
  });

  it("says why when MJAPI can't, emits the error, and keeps the room open", async () => {
    vi.spyOn(GraphQLLiveKitClient.prototype, 'SetAgentVision').mockResolvedValue({ Success: false, ErrorMessage: 'You are not in this room.' });
    const f = render();
    const errors: string[] = [];
    f.componentInstance.ErrorOccurred.subscribe((e: { Kind: string; Message: string }) => errors.push(`${e.Kind}: ${e.Message}`));
    await flip(f);
    expect(notice(f)?.textContent).toContain("Couldn't change what the agent sees: You are not in this room.");
    expect(errors).toEqual(["agent-vision: Couldn't change what the agent sees: You are not in this room."]);
    expect(f.nativeElement.querySelector('mj-livekit-room')).not.toBeNull();
  });

  it('says "agents" in that notice when the room has more than one agent', async () => {
    vi.spyOn(GraphQLLiveKitClient.prototype, 'SetAgentVision').mockResolvedValue({ Success: false, ErrorMessage: 'You are not in this room.' });
    vi.spyOn(LiveKitRoomComponent.prototype, 'AgentCount', 'get').mockReturnValue(2);
    const f = render();
    await flip(f, 'button[title="Let every agent in this room, including any that join later, see your camera and screen"]');
    expect(notice(f)?.textContent).toContain("Couldn't change what agents see: You are not in this room.");
  });

  it('lets the user dismiss the notice, and clears it when they choose again', async () => {
    const set = vi.spyOn(GraphQLLiveKitClient.prototype, 'SetAgentVision').mockResolvedValue({ Success: false, ErrorMessage: 'LiveKit is unreachable.' });
    const f = render();
    await flip(f);
    (notice(f)?.querySelector('button[aria-label="Dismiss"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(notice(f)).toBeNull();
    await flip(f);
    expect(notice(f)).not.toBeNull();
    set.mockResolvedValue({ Success: true });
    await flip(f);
    expect(notice(f)).toBeNull();
  });

  it('asks nothing until the room has a name', async () => {
    const set = vi.spyOn(GraphQLLiveKitClient.prototype, 'SetAgentVision').mockResolvedValue({ Success: true });
    const f = render();
    f.componentInstance.ResolvedRoomName = null;
    await flip(f);
    expect(set).not.toHaveBeenCalled();
  });
});

/**
 * DOM spec for the "Add an agent" voice list (`mj-dropdown` in `mj-meet-model-voice-picker`): one option per persona, so
 * two personas sharing a voice id (Puck, and Ben: Puck's voice with a face) are two options, only the picked one shows
 * picked, either sends the voice id, the one with a face marks it (camera icon + "Comes with an avatar") and sends its
 * avatar, and a model switch clears the voice.
 */
describe('MJLiveKitRoomComponent: the add-agent voice list (DOM)', () => {
  const MODELS: RealtimeModelVoices[] = [
    {
      ModelID: 'model-a',
      ModelName: 'Live Voice Model',
      Voices: [
        { ID: 'Puck', Name: 'Puck', PersonaID: 'p-puck' },
        { ID: 'Puck', Name: 'Ben', PersonaID: 'p-ben', AvatarID: 'Ben', PreviewImageURL: 'https://img.test/ben.png' },
        { ID: 'Kore', Name: 'Kore' },
      ],
    },
    { ModelID: 'model-b', ModelName: 'Fast Voice Model', Voices: [{ ID: 'Sky', Name: 'Sky' }] },
  ];
  beforeEach(() => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    vi.spyOn(GraphQLLiveKitClient.prototype, 'GetRoomAgents').mockResolvedValue([]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    clearOverlayContainers();
  });

  const refresh = (f: ComponentFixture<MJLiveKitRoomComponent>) => {
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    f.detectChanges();
  };
  const settle = async (f: ComponentFixture<MJLiveKitRoomComponent>) => {
    for (let i = 0; i < 3; i++) {
      await Promise.resolve();
    }
    refresh(f);
    await f.whenStable(); // ngModel writes the dropdown's value in a microtask
    refresh(f);
  };

  /** The binding in an agent room with the agents panel open and a voice model chosen for the next agent. */
  const render = async (inputs: Record<string, TestInputValue> = {}) => {
    const f = renderComponentFixture(MJLiveKitRoomComponent, {
      providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fakeController() }],
      inputs: {
        AutoStart: false,
        Mode: 'agent',
        ShowPreJoin: false,
        CanPickModelVoice: true,
        AvailableModels: MODELS,
        AvailableAgents: [{ ID: 'agent-2', Name: 'Writing Coach' }],
        ...inputs,
      },
    });
    f.componentInstance.ServerUrl = 'wss://example.test';
    f.componentInstance.Token = 'token';
    f.componentInstance.ResolvedRoomName = 'room-1';
    f.componentInstance.ShowAgentsPanel = true;
    // MJ Meet 2.0: the model & voice pickers live in the add form's collapsible tuning section.
    f.componentInstance.ShowModelVoiceTuning = true;
    f.componentInstance.OnAddModelPicked('model-a');
    await settle(f);
    return f;
  };
  type Fixture = ComponentFixture<MJLiveKitRoomComponent>;
  const voicePicker = (f: Fixture) => f.nativeElement.querySelector('[data-testid="mj-agents-add-voice"]') as HTMLElement;
  const trigger = (f: Fixture) => voicePicker(f).querySelector('.mj-dropdown') as HTMLElement | null;
  const openList = (f: Fixture) => {
    trigger(f)!.click();
    refresh(f);
  };
  const closeList = (f: Fixture) => {
    const backdrop = document.querySelector('.mj-dropdown-backdrop') as HTMLElement | null;
    backdrop?.click();
    refresh(f);
  };
  const optionNames = () => overlayQueryAll('.mj-dropdown-option').map((o) => o.querySelector('.mj-mvp__voice-name')?.textContent?.trim() ?? o.textContent?.trim());
  /** Picks the option named `name` ("Default voice" for none) the way a user does. */
  const pick = async (f: Fixture, name: string) => {
    openList(f);
    const option = overlayQueryAll('.mj-dropdown-option').find((o) =>
      (o.querySelector('.mj-mvp__voice-name')?.textContent?.trim() ?? o.textContent?.trim()) === name,
    ) as HTMLElement;
    option.click();
    await settle(f);
  };
  const picked = (f: Fixture) => {
    openList(f);
    const names = overlayQueryAll('.mj-dropdown-option[aria-selected="true"]').map(
      (o) => o.querySelector('.mj-mvp__voice-name')?.textContent?.trim() ?? o.textContent?.trim(),
    );
    closeList(f);
    return names;
  };
  /** Closes and reopens the agents panel, which draws the voice list again from the picker's state. */
  const redrawPanel = async (f: Fixture) => {
    for (const open of [false, true]) {
      f.componentInstance.ShowAgentsPanel = open;
      refresh(f);
    }
    await settle(f);
  };

  it('lists two personas that share a voice id as two options, with no duplicate keys', async () => {
    const warn = vi.spyOn(console, 'warn');
    const f = await render();
    openList(f);
    expect(optionNames()).toEqual(['Default voice', 'Puck', 'Ben', 'Kore']);
    // Angular checks the keys when it updates a drawn list, not when it first draws one: check the list again.
    refresh(f);
    expect(warn.mock.calls.some((call) => String(call[0]).includes('NG0955'))).toBe(false);
  });

  it('shows only the picked option as picked, and either one sends the voice id', async () => {
    const f = await render();
    await pick(f, 'Ben');
    expect(picked(f)).toEqual(['Ben']);
    expect(f.componentInstance.AddVoice).toBe('Puck');

    await pick(f, 'Puck');
    expect(picked(f)).toEqual(['Puck']);
    expect(f.componentInstance.AddVoice).toBe('Puck');

    // Drawn again (the panel closed and reopened), the list still shows the picked persona, not every match of its id.
    await redrawPanel(f);
    expect(picked(f)).toEqual(['Puck']);

    await pick(f, 'Default voice');
    expect(f.componentInstance.AddVoice).toBeNull();
    expect(f.componentInstance.AddVoiceOption).toBeNull();
  });

  it('marks the voice that comes with an avatar (preview image + camera icon) and says so when it is picked', async () => {
    const f = await render();
    openList(f);
    const ben = overlayQueryAll('.mj-dropdown-option').find((o) => o.textContent?.includes('Ben')) as HTMLElement;
    expect(ben.querySelector('.mj-mvp__voice-avatar .fa-video')).not.toBeNull();
    expect((ben.querySelector('.mj-mvp__voice-image') as HTMLImageElement).getAttribute('src')).toBe('https://img.test/ben.png');
    const puck = overlayQueryAll('.mj-dropdown-option').find((o) => o.querySelector('.mj-mvp__voice-name')?.textContent?.trim() === 'Puck') as HTMLElement;
    expect(puck.querySelector('.fa-video')).toBeNull();
    closeList(f);

    const hint = () => voicePicker(f).querySelector('[aria-live="polite"]') as HTMLElement;
    expect(hint().textContent?.trim()).toBe('');
    await pick(f, 'Ben');
    expect(hint().textContent).toContain('Comes with an avatar');
    expect(f.componentInstance.AddAvatarId).toBe('Ben');
    await pick(f, 'Kore');
    expect(hint().textContent?.trim()).toBe('');
    expect(f.componentInstance.AddAvatarId).toBeNull();
  });

  it('clears the voice and its avatar when the model changes, and lists the new model\'s voices', async () => {
    const f = await render();
    await pick(f, 'Ben');
    const model = voicePicker(f).querySelector('[data-testid="mj-mvp-model"]') as HTMLSelectElement;
    model.value = 'model-b';
    model.dispatchEvent(new Event('change'));
    await settle(f);
    expect(f.componentInstance.AddModelId).toBe('model-b');
    expect(f.componentInstance.AddVoice).toBeNull();
    expect(f.componentInstance.AddVoiceOption).toBeNull();
    expect(f.componentInstance.AddAvatarId).toBeNull();
    openList(f);
    expect(optionNames()).toEqual(['Default voice', 'Sky']);
  });

  it('offers voices with "Default model" (the first model\'s) and to users who cannot pick a model', async () => {
    const f = await render({ CanPickModelVoice: false, AvailableModels: [MODELS[0]] });
    f.componentInstance.OnAddModelPicked(null);
    await settle(f);
    expect(voicePicker(f).querySelector('[data-testid="mj-mvp-model"]')).toBeNull();
    expect(trigger(f)).not.toBeNull();
    openList(f);
    expect(optionNames()).toEqual(['Default voice', 'Puck', 'Ben', 'Kore']);
  });

  it('offers the model picker to everyone when there is a real choice, but never for an agent that forbids it', async () => {
    const f = await render({
      CanPickModelVoice: false,
      AvailableAgents: [
        { ID: 'agent-2', Name: 'Writing Coach' },
        { ID: 'agent-3', Name: 'Locked', AllowModelOverride: false },
      ],
    });
    expect(voicePicker(f).querySelector('[data-testid="mj-mvp-model"]')).not.toBeNull();
    f.componentInstance.OnAddTargetSelected('agent-3');
    await settle(f);
    expect(f.componentInstance.ShowAddModelPicker).toBe(false);
    expect(f.componentInstance.AddModelId).toBeNull();
    expect(voicePicker(f).querySelector('[data-testid="mj-mvp-model"]')).toBeNull();
    // Voices remain (the first model's) even with the model locked.
    expect(trigger(f)).not.toBeNull();
  });

  it('sends the picked voice and its avatar when adding the agent, and resets the pickers after', async () => {
    const start = vi.spyOn(GraphQLLiveKitClient.prototype, 'StartAgentRoomSession').mockResolvedValue({
      Success: true,
      SessionBridgeID: 'bridge-9',
      RoomName: 'room-1',
      ServerUrl: 'wss://example.test',
      ClientToken: 't',
      Identity: 'me',
    });
    const f = await render({ AgentID: 'co-agent' });
    await pick(f, 'Ben');
    f.componentInstance.OnAddTargetSelected('agent-2');
    await f.componentInstance.AddAgent();
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ RealtimeModelID: 'model-a', RealtimeVoice: 'Puck', PreferredAvatarId: 'Ben', TargetAgentID: 'agent-2' }),
    );
    expect(f.componentInstance.AddVoiceOption).toBeNull();
    expect(f.componentInstance.AddAvatarId).toBeNull();
    expect(f.componentInstance.AddModelId).toBeNull();
  });
});

/**
 * DOM spec for the notice that an agent's avatar can't be shown: over the room, where the agent-vision notice goes, one
 * per agent whose bot says audio only, once per join, for everyone in the room. The room is the real one, on a fake
 * controller whose state the test changes through the controller's events, as LiveKit's controller does.
 */
describe("MJLiveKitRoomComponent: an agent's avatar that can't be shown (DOM)", () => {
  beforeEach(() => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    clearOverlayContainers();
  });

  /** An agent named for its identity, audio only when given a reason (or `{}` for none it names). */
  const agent = (identity: string, audioOnly?: LiveKitAvatarAudioOnly): LiveKitParticipantView => ({
    ...person(identity, { Agent: true }),
    DisplayName: identity[0].toUpperCase() + identity.slice(1),
    ...(audioOnly ? { AvatarAudioOnly: audioOnly } : {}),
  });

  /** The binding in a meeting with its room shown; `state` reports the room's people as the room's state changes. */
  const render = () => {
    const controller = fakeController({ Remote: [] });
    const f = renderComponentFixture(MJLiveKitRoomComponent, {
      providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => controller }],
      inputs: { AutoStart: false, Mode: 'join', ShowPreJoin: false },
    });
    f.componentInstance.ServerUrl = 'wss://example.test';
    f.componentInstance.Token = 'token';
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    f.detectChanges();
    const state = (remote: LiveKitParticipantView[]) => {
      controller.Events.Emit('stateChanged', { ...controller.State, Remote: remote });
      f.detectChanges();
    };
    const emit = (event: 'disconnected' | 'reconnected') => {
      if (event === 'disconnected') {
        controller.Events.Emit('disconnected', { Reason: 'client-initiated' });
      } else {
        controller.Events.Emit('reconnected', { State: controller.State });
      }
      f.detectChanges();
    };
    return { f, state, emit };
  };
  const notices = (f: ReturnType<typeof render>['f']) =>
    Array.from(f.nativeElement.querySelectorAll('mj-alert.mj-lk-notice--avatar') as NodeListOf<HTMLElement>);
  const texts = (f: ReturnType<typeof render>['f']) => notices(f).map((n) => n.textContent?.trim());
  const SAGE_BRIDGED = "Audio only for Sage: the avatar can't be shown in this meeting";
  const SAGE_FAILED = "Audio only for Sage: the avatar couldn't be shown in this meeting";

  it("shows everyone joining a meeting why an agent is audio only, as an info notice that announces itself", () => {
    const { f, state } = render();
    state([person('ada'), agent('sage', { Reason: 'bridged' })]);
    expect(texts(f)).toEqual([SAGE_BRIDGED]);
    const [notice] = notices(f);
    expect(notice.classList.contains('mj-alert--info')).toBe(true);
    expect(notice.getAttribute('role')).toBe('status');
    expect(notice.querySelector('.mj-alert__icon')?.classList.contains('fa-video-slash')).toBe(true);
    expect(notice.closest('.mj-lk-notices')).not.toBeNull();
  });

  it('shows it when an agent turns audio only during the meeting', () => {
    const { f, state } = render();
    state([agent('sage')]);
    expect(texts(f)).toEqual([]);
    state([agent('sage', {})]);
    expect(texts(f)).toEqual([SAGE_FAILED]);
  });

  it("names the agent on a call reason's line too", () => {
    const { f, state } = render();
    state([agent('sage', { Reason: 'endpoint' })]);
    expect(texts(f)).toEqual(["Audio only for Sage: this voice model can't show an avatar"]);
  });

  it("words the reasons the session prep decides: no avatar for the voice model, an avatar that wasn't found", () => {
    const { f, state } = render();
    state([agent('sage', { Reason: 'no-binding' }), agent('rowan', { Reason: 'unknown-avatar' })]);
    expect(texts(f)).toEqual([
      'Audio only for Sage: this agent has no avatar for this voice model',
      "Audio only for Rowan: the chosen avatar wasn't found",
    ]);
  });

  it('shows nothing for an agent whose avatar shows, nor for a person', () => {
    const { f, state } = render();
    state([agent('sage'), { ...person('ada'), AvatarAudioOnly: { Reason: 'bridged' } }]);
    expect(notices(f)).toEqual([]);
  });

  it('shows one per agent, stacked under the notice about what the agent sees', () => {
    const { f, state } = render();
    f.componentInstance.AgentVisionNotice = "Couldn't change what agents see: LiveKit is unreachable.";
    state([agent('sage', { Reason: 'bridged' }), agent('rowan', {})]);
    const stack = Array.from(f.nativeElement.querySelectorAll('.mj-lk-notices > mj-alert') as NodeListOf<HTMLElement>);
    expect(stack.map((a) => a.textContent?.trim())).toEqual([
      "Couldn't change what agents see: LiveKit is unreachable.",
      SAGE_BRIDGED,
      "Audio only for Rowan: the avatar couldn't be shown in this meeting",
    ]);
  });

  it('shows it once per join: not again on later states, after a dismissal or across a reconnect', () => {
    const { f, state, emit } = render();
    state([agent('sage', { Reason: 'bridged' })]);
    (notices(f)[0].querySelector('button[aria-label="Dismiss"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(notices(f)).toEqual([]);
    state([agent('sage', {})]);
    emit('reconnected');
    state([agent('sage', { Reason: 'bridged' })]);
    expect(notices(f)).toEqual([]);
  });

  it('shows it again after "Try again", which joins anew', async () => {
    vi.spyOn(GraphQLLiveKitClient.prototype, 'MintClientToken').mockResolvedValue({ Success: true, ServerUrl: 'wss://example.test', Token: 'token-2', Identity: 'ada', RoomName: 'room-1' });
    const { f, state } = render();
    state([agent('sage', { Reason: 'bridged' })]);
    (notices(f)[0].querySelector('button[aria-label="Dismiss"]') as HTMLButtonElement).click();
    f.componentInstance.RoomName = 'room-1';
    await f.componentInstance.Start();
    f.detectChanges();
    state([agent('sage', { Reason: 'bridged' })]);
    expect(texts(f)).toEqual([SAGE_BRIDGED]);
  });

  it('goes when the room disconnects, and shows again when the user joins anew', () => {
    const { f, state, emit } = render();
    state([agent('sage', { Reason: 'bridged' })]);
    emit('disconnected');
    expect(notices(f)).toEqual([]);
    state([agent('sage', { Reason: 'bridged' })]);
    expect(texts(f)).toEqual([SAGE_BRIDGED]);
  });

  it("uses the host's own words as written when it gives some (AvatarNoticeLabels), naming the agent for {Agent}", () => {
    const { f, state } = render();
    f.componentInstance.AvatarNoticeLabels = { bridged: 'Acme Meet shows {Agent} as audio only here', host: "Audio only: Acme Meet can't show the avatar" };
    state([agent('sage', { Reason: 'bridged' }), agent('rowan', {}), agent('ivy', { Reason: 'host' })]);
    expect(texts(f)).toEqual([
      'Acme Meet shows Sage as audio only here',
      "Audio only for Rowan: the avatar couldn't be shown in this meeting",
      "Audio only: Acme Meet can't show the avatar",
    ]);
  });

  it("words a reason the room doesn't know in the host's own line for it (unknown), and only that reason", () => {
    const { f, state } = render();
    f.componentInstance.AvatarNoticeLabels = { unknown: 'Acme Meet shows {Agent} as audio only', bridged: 'Acme Meet shows {Agent} as audio only here' };
    state([agent('sage', { Reason: 'bridged' }), agent('rowan', {}), agent('ivy', { Reason: 'endpoint' })]);
    expect(texts(f)).toEqual([
      'Acme Meet shows Sage as audio only here',
      'Acme Meet shows Rowan as audio only',
      "Audio only for Ivy: this voice model can't show an avatar",
    ]);
  });

  it('hides itself after ten seconds', () => {
    vi.useFakeTimers();
    const { f, state } = render();
    state([agent('sage', { Reason: 'bridged' })]);
    vi.advanceTimersByTime(9_999);
    f.detectChanges();
    expect(texts(f)).toEqual([SAGE_BRIDGED]);
    vi.advanceTimersByTime(1);
    f.detectChanges();
    expect(notices(f)).toEqual([]);
  });
});

/** The device kinds a meeting turns on as it joins, in LiveKit's words. */
type JoinDeviceKind = 'audioinput' | 'videoinput';

/**
 * A livekit-client participant reduced to what LiveKit's room controller and the room's tiles read. It has no media
 * tracks: a device that is on shows as a publication with nothing to attach. Turning on a device the browser refuses
 * ({@link Refused}) reports it first, as livekit-client does (`MediaDevicesError`, with the device kind), then rejects.
 */
class FakeLiveKitParticipant {
  public isSpeaking = false;
  public audioLevel = 0;
  public connectionQuality = ConnectionQuality.Good;
  public isCameraEnabled = false;
  public isScreenShareEnabled = false;
  public attributes: Record<string, string> = {};
  /** The devices the browser refuses, with the error it gives. */
  public readonly Refused = new Map<JoinDeviceKind, Error>();

  constructor(
    public identity: string,
    public name: string,
    public isMicrophoneEnabled = false,
    public metadata?: string,
    private readonly reportRefusal: (error: Error, kind: JoinDeviceKind) => void = () => undefined
  ) {}

  public getTrackPublication(source: Track.Source): { isMuted: boolean } | undefined {
    const on = source === Track.Source.Microphone ? this.isMicrophoneEnabled : source === Track.Source.Camera && this.isCameraEnabled;
    return on ? { isMuted: false } : undefined;
  }
  public async setName(name: string): Promise<void> {
    this.name = name;
  }
  public async setMicrophoneEnabled(enabled: boolean): Promise<void> {
    this.refuse(enabled, 'audioinput');
    this.isMicrophoneEnabled = enabled;
  }
  public async setCameraEnabled(enabled: boolean): Promise<void> {
    this.refuse(enabled, 'videoinput');
    this.isCameraEnabled = enabled;
  }
  private refuse(enabled: boolean, kind: JoinDeviceKind): void {
    const error = enabled ? this.Refused.get(kind) : undefined;
    if (error) {
      this.reportRefusal(error, kind);
      throw error;
    }
  }
}

/**
 * A livekit-client `Room` reduced to what LiveKit's room controller reads. It connects at once, telling its listeners
 * as LiveKit does; its local participant, Avery, reports a device the browser refuses to it.
 */
function createRefusingFakeRoom(refused: Map<'audioinput' | 'videoinput', Error>): FakeLiveKitRoomSdk {
  const room = new FakeLiveKitRoomSdk('weekly-planning', 'avery', 'Avery');
  room.localParticipant.setMicrophoneEnabled = async (enabled: boolean) => {
    if (enabled) {
      const error = refused.get('audioinput');
      if (error) {
        room.Emit(RoomEvent.MediaDevicesError, error, 'audioinput');
        throw error;
      }
    }
    return undefined;
  };
  room.localParticipant.setCameraEnabled = async (enabled: boolean) => {
    if (enabled) {
      const error = refused.get('videoinput');
      if (error) {
        room.Emit(RoomEvent.MediaDevicesError, error, 'videoinput');
        throw error;
      }
    }
    return undefined;
  };
  return room;
}

/**
 * DOM spec for the notice of what went wrong with the user's devices while the room is connected, such as a share the
 * browser refused or a camera that failed: over the room with its other notices, in their words ("Couldn't …: reason").
 * A share picker the user closed shows nothing. The panel share runs end to end: the real room on the preview
 * controller, with `/media`'s display capture over a stand-in for the browser's picker. A microphone refused while
 * joining runs end to end too: the real room on LiveKit's controller, over a stand-in for LiveKit's room.
 */
describe("MJLiveKitRoomComponent: what went wrong with the user's devices (DOM)", () => {
  const PANEL_REFUSED = "Couldn't start sharing: To share only the panel, choose this tab in the browser's picker.";
  const CAMERA_FAILED = "Couldn't turn on your camera: Could not start video source";

  beforeEach(() => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'mediaDevices');
    vi.restoreAllMocks();
    clearOverlayContainers();
  });

  /** The device notices over the room, by their text. */
  const deviceNotices = (f: ComponentFixture<MJLiveKitRoomComponent>): string[] =>
    Array.from(f.nativeElement.querySelectorAll('mj-alert.mj-lk-notice--device') as NodeListOf<HTMLElement>).map((n) => n.textContent?.trim() ?? '');
  const roomOf = (f: ComponentFixture<MJLiveKitRoomComponent>) =>
    f.debugElement.query(By.directive(LiveKitRoomComponent)).componentInstance as LiveKitRoomComponent;
  /** The errors the binding passes on to its host. */
  const heardBy = (f: ComponentFixture<MJLiveKitRoomComponent>): LiveKitRoomError[] => {
    const heard: LiveKitRoomError[] = [];
    f.componentInstance.ErrorOccurred.subscribe((error: LiveKitRoomError) => heard.push(error));
    return heard;
  };
  /** Lets the room's async work land and render. */
  const settle = async (f: ComponentFixture<MJLiveKitRoomComponent>): Promise<void> => {
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      f.detectChanges();
    }
  };

  describe("sharing the whiteboard through the browser's picker, in the preview room", () => {
    /** What the browser's picker does when opened: the user picks a surface, or closes it. */
    let answer: () => Promise<MediaStream>;
    let opened: number;

    beforeEach(() => {
      opened = 0;
      // Desktop Chrome, as far as `/media` and the share-panel registry can tell: a picker and Region Capture. With no
      // IntersectionObserver, every registered panel counts as on screen.
      const getDisplayMedia = (): Promise<MediaStream> => {
        opened++;
        return answer();
      };
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } });
      vi.stubGlobal('CropTarget', { fromElement: async () => ({}) });
      vi.stubGlobal('IntersectionObserver', undefined);
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
      vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    });

    /** The user picks a window instead of this tab: the browser shares the window. */
    const picksAWindow = async (): Promise<MediaStream> => {
      const track = new FakeTestMediaStreamTrack('window');
      return new FakeTestMediaStream('window-share', [track]);
    };
    /** The user closes the picker: the browser rejects as it does for a refusal, with no system or policy named. */
    const closesThePicker = async (): Promise<MediaStream> => {
      throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    };

    /** The binding in preview mode with the whiteboard offered, joined on fake devices, the whiteboard open. */
    const joinWithWhiteboard = async () => {
      const f = renderComponentFixture(MJLiveKitRoomComponent, {
        providers: [{ provide: LOCAL_MEDIA_CONTROLLER_FACTORY, useValue: () => new FakeMedia() }],
        inputs: { Mode: 'preview', ShowPreJoin: false, ShowWhiteboard: true },
      });
      await settle(f);
      (f.nativeElement.querySelector('mj-livekit-control-bar button[title="Whiteboard"]') as HTMLButtonElement).click();
      await settle(f);
      return f;
    };
    /** Share ▸ This panel ▸ Whiteboard from the control bar, as the user picks it. */
    const shareWhiteboard = async (f: ComponentFixture<MJLiveKitRoomComponent>): Promise<void> => {
      (f.nativeElement.querySelector('mj-livekit-control-bar button[title="Choose what to share"]') as HTMLButtonElement).click();
      f.detectChanges();
      (overlayQueryAll('mj-menu-item') as HTMLElement[]).find((i) => i.textContent?.trim() === 'This panel')?.click();
      f.detectChanges();
      (overlayQueryAll('mj-menu[aria-label="This panel"] mj-menu-item') as HTMLElement[]).find((i) => i.textContent?.trim() === 'Whiteboard')?.click();
      await settle(f);
    };

    it("says why the browser refused the share, in the share picker's words, over the room", async () => {
      answer = picksAWindow;
      const f = await joinWithWhiteboard();
      const heard = heardBy(f);
      await shareWhiteboard(f);
      expect(opened).toBe(1);
      expect(deviceNotices(f)).toEqual([PANEL_REFUSED]);
      const notice = f.nativeElement.querySelector('mj-alert.mj-lk-notice--device') as HTMLElement;
      expect(notice.classList.contains('mj-alert--error')).toBe(true);
      expect(notice.getAttribute('role')).toBe('alert');
      expect(notice.closest('.mj-lk-notices')).not.toBeNull();
      expect(heard.map((e) => e.Device)).toEqual([{ Media: 'screen', Change: 'on' }]);
      expect(roomOf(f).State.LocalMedia.ScreenShareEnabled).toBe(false);
    });

    it('says nothing when the user closes the picker', async () => {
      answer = closesThePicker;
      const f = await joinWithWhiteboard();
      const heard = heardBy(f);
      await shareWhiteboard(f);
      expect(opened).toBe(1);
      expect(deviceNotices(f)).toEqual([]);
      expect(heard).toEqual([]);
    });

    it('takes the notice away when the user tries again', async () => {
      answer = picksAWindow;
      const f = await joinWithWhiteboard();
      await shareWhiteboard(f);
      expect(deviceNotices(f)).toEqual([PANEL_REFUSED]);
      answer = closesThePicker;
      await shareWhiteboard(f);
      expect(opened).toBe(2);
      expect(deviceNotices(f)).toEqual([]);
    });
  });

  describe('in a meeting', () => {
    /** The binding in a meeting with its room shown; `fire` raises a controller event as LiveKit's controller does. */
    const render = (over: Partial<LiveKitRoomState> = {}) => {
      const controller = fakeController(over);
      const f = renderComponentFixture(MJLiveKitRoomComponent, {
        providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => controller }],
        inputs: { AutoStart: false, Mode: 'join', ShowPreJoin: false },
      });
      f.componentInstance.ServerUrl = 'wss://example.test';
      f.componentInstance.Token = 'token';
      f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
      f.detectChanges();
      const fire = <K extends keyof LiveKitRoomEventMap>(event: K, payload: LiveKitRoomEventMap[K]): void => {
        controller.Events.Emit(event, payload);
        f.detectChanges();
      };
      return { f, fire };
    };
    const REFUSED = new Error('Could not start video source');
    /** A camera that fails to turn on, as LiveKit's controller reports it: LiveKit's own report, then the room's. */
    const cameraFails = (fire: ReturnType<typeof render>['fire']): void => {
      fire('error', { Kind: 'device', Message: 'Could not start video source', Cause: REFUSED, Device: { Media: 'camera' } });
      fire('error', { Kind: 'device', Message: 'Failed to enable camera.', Cause: REFUSED, Device: { Media: 'camera', Change: 'on' } });
    };

    it('says what went wrong with a device, the latest report in place of the earlier, and the host still hears each', () => {
      const { f, fire } = render();
      const heard = heardBy(f);
      cameraFails(fire);
      expect(deviceNotices(f)).toEqual([CAMERA_FAILED]);
      expect(heard.map((e) => e.Message)).toEqual(['Could not start video source', 'Failed to enable camera.']);
    });

    it('stacks it under the notice about what the agent sees', () => {
      const { f, fire } = render();
      f.componentInstance.AgentVisionNotice = "Couldn't change what agents see: LiveKit is unreachable.";
      cameraFails(fire);
      const stack = Array.from(f.nativeElement.querySelectorAll('.mj-lk-notices > mj-alert') as NodeListOf<HTMLElement>);
      expect(stack.map((a) => a.textContent?.trim())).toEqual(["Couldn't change what agents see: LiveKit is unreachable.", CAMERA_FAILED]);
    });

    it('shows nothing before the room connects, where its connection overlay speaks', () => {
      const { f, fire } = render({ Status: 'connecting' });
      cameraFails(fire);
      expect(deviceNotices(f)).toEqual([]);
      expect(f.nativeElement.querySelector('mj-connection-overlay')).not.toBeNull();
    });

    it('shows nothing for an error that is not about a device', () => {
      const { f, fire } = render();
      fire('error', { Kind: 'data', Message: 'Failed to send data message.', Cause: new Error('Channel closed') });
      expect(deviceNotices(f)).toEqual([]);
    });

    it('goes when the user dismisses it, asks for another device change, or leaves', () => {
      const { f, fire } = render();
      cameraFails(fire);
      (f.nativeElement.querySelector('mj-alert.mj-lk-notice--device button[aria-label="Dismiss"]') as HTMLButtonElement).click();
      f.detectChanges();
      expect(deviceNotices(f)).toEqual([]);

      cameraFails(fire);
      fire('beforeMediaToggle', { Kind: 'camera', Enabled: true, Cancel: false });
      expect(deviceNotices(f)).toEqual([]);

      cameraFails(fire);
      fire('beforeDeviceSwitch', { Kind: 'videoinput', DeviceId: 'camera-2', Cancel: false });
      expect(deviceNotices(f)).toEqual([]);

      cameraFails(fire);
      fire('disconnected', { Reason: 'client-initiated' });
      expect(deviceNotices(f)).toEqual([]);
    });

    it('joins with the microphone off when the browser refuses it, and says why over the room', async () => {
      const refused = new Map<'audioinput' | 'videoinput', Error>([
        ['audioinput', Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })],
      ]);
      const room = createRefusingFakeRoom(refused);
      const f = renderComponentFixture(MJLiveKitRoomComponent, {
        providers: [
          { provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => new LiveKitRoomController({ RoomFactory: () => room }) },
        ],
        inputs: { AutoStart: false, Mode: 'join', ShowPreJoin: false },
      });
      const heard = heardBy(f);
      const connected = vi.fn();
      f.componentInstance.Connected.subscribe(connected);
      f.componentInstance.ServerUrl = 'wss://example.test';
      f.componentInstance.Token = 'token';
      f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
      f.detectChanges();
      await settle(f);

      expect(roomOf(f).State.Status).toBe('connected');
      expect(connected).toHaveBeenCalledOnce();
      expect(f.nativeElement.querySelector('mj-connection-overlay')).toBeNull();
      expect(deviceNotices(f)).toEqual(["Couldn't turn on your microphone: Permission denied"]);
      expect(f.nativeElement.querySelector('mj-livekit-control-bar button[title="Unmute microphone"]')).not.toBeNull();
      expect(heard.map((e) => ({ Kind: e.Kind, Device: e.Device }))).toEqual([
        { Kind: 'device', Device: { Media: 'microphone' } },
        { Kind: 'device', Device: { Media: 'microphone', Change: 'on' } },
      ]);
    });
  });

  describe('MJLiveKitRoomComponent: default-on effects, E2EE banner, diagnostics, and keyboard-shortcuts / focus-guard / push-to-talk forwarding', () => {
    it('defaults EnableNoiseFilter, EnableBackgroundEffects, ShowDiagnostics, EnableShortcuts, and ShowE2EEBanner to true', () => {
      const f = renderComponentFixture(MJLiveKitRoomComponent, {
        providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fakeController() }],
        inputs: { AutoStart: false },
      });
      expect(f.componentInstance.EnableNoiseFilter).toBe(true);
      expect(f.componentInstance.EnableBackgroundEffects).toBe(true);
      expect(f.componentInstance.ShowDiagnostics).toBe(true);
      expect(f.componentInstance.EnableShortcuts).toBe(true);
      expect(f.componentInstance.ShowE2EEBanner).toBe(true);
    });

    it('forwards focus-guarded keyboard-shortcuts (M) to the underlying room when connected', async () => {
      const ctrl = fakeController({ Status: 'connected', RoomName: 'mj-room' });
      const f = renderComponentFixture(MJLiveKitRoomComponent, {
        providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => ctrl }],
        inputs: { AutoStart: false, Mode: 'join', ShowPreJoin: false },
      });
      f.componentInstance.ServerUrl = 'wss://example.test';
      f.componentInstance.Token = 'token';
      f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
      f.detectChanges();
      await settle(f);
      expect(f.componentInstance.EnableShortcuts).toBe(true);

      const input = document.createElement('input');
      document.body.appendChild(input);
      try {
        input.focus();
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
        expect(ctrl.ToggleMicrophone).not.toHaveBeenCalled();

        input.blur();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
        expect(ctrl.ToggleMicrophone).toHaveBeenCalledTimes(1);
      } finally {
        input.remove();
      }
    });

    it('renders Copy link / Invite pills in join mode when EnableInvite is true and uses JoinCode for /meet/:code URLs', async () => {
      const f = renderComponentFixture(MJLiveKitRoomComponent, {
        providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fakeController() }],
        inputs: {
          AutoStart: false,
          Mode: 'join',
          RoomName: 'mj-mtg-join-only',
          JoinCode: 'ABCD234567',
          EnableInvite: true,
        },
      });
      f.componentInstance.ServerUrl = 'wss://example.test';
      f.componentInstance.Token = 'token';
      f.componentInstance.ResolvedRoomName = 'mj-mtg-join-only';
      f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
      f.detectChanges();
      await settle(f);

      const copyBtn = f.nativeElement.querySelector('[data-testid="copy-link-btn"]');
      expect(copyBtn).not.toBeNull();
      expect(f.componentInstance.InviteUrl).toContain('/meet/ABCD234567');
    });

    it('wires Host Moderation drawer and invokes HostMuteAll and LockMeeting when IsHost and MeetingID are set', async () => {
      const listEntriesSpy = vi
        .spyOn(GraphQLMeetingClient.prototype, 'ListWaitingRoomEntries')
        .mockResolvedValue([]);
      const participantsSpy = vi
        .spyOn(GraphQLMeetingClient.prototype, 'MeetingParticipants')
        .mockResolvedValue([
          {
            ID: 'p-cohost',
            MeetingID: 'mtg-mod-1',
            UserID: 'u-cohost',
            Role: 'CoHost',
            CanShareScreen: true,
            InviteStatus: 'Accepted',
          },
        ]);
      const muteAllSpy = vi
        .spyOn(GraphQLMeetingClient.prototype, 'HostMuteAll')
        .mockResolvedValue({ Success: true, MutedIdentities: [] });
      const lockSpy = vi
        .spyOn(GraphQLMeetingClient.prototype, 'LockMeeting')
        .mockResolvedValue({
          Success: true,
          Meeting: {
            ID: 'mtg-mod-1',
            Title: 'Host Mod Call',
            HostUserID: 'u-host',
            RoomName: 'mj-mtg-mod-1',
            Status: 'Live',
            LockState: 'Locked',
            AccessPolicy: 'Open',
            WaitingRoomEnabled: true,
            HasPasscode: false,
            ChatPolicy: 'Everyone',
            ScreenSharePolicy: 'Everyone',
            RecordingPolicy: 'Off',
            AllowPhoneDialIn: false,
            CreatedAt: '2026-12-01T00:00:00Z',
            UpdatedAt: '2026-12-01T00:00:00Z',
          },
        });

      const f = renderComponentFixture(MJLiveKitRoomComponent, {
        providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fakeController() }],
        inputs: {
          AutoStart: false,
          Mode: 'join',
          RoomName: 'mj-mtg-mod-1',
          MeetingID: 'mtg-mod-1',
          IsHost: true,
          EnableHostModeration: true,
        },
      });
      f.componentInstance.ServerUrl = 'wss://example.test';
      f.componentInstance.Token = 'token';
      f.componentInstance.ResolvedRoomName = 'mj-mtg-mod-1';
      f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
      f.detectChanges();
      await settle(f);

      const bar = f.nativeElement.querySelector('[data-testid="mj-host-moderation-bar"]');
      expect(bar).not.toBeNull();

      const modToggle = f.nativeElement.querySelector('[data-testid="mj-host-moderation-toggle"]') as HTMLButtonElement;
      modToggle.click();
      await settle(f);
      expect(listEntriesSpy).toHaveBeenCalledWith('mtg-mod-1');
      expect(participantsSpy).toHaveBeenCalledWith('mtg-mod-1');
      expect(f.componentInstance.CoHostIdentities).toEqual(['user-u-cohost']);

      const panel = f.nativeElement.querySelector('[data-testid="mj-host-moderation-panel"]');
      expect(panel).not.toBeNull();

      const muteAllBtn = f.nativeElement.querySelector('[data-testid="host-mute-all-btn"]') as HTMLButtonElement;
      muteAllBtn.click();
      await settle(f);
      expect(muteAllSpy).toHaveBeenCalledWith('mtg-mod-1');

      const lockBtn = f.nativeElement.querySelector('[data-testid="host-lock-meeting-btn"]') as HTMLButtonElement;
      lockBtn.click();
      await settle(f);
      expect(lockSpy).toHaveBeenCalledWith({ MeetingID: 'mtg-mod-1', LockState: 'Locked' });
      expect(f.componentInstance.LockState).toBe('Locked');
    });

    it('hides the Host Moderation bar from regular attendees', async () => {
      const attendeeFixture = renderComponentFixture(MJLiveKitRoomComponent, {
        providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fakeController() }],
        inputs: {
          AutoStart: false,
          Mode: 'join',
          RoomName: 'mj-mtg-wait-1',
          MeetingID: 'mtg-wait-1',
          IsHost: false,
          IsCoHost: false,
          EnableHostModeration: true,
        },
      });
      attendeeFixture.componentInstance.ServerUrl = 'wss://example.test';
      attendeeFixture.componentInstance.Token = 'token';
      attendeeFixture.componentInstance.ResolvedRoomName = 'mj-mtg-wait-1';
      attendeeFixture.componentRef.injector.get(ChangeDetectorRef).markForCheck();
      attendeeFixture.detectChanges();
      await settle(attendeeFixture);
      expect(attendeeFixture.nativeElement.querySelector('[data-testid="mj-host-moderation-bar"]')).toBeNull();
    });

    it('wires Host Waiting Room drawer to admit, admit all, and deny/ban entries', async () => {
      const waitingEntry = {
        ID: 'entry-1',
        MeetingID: 'mtg-wait-1',
        GuestDisplayName: 'Guest Jamie',
        GuestEmail: 'jamie@example.com',
        Status: 'Waiting' as const,
        RequestedAt: new Date().toISOString(),
        LobbyMessages: [],
      };
      vi.spyOn(GraphQLMeetingClient.prototype, 'ListWaitingRoomEntries').mockResolvedValue([waitingEntry]);
      vi.spyOn(GraphQLMeetingClient.prototype, 'MeetingParticipants').mockResolvedValue([]);
      const admitSpy = vi
        .spyOn(GraphQLMeetingClient.prototype, 'AdmitWaitingRoomEntry')
        .mockResolvedValue({ Success: true });
      const admitAllSpy = vi
        .spyOn(GraphQLMeetingClient.prototype, 'AdmitAllWaitingRoom')
        .mockResolvedValue([waitingEntry]);
      const denySpy = vi
        .spyOn(GraphQLMeetingClient.prototype, 'DenyWaitingRoomEntry')
        .mockResolvedValue({ Success: true });

      const hostFixture = renderComponentFixture(MJLiveKitRoomComponent, {
        providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fakeController() }],
        inputs: {
          AutoStart: false,
          Mode: 'join',
          RoomName: 'mj-mtg-wait-1',
          MeetingID: 'mtg-wait-1',
          IsHost: true,
          EnableHostModeration: true,
        },
      });
      hostFixture.componentInstance.ServerUrl = 'wss://example.test';
      hostFixture.componentInstance.Token = 'token';
      hostFixture.componentInstance.ResolvedRoomName = 'mj-mtg-wait-1';
      hostFixture.componentRef.injector.get(ChangeDetectorRef).markForCheck();
      hostFixture.detectChanges();
      await settle(hostFixture);

      const wrToggle = hostFixture.nativeElement.querySelector('[data-testid="mj-host-waiting-room-toggle"]') as HTMLButtonElement;
      wrToggle.click();
      await settle(hostFixture);

      expect(hostFixture.nativeElement.querySelector('[data-testid="mj-host-waiting-room-panel"]')).not.toBeNull();
      const admitBtn = hostFixture.nativeElement.querySelector('[data-testid="admit-entry-entry-1"]') as HTMLButtonElement;
      admitBtn.click();
      await settle(hostFixture);
      expect(admitSpy).toHaveBeenCalledWith({ EntryID: 'entry-1' });

      const admitAllBtn = hostFixture.nativeElement.querySelector('[data-testid="admit-all-waiting-btn"]') as HTMLButtonElement;
      admitAllBtn.click();
      await settle(hostFixture);
      expect(admitAllSpy).toHaveBeenCalledWith('mtg-wait-1');

      const banBtn = hostFixture.nativeElement.querySelector('[data-testid="ban-waiting-entry-entry-1"]') as HTMLButtonElement;
      banBtn.click();
      await settle(hostFixture);
      expect(denySpy).toHaveBeenCalledWith({ EntryID: 'entry-1', Ban: true, Note: undefined });
    });

    it('declines blocking recording consent on Automatic policy without calling Connect', async () => {
      const controller = fakeController({ Status: 'idle' });
      const declinedSpy = vi.fn();
      const f = renderComponentFixture(MJLiveKitRoomComponent, {
        providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => controller }],
        inputs: {
          Mode: 'join',
          RoomName: 'consent-decline-room',
          RecordingPolicy: 'Automatic',
          PreMintedServerUrl: 'wss://example.test',
          PreMintedToken: 'fixture',
          ShowPreJoin: false,
        },
      });
      f.componentInstance.Disconnected.subscribe(declinedSpy);
      await settle(f);

      expect(controller.Connect).not.toHaveBeenCalled();
      expect(f.componentInstance.RecordingConsentVisible).toBe(true);

      await f.componentInstance.OnRecordingConsentDeclined();
      expect(controller.Connect).not.toHaveBeenCalled();
      expect(f.componentInstance.RecordingConsentVisible).toBe(false);
      expect(f.componentInstance.RecordingConsentDeclinedForRoom).toBe(true);
      expect(declinedSpy).toHaveBeenCalledTimes(1);
    });

    it('supports Disabled ScreenSharePolicy and invokes server-backed SetParticipantScreenSharePermission', async () => {
      const updatePolicySpy = vi
        .spyOn(GraphQLMeetingClient.prototype, 'UpdateMeetingScreenSharePolicy')
        .mockResolvedValue({ Success: true });
      const permSpy = vi
        .spyOn(GraphQLMeetingClient.prototype, 'SetParticipantScreenSharePermission')
        .mockResolvedValue({ Success: true });

      const f = renderComponentFixture(MJLiveKitRoomComponent, {
        providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fakeController() }],
        inputs: {
          AutoStart: false,
          Mode: 'join',
          RoomName: 'mj-mtg-share-1',
          MeetingID: 'mtg-share-1',
          IsHost: true,
          EnableHostModeration: true,
          InitialSharePolicy: 'Disabled',
        },
      });
      f.componentInstance.ServerUrl = 'wss://example.test';
      f.componentInstance.Token = 'token';
      f.componentInstance.ResolvedRoomName = 'mj-mtg-share-1';
      await settle(f);

      expect(f.componentInstance.SharePolicy).toBe('Disabled');
      expect(f.componentInstance.CanLocalShareScreen).toBe(false);

      await f.componentInstance.UpdateSharePolicyHandler('HostOnly');
      await settle(f);
      expect(updatePolicySpy).toHaveBeenCalledWith({ MeetingID: 'mtg-share-1', ScreenSharePolicy: 'HostOnly' });

      await f.componentInstance.SetParticipantSharePermissionHandler('user-att-1', true);
      await settle(f);
      expect(permSpy).toHaveBeenCalledWith({
        MeetingID: 'mtg-share-1',
        TargetIdentity: 'user-att-1',
        CanShareScreen: true,
      });
    });

    it('builds InviteUrl relative to non-root ExplorerBaseUrl when JoinCode is set', () => {
      const f = renderComponentFixture(MJLiveKitRoomComponent, {
        providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fakeController() }],
        inputs: {
          AutoStart: false,
          Mode: 'join',
          RoomName: 'mj-mtg-subpath',
          JoinCode: 'SUB1234567',
          ExplorerBaseUrl: '/apps/explorer/',
        },
      });
      expect(f.componentInstance.InviteUrl).toMatch(/\/apps\/explorer\/meet\/SUB1234567$/);
    });

    it('shows blocking recording consent, mutes local media tracks mid-call, and disconnects on decline when RecordingStarted is broadcast by verified Host', async () => {
      const controller = fakeController({
        Status: 'connected',
        RoomName: 'mj-mtg-midrec',
        LocalMedia: { MicrophoneEnabled: true, CameraEnabled: true, ScreenShareEnabled: true },
        Remote: [{ ...person('user-host'), Role: 'host' }],
      });
      const f = renderComponentFixture(MJLiveKitRoomComponent, {
        providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => controller }],
        inputs: {
          AutoStart: false,
          Mode: 'join',
          RoomName: 'mj-mtg-midrec',
          RecordingPolicy: 'Allowed',
        },
      });
      f.componentInstance.ServerUrl = 'wss://example.test';
      f.componentInstance.Token = 'token';
      f.componentInstance.ResolvedRoomName = 'mj-mtg-midrec';
      f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
      f.detectChanges();
      await settle(f);

      const text = JSON.stringify({ Version: 1, Action: 'RecordingStarted', RequestedBy: 'Host' });
      f.componentInstance.OnRoomDataReceived({
        Topic: 'mj.moderation',
        Text: text,
        Bytes: new TextEncoder().encode(text),
        FromIdentity: 'user-host',
        FromDisplayName: 'Host',
        ReceivedAt: Date.now(),
      });
      await settle(f);

      expect(f.componentInstance.IsRecording).toBe(true);
      expect(f.componentInstance.RecordingConsentVisible).toBe(true);
      expect(controller.SetMicrophoneEnabled).toHaveBeenCalledWith(false);
      expect(controller.SetCameraEnabled).toHaveBeenCalledWith(false);
      expect(controller.SetScreenShareEnabled).toHaveBeenCalledWith(false);

      await f.componentInstance.OnRecordingConsentDeclined();
      expect(controller.Disconnect).toHaveBeenCalled();
    });

    it('B-P0-1: drops spoofed mj.moderation packets from non-Host/non-CoHost senders, requires explicit TargetIdentity on RequestUnmute, and reads RequestedByIdentity', async () => {
      const controller = fakeController({
        Status: 'connected',
        RoomName: 'mj-mtg-spoof',
        Local: person('user-alice', { Local: true }),
      });
      const f = renderComponentFixture(MJLiveKitRoomComponent, {
        providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => controller }],
        inputs: {
          AutoStart: false,
          Mode: 'join',
          RoomName: 'mj-mtg-spoof',
          RecordingPolicy: 'Allowed',
        },
      });
      f.componentInstance.ServerUrl = 'wss://example.test';
      f.componentInstance.Token = 'token';
      f.componentInstance.ResolvedRoomName = 'mj-mtg-spoof';
      f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
      f.detectChanges();
      await settle(f);

      // Spoofed RecordingStarted from random guest must be ignored
      const spoofedRec = JSON.stringify({ Version: 1, Action: 'RecordingStarted' });
      f.componentInstance.OnRoomDataReceived({
        Topic: 'mj.moderation',
        Text: spoofedRec,
        Bytes: new TextEncoder().encode(spoofedRec),
        FromIdentity: 'guest-attacker',
        ReceivedAt: Date.now(),
      });
      await settle(f);
      expect(f.componentInstance.IsRecording).toBe(false);
      expect(f.componentInstance.RecordingConsentVisible).toBe(false);

      // Server-originated RequestUnmute without TargetIdentity must be ignored
      const missingTarget = JSON.stringify({ Version: 1, Action: 'RequestUnmute', RequestedByIdentity: 'user-host' });
      f.componentInstance.OnRoomDataReceived({
        Topic: 'mj.moderation',
        Text: missingTarget,
        Bytes: new TextEncoder().encode(missingTarget),
        FromIdentity: '',
        ReceivedAt: Date.now(),
      });
      expect(f.componentInstance.UnmutePromptFrom).toBeNull();

      // Server-originated RequestUnmute with matching TargetIdentity & RequestedByIdentity displays prompt
      const validUnmute = JSON.stringify({
        Version: 1,
        Action: 'RequestUnmute',
        TargetIdentity: 'user-alice',
        RequestedByIdentity: 'user-host',
      });
      f.componentInstance.OnRoomDataReceived({
        Topic: 'mj.moderation',
        Text: validUnmute,
        Bytes: new TextEncoder().encode(validUnmute),
        FromIdentity: '',
        ReceivedAt: Date.now(),
      });
      expect(f.componentInstance.UnmutePromptFrom).toBe('user-host');
    });

    it('B-P0-2 & B-P1-4: blocks late-joiner when [IsRecording]=true, updates EffectiveIsCoHost on server RoleUpdated, surfaces WaitingRoomError, and wires ReclaimHostHandler', async () => {
      const controller = fakeController({
        Status: 'idle',
        RoomName: 'mj-mtg-late-rec',
        Local: person('user-bob', { Local: true }),
      });
      const f = renderComponentFixture(MJLiveKitRoomComponent, {
        providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => controller }],
        inputs: {
          Mode: 'join',
          RoomName: 'mj-mtg-late-rec',
          MeetingID: 'mtg-late-rec',
          RecordingPolicy: 'Allowed',
          IsRecording: true,
          CanReclaimHost: true,
          PreMintedServerUrl: 'wss://example.test',
          PreMintedToken: 'fixture',
          ShowPreJoin: false,
        },
      });
      await settle(f);
      expect(f.componentInstance.RecordingConsentVisible).toBe(true);
      expect(controller.Connect).not.toHaveBeenCalled();

      // Server-originated RoleUpdated flips EffectiveIsCoHost live
      const rolePacket = JSON.stringify({ Version: 1, Action: 'RoleUpdated', TargetIdentity: 'user-bob', Role: 'CoHost' });
      f.componentInstance.OnRoomDataReceived({
        Topic: 'mj.moderation',
        Text: rolePacket,
        Bytes: new TextEncoder().encode(rolePacket),
        FromIdentity: '',
        ReceivedAt: Date.now(),
      });
      expect(f.componentInstance.EffectiveIsCoHost).toBe(true);
      expect(f.componentInstance.EffectiveCanModerate).toBe(true);

      // WaitingRoom admit error is surfaced via WaitingRoomError
      vi.spyOn(GraphQLMeetingClient.prototype, 'AdmitWaitingRoomEntry').mockResolvedValue({
        Success: false,
        ErrorMessage: 'Entry expired',
      });
      vi.spyOn(GraphQLMeetingClient.prototype, 'ListWaitingRoomEntries').mockResolvedValue([]);
      await f.componentInstance.OnAdmitWaitingEntry('wr-expired');
      expect(f.componentInstance.WaitingRoomError).toBe('Entry expired');

      // ReclaimHostHandler invokes GraphQLMeetingClient.ReclaimHost and promotes local caller to Host
      const reclaimSpy = vi.spyOn(GraphQLMeetingClient.prototype, 'ReclaimHost').mockResolvedValue({
        Success: true,
        ClientToken: 'host-reclaimed-jwt',
      });
      await f.componentInstance.ReclaimHostHandler();
      expect(reclaimSpy).toHaveBeenCalledWith('mtg-late-rec');
      expect(f.componentInstance.IsHost).toBe(true);
      expect(f.componentInstance.Token).toBe('host-reclaimed-jwt');
    });

    it('closes ShowWaitingRoomPanel when opening Moderation panel and vice versa', async () => {
      const f = renderComponentFixture(MJLiveKitRoomComponent, {
        providers: [{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fakeController() }],
        inputs: { AutoStart: false, Mode: 'join', RoomName: 'mj-mtg-drawers', MeetingID: 'mtg-d1', IsHost: true },
      });
      await settle(f);

      await f.componentInstance.ToggleWaitingRoomPanel();
      expect(f.componentInstance.ShowWaitingRoomPanel).toBe(true);
      expect(f.componentInstance.ShowModerationPanel).toBe(false);

      await f.componentInstance.ToggleModerationPanel();
      expect(f.componentInstance.ShowModerationPanel).toBe(true);
      expect(f.componentInstance.ShowWaitingRoomPanel).toBe(false);

      await f.componentInstance.ToggleWaitingRoomPanel();
      expect(f.componentInstance.ShowWaitingRoomPanel).toBe(true);
      expect(f.componentInstance.ShowModerationPanel).toBe(false);
    });

    it('does not re-prompt blocking recording consent when LocalIdentityOverride matches pre-accepted consent', async () => {
      const recService = new RecordingPolicyService();
      recService.AcceptConsent('pre-accepted-room', 'guest-identity-99');

      const controller = fakeController({ Status: 'idle' });
      const f = renderComponentFixture(MJLiveKitRoomComponent, {
        providers: [
          { provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => controller },
          { provide: RecordingPolicyService, useValue: recService },
        ],
        inputs: {
          Mode: 'join',
          RoomName: 'pre-accepted-room',
          RecordingPolicy: 'Automatic',
          LocalIdentityOverride: 'guest-identity-99',
          PreMintedServerUrl: 'wss://example.test',
          PreMintedToken: 'fixture',
          ShowPreJoin: false,
        },
      });
      await settle(f);

      expect(f.componentInstance.RecordingConsentVisible).toBe(false);
      expect(f.componentInstance.CanAutoConnectRoom).toBe(true);
      expect(controller.Connect).toHaveBeenCalledTimes(1);
    });
  });
});

describe('MeetVoicesForModel: "Default model" follows the agent\'s configured Realtime model', () => {
  const models: RealtimeModelVoices[] = [
    { ModelID: 'AAAAAAAA-0000-4000-8000-000000000001', ModelName: 'First Live', Voices: [{ ID: 'alloy', Name: 'Alloy' }] },
    { ModelID: 'BBBBBBBB-0000-4000-8000-000000000002', ModelName: 'Gemini Live', Voices: [{ ID: 'puck', Name: 'Puck' }] },
  ];

  it("offers the agent's configured model's voices (by ID, any case, or by name) when no model is picked", () => {
    expect(MeetVoicesForModel(models, null, 'bbbbbbbb-0000-4000-8000-000000000002').map((v) => v.ID)).toEqual(['puck']);
    expect(MeetVoicesForModel(models, null, 'gemini live').map((v) => v.ID)).toEqual(['puck']);
  });

  it('falls back to the first model when the agent has no (or an unknown) configured model, and lets a pick win', () => {
    expect(MeetVoicesForModel(models, null, null).map((v) => v.ID)).toEqual(['alloy']);
    expect(MeetVoicesForModel(models, null, 'missing-model').map((v) => v.ID)).toEqual(['alloy']);
    expect(MeetVoicesForModel(models, 'AAAAAAAA-0000-4000-8000-000000000001', 'gemini live').map((v) => v.ID)).toEqual(['alloy']);
  });
});
