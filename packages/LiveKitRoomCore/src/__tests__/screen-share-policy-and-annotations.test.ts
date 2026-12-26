import { describe, expect, it, vi } from 'vitest';
import { DataPacket_Kind, RoomEvent, Track, type TrackPublishOptions } from 'livekit-client';
import type { DisplayCapture, DisplayCaptureOptions, DisplayCaptureResult } from '@memberjunction/ai-realtime-client/media';
import {
  ApplyAnnotateMessage,
  CanParticipantShareScreen,
  ClampNormalizedCoord,
  FakeLiveKitRoomSdk,
  IsAnnotateTopic,
  LIVEKIT_ANNOTATE_TOPIC,
  LIVEKIT_ROOM_STATE_TOPIC,
  LiveKitRoomController,
  LiveKitScreenShare,
  NormalizeAnnotationPoints,
  ParseAnnotateMessage,
  ParseRoomStateMessage,
  PruneExpiredLasers,
  SerializeAnnotateMessage,
  SerializeRoomStateMessage,
  type LiveKitAnnotationRoomState,
} from '../index';

class FakeMediaStreamTrack extends EventTarget implements MediaStreamTrack {
  public contentHint = '';
  public enabled = true;
  public readonly muted = false;
  public readyState: MediaStreamTrackState = 'live';
  public Stopped = false;
  public label: string;
  public onended: ((this: MediaStreamTrack, ev: Event) => void) | null = null;
  public onmute: ((this: MediaStreamTrack, ev: Event) => void) | null = null;
  public onunmute: ((this: MediaStreamTrack, ev: Event) => void) | null = null;

  constructor(
    public readonly kind: 'video' | 'audio',
    public readonly id: string
  ) {
    super();
    this.label = `${kind}-${id}`;
  }

  public applyConstraints = vi.fn(async (): Promise<void> => undefined);
  public clone(): MediaStreamTrack {
    return this;
  }
  public getCapabilities(): MediaTrackCapabilities {
    return {};
  }
  public getConstraints(): MediaTrackConstraints {
    return {};
  }
  public getSettings(): MediaTrackSettings {
    return { displaySurface: 'browser' };
  }
  public stop(): void {
    this.Stopped = true;
    this.readyState = 'ended';
  }
}

function makeTrack(kind: 'video' | 'audio', id: string): FakeMediaStreamTrack {
  return new FakeMediaStreamTrack(kind, id);
}

function makeCapture(options: { withAudio?: boolean; contentHint?: 'detail' | 'motion' } = {}): {
  Capture: DisplayCapture;
  VideoTrack: MediaStreamTrack & { Stopped: boolean };
  AudioTrack?: MediaStreamTrack & { Stopped: boolean };
} {
  const videoTrack = makeTrack('video', 'screen-video');
  const audioTrack = options.withAudio ? makeTrack('audio', 'screen-audio') : undefined;
  if (options.contentHint) {
    videoTrack.contentHint = options.contentHint;
  }
  const capture: DisplayCapture = {
    Stream: {} as MediaStream,
    Track: videoTrack,
    AudioTrack: audioTrack,
    ContentHint: options.contentHint,
    Surface: 'tab',
    Label: 'Deck Tab',
    OnEnded: () => () => undefined,
    Stop: () => {
      videoTrack.stop();
      audioTrack?.stop();
    },
  };
  return { Capture: capture, VideoTrack: videoTrack, AudioTrack: audioTrack };
}

