import { ChangeDetectorRef } from '@angular/core';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BehaviorSubject, EMPTY } from 'rxjs';
import { Participant } from 'livekit-client';
import { renderComponentFixture, query, clearOverlayContainers } from '@memberjunction/ng-test-utils';
import { LIVEKIT_ROOM_CONTROLLER_FACTORY } from '@memberjunction/ng-livekit-room';
import { LOCAL_MEDIA_CONTROLLER_FACTORY } from '@memberjunction/ng-realtime-media';
import type { ILocalMediaController, LocalMediaState } from '@memberjunction/ai-realtime-client/media';
import {
  LIVEKIT_ANNOTATE_TOPIC,
  LIVEKIT_ROOM_STATE_TOPIC,
  LiveKitRoomEventBus,
  SerializeAnnotateMessage,
  SerializeRoomStateMessage,
  type ILiveKitRoomController,
  type LiveKitParticipantView,
  type LiveKitRoomState,
} from '@memberjunction/livekit-room-core';
import { MJLiveKitRoomComponent } from './mj-livekit-room.component';
import { LiveKitMeetingControlsComponent } from './meetings/livekit-meeting-controls';

function makeParticipant(identity: string, overrides: Partial<LiveKitParticipantView> = {}): LiveKitParticipantView {
  const raw = new Participant(identity, identity, identity);
  vi.spyOn(raw, 'getTrackPublication').mockImplementation(() => undefined);
  return {
    Identity: identity,
    DisplayName: identity,
    IsLocal: identity === 'local-user',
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

function makeLocalMediaController(): ILocalMediaController {
  const initial: LocalMediaState = {
    Camera: { Status: 'off' },
    Microphone: { Status: 'off' },
    Devices: [],
  };
  const state = new BehaviorSubject<LocalMediaState>(initial);
  return {
    get State() {
      return state.value;
    },
    State$: state.asObservable(),
    GetStream: () => null,
    RefreshDevices: async () => [],
    Start: async () => ({ Status: 'cancelled' }),
    SwitchDevice: async () => ({ Status: 'cancelled' }),
    Stop: () => undefined,
    Dispose: () => state.complete(),
  };
}

function makeRoomController(initial: LiveKitRoomState) {
  const state = new BehaviorSubject<LiveKitRoomState>(initial);
  const events = new LiveKitRoomEventBus();
  const setScreenShareEnabled = vi.fn(async () => undefined);
  const setSharePolicy = vi.fn(async (policy) => {
    const next = { ...state.value, SharePolicy: policy };
    state.next(next);
    events.Emit('stateChanged', next);
    return true;
  });
  const setAllowAnnotations = vi.fn(async (allow: boolean) => {
    const next = { ...state.value, AllowAnnotations: allow };
    state.next(next);
    events.Emit('stateChanged', next);
    return true;
  });
  const sendAnnotation = vi.fn(async () => true);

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
    SetScreenShareEnabled: setScreenShareEnabled,
    ChangeScreenShare: vi.fn(async () => undefined),
    ToggleMicrophone: vi.fn(async () => true),
    ToggleCamera: vi.fn(async () => true),
    ToggleScreenShare: vi.fn(async () => true),
    StartAudio: vi.fn(async () => undefined),
    SwitchDevice: vi.fn(async () => undefined),
    ListDevices: vi.fn(async () => []),
    GetActiveDeviceId: vi.fn(() => null),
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
      TransportMode: 'direct',
      ConnectionQuality: 'good',
    })),
    SetSharePolicy: setSharePolicy,
    SetAllowAnnotations: setAllowAnnotations,
    SendAnnotation: sendAnnotation,
  };

  return { controller, state, events, setScreenShareEnabled, setSharePolicy, setAllowAnnotations, sendAnnotation };
}