describe('LiveKitScreenShare ScreenShareAudio & contentHint', () => {
  it('publishes Track.Source.ScreenShareAudio when AudioTrack is present and applies contentHint', async () => {
    const { Capture, VideoTrack, AudioTrack } = makeCapture({ withAudio: true, contentHint: 'detail' });
    const published: Array<{ Track: MediaStreamTrack; Source?: Track.Source }> = [];
    const unpublished: MediaStreamTrack[] = [];
    const receivedOptions: DisplayCaptureOptions[] = [];

    const share = new LiveKitScreenShare(
      async (opts): Promise<DisplayCaptureResult> => {
        receivedOptions.push(opts);
        return { Status: 'started', Capture };
      },
      () => undefined
    );

    const participant = {
      publishTrack: async (track: MediaStreamTrack, opts?: TrackPublishOptions): Promise<void> => {
        published.push({ Track: track, Source: opts?.source });
      },
      unpublishTrack: async (track: MediaStreamTrack): Promise<void> => {
        unpublished.push(track);
      },
    };

    const outcome = await share.Start(participant, {
      PreferredSurface: 'tab',
      IncludeAudio: true,
      ContentHint: 'detail',
    });

    expect(outcome).toEqual({ Status: 'shared' });
    expect(receivedOptions[0]).toEqual({ PreferredSurface: 'tab', IncludeAudio: true, ContentHint: 'detail' });
    expect(VideoTrack.contentHint).toBe('detail');
    expect(published).toEqual([
      { Track: VideoTrack, Source: Track.Source.ScreenShare },
      { Track: AudioTrack, Source: Track.Source.ScreenShareAudio },
    ]);

    await share.Stop(participant);
    expect(unpublished).toEqual([VideoTrack, AudioTrack]);
    expect(VideoTrack.Stopped).toBe(true);
    expect(AudioTrack?.Stopped).toBe(true);
  });

  it('rolls back video track publication if ScreenShareAudio publish fails', async () => {
    const { Capture, VideoTrack, AudioTrack } = makeCapture({ withAudio: true, contentHint: 'motion' });
    const unpublished: MediaStreamTrack[] = [];
    const share = new LiveKitScreenShare(async () => ({ Status: 'started', Capture }), () => undefined);

    const participant = {
      publishTrack: async (track: MediaStreamTrack, opts?: TrackPublishOptions): Promise<void> => {
        if (opts?.source === Track.Source.ScreenShareAudio) {
          throw new Error('audio publish failed');
        }
      },
      unpublishTrack: async (track: MediaStreamTrack): Promise<void> => {
        unpublished.push(track);
      },
    };

    await expect(share.Start(participant, { IncludeAudio: true, ContentHint: 'motion' })).rejects.toThrow('audio publish failed');
    expect(VideoTrack.contentHint).toBe('motion');
    expect(unpublished).toEqual([VideoTrack]);
    expect(VideoTrack.Stopped).toBe(true);
    expect(AudioTrack?.Stopped).toBe(true);
  });
});

describe('mj.roomState sharePolicy & LiveKitRoomController enforcement', () => {
  it('serializes/parses SharePolicy and AllowAnnotations cleanly and evaluates CanParticipantShareScreen', () => {
    const raw = SerializeRoomStateMessage({
      Version: 1,
      SpotlightIdentity: null,
      SharePolicy: 'HostOnly',
      AllowAnnotations: false,
      UpdatedByIdentity: 'host-1',
      UpdatedAt: 1700000000100,
    });
    expect(ParseRoomStateMessage(raw)).toEqual({
      Version: 1,
      SpotlightIdentity: null,
      SharePolicy: 'HostOnly',
      AllowAnnotations: false,
      UpdatedByIdentity: 'host-1',
      UpdatedAt: 1700000000100,
    });
    expect(CanParticipantShareScreen('Everyone', false)).toBe(true);
    expect(CanParticipantShareScreen('HostOnly', false)).toBe(false);
    expect(CanParticipantShareScreen('HostOnly', true)).toBe(true);
  });

  it('blocks non-host screen sharing when sharePolicy is HostOnly and tracks ScreenShareAudio & contentHint', async () => {
    const fakeRoom = new FakeLiveKitRoomSdk('room-policy', 'guest-1', 'Guest One');
    const hostParticipant = fakeRoom.AddRemoteParticipant('host-1', {
      name: 'Alice Host',
      metadata: JSON.stringify({ mjRole: 'host' }),
    });
    const { Capture, VideoTrack, AudioTrack } = makeCapture({ withAudio: true, contentHint: 'detail' });

    const controller = new LiveKitRoomController({
      RoomFactory: () => fakeRoom,
      RequestScreenShare: async () => ({ Status: 'started', Capture }),
    });
    const errors: string[] = [];
    controller.Events.On('error', (e) => errors.push(e.Message));

    await controller.Connect('wss://lk.example.test', 'tok');
    await controller.SetScreenShareEnabled(true, { IncludeAudio: true, ContentHint: 'detail' });
    expect(controller.State.LocalMedia.ScreenShareEnabled).toBe(true);
    expect(controller.State.LocalMedia.ScreenShareAudioEnabled).toBe(true);
    expect(controller.State.LocalMedia.ScreenShareContentHint).toBe('detail');
    expect(fakeRoom.PublishedTracks.get(Track.Source.ScreenShareAudio)?.track.mediaStreamTrack).toBe(AudioTrack);

    // Host switches sharePolicy to HostOnly over mj.roomState -> active non-host share stops
    fakeRoom.Emit(
      RoomEvent.DataReceived,
      new TextEncoder().encode(
        SerializeRoomStateMessage({
          Version: 1,
          SpotlightIdentity: null,
          SharePolicy: 'HostOnly',
          AllowAnnotations: false,
          UpdatedByIdentity: 'host-1',
          UpdatedAt: Date.now(),
        })
      ),
      hostParticipant,
      DataPacket_Kind.RELIABLE,
      LIVEKIT_ROOM_STATE_TOPIC
    );
    await vi.waitFor(() => expect(controller.State.LocalMedia.ScreenShareEnabled).toBe(false));

    expect(controller.State.SharePolicy).toBe('HostOnly');
    expect(controller.State.AllowAnnotations).toBe(false);
    expect(VideoTrack.Stopped).toBe(true);

    // Attempting to share again as non-host emits error and stays blocked
    await controller.SetScreenShareEnabled(true);
    expect(controller.State.LocalMedia.ScreenShareEnabled).toBe(false);
    expect(errors.length).toBeGreaterThan(0);

    controller.Dispose();
  });

  it('revokes an active screen share when inbound mj.roomState transitions SharePolicy to Disabled', async () => {
    const fakeRoom = new FakeLiveKitRoomSdk('room-disabled', 'host-1', 'Host One');
    fakeRoom.localParticipant.metadata = JSON.stringify({ mjRole: 'host' });
    const remoteHost = fakeRoom.AddRemoteParticipant('host-2', {
      name: 'Co-Host',
      metadata: JSON.stringify({ mjRole: 'host' }),
    });
    const { Capture, VideoTrack } = makeCapture();

    const controller = new LiveKitRoomController({
      RoomFactory: () => fakeRoom,
      RequestScreenShare: async () => ({ Status: 'started', Capture }),
    });

    await controller.Connect('wss://lk.example.test', 'tok');
    await controller.SetScreenShareEnabled(true);
    expect(controller.State.LocalMedia.ScreenShareEnabled).toBe(true);

    fakeRoom.Emit(
      RoomEvent.DataReceived,
      new TextEncoder().encode(
        SerializeRoomStateMessage({
          Version: 1,
          SpotlightIdentity: null,
          SharePolicy: 'Disabled',
          UpdatedByIdentity: 'host-2',
          UpdatedAt: Date.now(),
        })
      ),
      remoteHost,
      DataPacket_Kind.RELIABLE,
      LIVEKIT_ROOM_STATE_TOPIC
    );

    await vi.waitFor(() => expect(controller.State.LocalMedia.ScreenShareEnabled).toBe(false));
    expect(controller.State.SharePolicy).toBe('Disabled');
    expect(VideoTrack.Stopped).toBe(true);
    controller.Dispose();
  });

  it('revokes an active local screen share when SetSharePolicy sets Disabled locally', async () => {
    const fakeRoom = new FakeLiveKitRoomSdk('room-local-disabled', 'host-1', 'Host One');
    fakeRoom.localParticipant.metadata = JSON.stringify({ mjRole: 'host' });
    const { Capture, VideoTrack } = makeCapture();

    const controller = new LiveKitRoomController({
      RoomFactory: () => fakeRoom,
      RequestScreenShare: async () => ({ Status: 'started', Capture }),
    });

    await controller.Connect('wss://lk.example.test', 'tok');
    await controller.SetScreenShareEnabled(true);
    expect(controller.State.LocalMedia.ScreenShareEnabled).toBe(true);

    await controller.SetSharePolicy('Disabled');
    await vi.waitFor(() => expect(controller.State.LocalMedia.ScreenShareEnabled).toBe(false));
    expect(VideoTrack.Stopped).toBe(true);
    controller.Dispose();
  });

  it('cancels an in-flight non-host screen share awaiting the browser picker when HostOnly arrives', async () => {
    const fakeRoom = new FakeLiveKitRoomSdk('room-toctou', 'guest-1', 'Guest One');
    const hostParticipant = fakeRoom.AddRemoteParticipant('host-1', {
      name: 'Alice Host',
      metadata: JSON.stringify({ mjRole: 'host' }),
    });
    const { Capture, VideoTrack } = makeCapture();
    let resolvePicker!: (result: DisplayCaptureResult) => void;
    const pickerPromise = new Promise<DisplayCaptureResult>((resolve) => {
      resolvePicker = resolve;
    });

    const controller = new LiveKitRoomController({
      RoomFactory: () => fakeRoom,
      RequestScreenShare: () => pickerPromise,
    });

    await controller.Connect('wss://lk.example.test', 'tok');
    const shareAttempt = controller.SetScreenShareEnabled(true);

    // Host switches to HostOnly while the guest's browser picker is still open
    fakeRoom.Emit(
      RoomEvent.DataReceived,
      new TextEncoder().encode(
        SerializeRoomStateMessage({
          Version: 1,
          SpotlightIdentity: null,
          SharePolicy: 'HostOnly',
          UpdatedByIdentity: 'host-1',
          UpdatedAt: Date.now(),
        })
      ),
      hostParticipant,
      DataPacket_Kind.RELIABLE,
      LIVEKIT_ROOM_STATE_TOPIC
    );

    // Picker now resolves — the share must be cancelled and never published
    resolvePicker({ Status: 'started', Capture });
    await shareAttempt;

    expect(controller.State.LocalMedia.ScreenShareEnabled).toBe(false);
    expect(VideoTrack.Stopped).toBe(true);
    expect(fakeRoom.PublishedTracks.has(Track.Source.ScreenShare)).toBe(false);
    controller.Dispose();
  });
});