describe('MJLiveKitRoomComponent SharePolicy, Takeover Dialog & Annotations (DOM)', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 0, 1280, 720)
    );
  });

  afterEach(() => {
    clearOverlayContainers();
    vi.restoreAllMocks();
  });

  it('enforces sharePolicy HostOnly and opens Takeover confirmation dialog when another participant shares', async () => {
    const fake = makeRoomController({
      Status: 'connected',
      RoomName: 'design-review',
      Local: makeParticipant('local-user', { IsLocal: true }),
      Remote: [makeParticipant('alice', { DisplayName: 'Alice Presenter', IsScreenSharing: true })],
      ActiveSpeakerIdentities: [],
      LocalMedia: { MicrophoneEnabled: true, CameraEnabled: false, ScreenShareEnabled: false },
      AudioPlaybackBlocked: false,
      NoiseFilterEnabled: false,
      BackgroundEffect: { Kind: 'none' },
      E2EEEnabled: false,
      SharePolicy: 'Everyone',
      AllowAnnotations: true,
    });

    const f = renderComponentFixture(MJLiveKitRoomComponent, {
      providers: [
        { provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fake.controller },
        { provide: LOCAL_MEDIA_CONTROLLER_FACTORY, useValue: () => makeLocalMediaController() },
      ],
      inputs: {
        Mode: 'join',
        RoomName: 'design-review',
        AutoStart: false,
        IsHost: false,
      },
    });
    f.componentInstance.ServerUrl = 'wss://lk.example.test';
    f.componentInstance.Token = 'tok';
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    f.detectChanges();
    await Promise.resolve();
    fake.events.Emit('stateChanged', fake.state.value);
    f.detectChanges();

    // Active remote share mounts the Zoom/Fit + Annotation stage
    expect(query(f, '[data-testid="mj-screen-share-stage"]')).not.toBeNull();
    expect(query(f, '[data-testid="share-zoom-pan-toolbar"]')).not.toBeNull();
    expect(query(f, '[data-testid="media-annotation-overlay"]')).not.toBeNull();

    // Toggle audio + motion contentHint and click Share -> Takeover confirmation dialog opens
    const audioCheckbox = query(f, '[data-testid="mj-share-audio-toggle"]') as HTMLInputElement;
    audioCheckbox.checked = true;
    audioCheckbox.dispatchEvent(new Event('change'));
    const hintSelect = query(f, '[data-testid="mj-share-content-hint"]') as HTMLSelectElement;
    hintSelect.value = 'motion';
    hintSelect.dispatchEvent(new Event('change'));

    // MJ Meet 2.0 has ONE Share button (the dock's); the binding's share request runs the same policy + takeover path.
    await f.componentInstance.OnRequestScreenShare();
    f.detectChanges();

    const dialog = query(f, '[data-testid="share-takeover-dialog"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain('Alice Presenter');
    expect(fake.setScreenShareEnabled).not.toHaveBeenCalled();

    // Cancel aborts takeover
    (query(f, '[data-testid="share-takeover-cancel"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(query(f, '[data-testid="share-takeover-dialog"]')).toBeNull();
    expect(fake.setScreenShareEnabled).not.toHaveBeenCalled();

    // Confirm takeover starts screen share with IncludeAudio + ContentHint
    // MJ Meet 2.0 has ONE Share button (the dock's); the binding's share request runs the same policy + takeover path.
    await f.componentInstance.OnRequestScreenShare();
    f.detectChanges();
    (query(f, '[data-testid="share-takeover-confirm"]') as HTMLButtonElement).click();
    await Promise.resolve();
    f.detectChanges();
    expect(fake.setScreenShareEnabled).toHaveBeenCalledWith(true, { IncludeAudio: true, ContentHint: 'motion' });

    // Inbound mj.roomState HostOnly disables sharing for non-host
    fake.events.Emit('dataReceived', {
      Text: SerializeRoomStateMessage({
        Version: 1,
        SpotlightIdentity: null,
        SharePolicy: 'HostOnly',
        AllowAnnotations: false,
        UpdatedByIdentity: 'host-1',
        UpdatedAt: Date.now(),
      }),
      Bytes: new Uint8Array(),
      Topic: LIVEKIT_ROOM_STATE_TOPIC,
      FromIdentity: 'host-1',
      ReceivedAt: Date.now(),
    });
    f.detectChanges();

    // The dock's one Share control is gated off for a non-host under HostOnly.
    expect(f.componentInstance.CanLocalShareScreen).toBe(false);
    expect(query(f, '[data-testid="mj-share-policy-locked-notice"]')).not.toBeNull();
    expect(query(f, '[data-testid="annotate-locked-badge"]')).not.toBeNull();

    // Inbound mj.annotate host stroke renders in SVG overlay even while participants are locked
    fake.events.Emit('dataReceived', {
      Text: SerializeAnnotateMessage({
        Version: 1,
        Action: 'stroke',
        SenderIdentity: 'alice',
        Stroke: {
          ID: 'remote-box-1',
          AuthorIdentity: 'alice',
          Tool: 'box',
          Color: 'var(--mj-brand-primary)',
          Width: 4,
          Points: [{ X: 0.2, Y: 0.2 }, { X: 0.8, Y: 0.8 }],
          CreatedAt: Date.now(),
        },
        UpdatedAt: Date.now(),
      }),
      Bytes: new Uint8Array(),
      Topic: LIVEKIT_ANNOTATE_TOPIC,
      FromIdentity: 'alice',
      ReceivedAt: Date.now(),
    });
    f.detectChanges();
    // Alice is a participant (non-host) while locked, so stroke is rejected!
    expect(query(f, '[data-stroke-id="remote-box-1"]')).toBeNull();

    f.destroy();
  });

  it('LiveKitMeetingControlsComponent enforces SharePolicy HostOnly and Takeover confirmation dialog', async () => {
    const fake = makeRoomController({
      Status: 'connected',
      RoomName: 'standup',
      Local: makeParticipant('local-user', { IsLocal: true }),
      Remote: [makeParticipant('bob', { DisplayName: 'Bob', IsScreenSharing: true })],
      ActiveSpeakerIdentities: [],
      LocalMedia: { MicrophoneEnabled: true, CameraEnabled: false, ScreenShareEnabled: false },
      AudioPlaybackBlocked: false,
      NoiseFilterEnabled: false,
      BackgroundEffect: { Kind: 'none' },
      E2EEEnabled: false,
      SharePolicy: 'Everyone',
      AllowAnnotations: true,
    });

    const f = renderComponentFixture(LiveKitMeetingControlsComponent, {
      inputs: { Controller: fake.controller, IsHost: true },
    });
    f.detectChanges();

    // Click Share while Bob shares -> shows takeover dialog
    (query(f, '[data-testid="meeting-share-screen-btn"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(query(f, '[data-testid="share-takeover-dialog"]')).not.toBeNull();

    (query(f, '[data-testid="share-takeover-confirm"]') as HTMLButtonElement).click();
    await Promise.resolve();
    expect(fake.setScreenShareEnabled).toHaveBeenCalledWith(true, { IncludeAudio: false, ContentHint: 'detail' });

    // Host toggles SharePolicy -> HostOnly and AllowAnnotations -> false
    const policySelect = query(f, '[data-testid="host-share-policy-select"]') as HTMLSelectElement;
    policySelect.value = 'HostOnly';
    policySelect.dispatchEvent(new Event('change'));
    await Promise.resolve();
    expect(fake.setSharePolicy).toHaveBeenCalledWith('HostOnly');

    (query(f, '[data-testid="host-allow-annotations-toggle"]') as HTMLButtonElement).click();
    await Promise.resolve();
    expect(fake.setAllowAnnotations).toHaveBeenCalledWith(false);
  });

  it('honors optional BeforeScreenShareRequest pre-flight hook and ToggleScreenShare() for Electron desktop hosts', async () => {
    const fake = makeRoomController({
      Status: 'connected',
      RoomName: 'desktop-voice',
      Local: makeParticipant('local-user', { IsLocal: true }),
      Remote: [],
      ActiveSpeakerIdentities: [],
      LocalMedia: { MicrophoneEnabled: true, CameraEnabled: false, ScreenShareEnabled: false },
      AudioPlaybackBlocked: false,
      NoiseFilterEnabled: false,
      BackgroundEffect: { Kind: 'none' },
      E2EEEnabled: false,
      SharePolicy: 'Everyone',
      AllowAnnotations: true,
    });

    const preflight = vi.fn<() => Promise<boolean>>();
    const f = renderComponentFixture(MJLiveKitRoomComponent, {
      providers: [
        { provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fake.controller },
        { provide: LOCAL_MEDIA_CONTROLLER_FACTORY, useValue: () => makeLocalMediaController() },
      ],
      inputs: {
        Mode: 'join',
        RoomName: 'desktop-voice',
        AutoStart: false,
        BeforeScreenShareRequest: preflight,
      },
    });
    f.componentInstance.ServerUrl = 'wss://lk.example.test';
    f.componentInstance.Token = 'tok';
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    f.detectChanges();
    await Promise.resolve();
    fake.events.Emit('stateChanged', fake.state.value);
    f.detectChanges();

    // When host pre-flight rejects (e.g., macOS Screen Recording TCC denied), screen share does not start
    preflight.mockResolvedValueOnce(false);
    await f.componentInstance.ToggleScreenShare();
    expect(preflight).toHaveBeenCalledTimes(1);
    expect(fake.setScreenShareEnabled).not.toHaveBeenCalled();

    // When host pre-flight allows, ToggleScreenShare proceeds to SetScreenShareEnabled(true, ...)
    preflight.mockResolvedValueOnce(true);
    await f.componentInstance.ToggleScreenShare();
    expect(preflight).toHaveBeenCalledTimes(2);
    expect(fake.setScreenShareEnabled).toHaveBeenCalledWith(true, { IncludeAudio: false, ContentHint: 'detail' });

    f.destroy();
  });
});