describe('mj.annotate protocol & AllowAnnotations lock', () => {
  it('clamps normalized 0..1 coordinates and roundtrips pen/arrow/box/highlighter/laser messages', () => {
    expect(LIVEKIT_ANNOTATE_TOPIC).toBe('mj.annotate');
    expect(IsAnnotateTopic('mj.annotate')).toBe(true);
    expect(ClampNormalizedCoord(-0.25)).toBe(0);
    expect(ClampNormalizedCoord(1.4)).toBe(1);
    expect(ClampNormalizedCoord(Number.NaN)).toBe(0);
    expect(NormalizeAnnotationPoints([{ X: -1, Y: 0.5 }, { X: 2, Y: 0.75 }])).toEqual([
      { X: 0, Y: 0.5 },
      { X: 1, Y: 0.75 },
    ]);

    const raw = SerializeAnnotateMessage({
      Version: 1,
      Action: 'stroke',
      SenderIdentity: 'alice',
      Stroke: {
        ID: 's-1',
        AuthorIdentity: 'alice',
        Tool: 'arrow',
        Color: 'var(--mj-status-error)',
        Width: 4,
        Points: [
          { X: -0.2, Y: 0.25 },
          { X: 1.5, Y: 0.8 },
        ],
        CreatedAt: 1700000000200,
      },
      UpdatedAt: 1700000000200,
    });
    const parsed = ParseAnnotateMessage(raw);
    expect(parsed?.Action).toBe('stroke');
    expect(parsed?.Stroke?.Points).toEqual([
      { X: 0, Y: 0.25 },
      { X: 1, Y: 0.8 },
    ]);
    expect(ParseAnnotateMessage('{bad')).toBeNull();
  });

  it('enforces AllowAnnotations lock, undo, clear-mine, clear-all, and laser expiry', () => {
    let state: LiveKitAnnotationRoomState = { AllowAnnotations: true, Strokes: [], Lasers: [] };

    state = ApplyAnnotateMessage(
      state,
      {
        Version: 1,
        Action: 'stroke',
        SenderIdentity: 'alice',
        Stroke: {
          ID: 'a-1',
          AuthorIdentity: 'alice',
          Tool: 'pen',
          Color: 'var(--mj-brand-primary)',
          Width: 4,
          Points: [{ X: 0.1, Y: 0.1 }, { X: 0.3, Y: 0.3 }],
          CreatedAt: 1000,
        },
        UpdatedAt: 1000,
      },
      { IsHostSender: false }
    );
    state = ApplyAnnotateMessage(
      state,
      {
        Version: 1,
        Action: 'stroke',
        SenderIdentity: 'bob',
        Stroke: {
          ID: 'b-1',
          AuthorIdentity: 'bob',
          Tool: 'box',
          Color: 'var(--mj-status-success)',
          Width: 4,
          Points: [{ X: 0.2, Y: 0.2 }, { X: 0.6, Y: 0.6 }],
          CreatedAt: 1100,
        },
        UpdatedAt: 1100,
      },
      { IsHostSender: false }
    );
    expect(state.Strokes).toHaveLength(2);

    // Host locks annotations -> non-host stroke & clear-mine are ignored, host still draws
    state = ApplyAnnotateMessage(
      state,
      { Version: 1, Action: 'lock', AllowAnnotations: false, SenderIdentity: 'host-1', UpdatedAt: 1200 },
      { IsHostSender: true }
    );
    expect(state.AllowAnnotations).toBe(false);

    state = ApplyAnnotateMessage(
      state,
      {
        Version: 1,
        Action: 'stroke',
        SenderIdentity: 'alice',
        Stroke: {
          ID: 'a-blocked',
          AuthorIdentity: 'alice',
          Tool: 'highlighter',
          Color: 'var(--mj-status-warning)',
          Width: 4,
          Points: [{ X: 0.4, Y: 0.4 }, { X: 0.5, Y: 0.5 }],
          CreatedAt: 1300,
        },
        UpdatedAt: 1300,
      },
      { IsHostSender: false }
    );
    expect(state.Strokes).toHaveLength(2);

    state = ApplyAnnotateMessage(
      state,
      { Version: 1, Action: 'clear-mine', SenderIdentity: 'alice', UpdatedAt: 1350 },
      { IsHostSender: false }
    );
    expect(state.Strokes).toHaveLength(2);

    // Host unlocks -> clear-mine removes only Alice's strokes; undo removes Bob's; laser prunes cleanly
    state = ApplyAnnotateMessage(
      state,
      { Version: 1, Action: 'lock', AllowAnnotations: true, SenderIdentity: 'host-1', UpdatedAt: 1400 },
      { IsHostSender: true }
    );
    state = ApplyAnnotateMessage(
      state,
      { Version: 1, Action: 'clear-mine', SenderIdentity: 'alice', UpdatedAt: 1500 },
      { IsHostSender: false }
    );
    expect(state.Strokes.map((s) => s.ID)).toEqual(['b-1']);

    state = ApplyAnnotateMessage(
      state,
      {
        Version: 1,
        Action: 'laser',
        SenderIdentity: 'bob',
        Stroke: {
          ID: 'l-1',
          AuthorIdentity: 'bob',
          Tool: 'laser',
          Color: 'var(--mj-status-error)',
          Width: 4,
          Points: [{ X: 0.5, Y: 0.5 }],
          CreatedAt: 2000,
        },
        UpdatedAt: 2000,
      },
      { IsHostSender: false }
    );
    expect(PruneExpiredLasers(state.Lasers, 2500, 1500)).toHaveLength(1);
    expect(PruneExpiredLasers(state.Lasers, 3600, 1500)).toHaveLength(0);

    state = ApplyAnnotateMessage(
      state,
      { Version: 1, Action: 'clear-all', SenderIdentity: 'host-1', UpdatedAt: 4000 },
      { IsHostSender: true }
    );
    expect(state.Strokes).toEqual([]);
    expect(state.Lasers).toEqual([]);
  });

  it('enforces Everyone, HostOnly, and Disabled share policies consistently', () => {
    expect(CanParticipantShareScreen('Everyone', false)).toBe(true);
    expect(CanParticipantShareScreen('HostOnly', false)).toBe(false);
    expect(CanParticipantShareScreen('HostOnly', true)).toBe(true);
    expect(CanParticipantShareScreen('Disabled', true)).toBe(false);
    expect(CanParticipantShareScreen('Disabled', false)).toBe(false);
    expect(ParseRoomStateMessage(SerializeRoomStateMessage({ Version: 1, SpotlightIdentity: null, SharePolicy: 'Disabled', UpdatedAt: 100 }))?.SharePolicy).toBe('Disabled');
  });
});
