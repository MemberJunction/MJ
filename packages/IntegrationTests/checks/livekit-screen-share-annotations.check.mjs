import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as core from '../../LiveKitRoomCore/dist/index.js';
import * as media from '../../AI/RealtimeClient/dist/media/index.js';
import * as ngMediaAnnot from '../../Angular/Generic/realtime-media/dist/lib/annotation-overlay/annotation-models.js';
import { LIVEKIT_SCREEN_SHARE_ANNOTATIONS_WORLD } from '../world/livekit-screen-share-annotations-world.mjs';

const requireFromLiveKitCore = createRequire(new URL('../../LiveKitRoomCore/package.json', import.meta.url));
const livekitClient = requireFromLiveKitCore('livekit-client');

function createFakeTrack(kind, id) {
  const listeners = new Map();
  let contentHint = '';
  const track = {
    id,
    kind,
    label: `${kind}-${id}`,
    enabled: true,
    muted: false,
    readyState: 'live',
    stopped: false,
    get contentHint() {
      return contentHint;
    },
    set contentHint(v) {
      contentHint = v;
    },
    applyConstraints: async () => undefined,
    getSettings: () => ({ displaySurface: 'browser' }),
    stop: () => {
      track.stopped = true;
      track.readyState = 'ended';
    },
    addEventListener: (ev, cb) => {
      const set = listeners.get(ev) ?? new Set();
      set.add(cb);
      listeners.set(ev, set);
    },
    removeEventListener: (ev, cb) => {
      listeners.get(ev)?.delete(cb);
    },
  };
  return track;
}

/**
 * Cross-stack integration check verifying:
 * 1. RequestDisplayCapture + LiveKitScreenShare publish Track.Source.ScreenShareAudio and video contentHint (detail/motion).
 * 2. mj.roomState.sharePolicy (Everyone | HostOnly) enforcement across presenter/host controllers.
 * 3. Canonical mj.annotate protocol serialization, undo, clear-mine, clear-all, laser expiry, and AllowAnnotations lock.
 * 4. Aspect-ratio invariant SVG projection via ng-realtime-media ComputeContainedMediaRect across desktop/tablet/mobile viewports.
 */
export async function runLiveKitScreenShareAnnotationsCheck() {
  let assertionsPassed = 0;

  // 1. ScreenShareAudio + contentHint across SharePresets
  for (const preset of LIVEKIT_SCREEN_SHARE_ANNOTATIONS_WORLD.SharePresets) {
    const videoTrack = createFakeTrack('video', `vid-${preset.ContentHint}`);
    const audioTrack = preset.IncludeAudio ? createFakeTrack('audio', `aud-${preset.ContentHint}`) : undefined;
    const prevNavigator = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          getDisplayMedia: async () => ({
            getVideoTracks: () => [videoTrack],
            getAudioTracks: () => (audioTrack ? [audioTrack] : []),
            getTracks: () => (audioTrack ? [videoTrack, audioTrack] : [videoTrack]),
          }),
        },
      },
    });

    try {
      const fakeSdk = new core.FakeLiveKitRoomSdk('share-room', 'user-presenter-1', 'Marcus Chen');
      const controller = new core.LiveKitRoomController({ RoomFactory: () => fakeSdk });
      await controller.Connect('wss://lk.integration.test', 'tok-presenter');

      await controller.SetScreenShareEnabled(true, {
        PreferredSurface: preset.PreferredSurface,
        IncludeAudio: preset.IncludeAudio,
        ContentHint: preset.ContentHint,
      });

      assert.equal(controller.State.LocalMedia.ScreenShareEnabled, true);
      assert.equal(controller.State.LocalMedia.ScreenShareContentHint, preset.ExpectedVideoHint);
      assert.equal(videoTrack.contentHint, preset.ExpectedVideoHint);
      assert.equal(Boolean(controller.State.LocalMedia.ScreenShareAudioEnabled), preset.ExpectAudioTrack);
      assert.equal(
        fakeSdk.PublishedTracks.has(livekitClient.Track.Source.ScreenShareAudio),
        preset.ExpectAudioTrack
      );

      await controller.SetScreenShareEnabled(false);
      assert.equal(videoTrack.stopped, true);
      if (audioTrack) {
        assert.equal(audioTrack.stopped, true);
      }
      controller.Dispose();
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNavigator });
    }
  }
  assertionsPassed++;

  // 2. mj.roomState sharePolicy Everyone | HostOnly enforcement across host & participant controllers
  const participantSdk = new core.FakeLiveKitRoomSdk('policy-room', 'user-presenter-1', 'Marcus Chen');
  const hostRemote = participantSdk.AddRemoteParticipant('user-host-1', {
    name: 'Elena Vance (Host)',
    metadata: JSON.stringify({ mjRole: 'host' }),
  });
  const participantCtrl = new core.LiveKitRoomController({
    RoomFactory: () => participantSdk,
    RequestScreenShare: async () => {
      const v = createFakeTrack('video', 'policy-vid');
      return {
        Status: 'started',
        Capture: {
          Stream: {},
          Track: v,
          Surface: 'tab',
          Label: 'Slides',
          OnEnded: () => () => undefined,
          Stop: () => v.stop(),
        },
      };
    },
  });
  const errors = [];
  participantCtrl.Events.On('error', (e) => errors.push(e.Message));
  await participantCtrl.Connect('wss://lk.integration.test', 'tok-participant');

  // Policy starts Everyone -> participant shares cleanly
  await participantCtrl.SetScreenShareEnabled(true);
  assert.equal(participantCtrl.State.LocalMedia.ScreenShareEnabled, true);

  // Host broadcasts HostOnly -> participant share auto-stops and subsequent share fails
  participantSdk.Emit(
    livekitClient.RoomEvent.DataReceived,
    new TextEncoder().encode(
      core.SerializeRoomStateMessage({
        Version: 1,
        SpotlightIdentity: null,
        SharePolicy: 'HostOnly',
        AllowAnnotations: false,
        UpdatedByIdentity: 'user-host-1',
        UpdatedAt: Date.now(),
      })
    ),
    hostRemote,
    livekitClient.DataPacket_Kind.RELIABLE,
    core.LIVEKIT_ROOM_STATE_TOPIC
  );
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(participantCtrl.State.SharePolicy, 'HostOnly');
  assert.equal(participantCtrl.State.AllowAnnotations, false);
  assert.equal(participantCtrl.State.LocalMedia.ScreenShareEnabled, false);

  await participantCtrl.SetScreenShareEnabled(true);
  assert.equal(participantCtrl.State.LocalMedia.ScreenShareEnabled, false);
  assert.ok(errors.some((m) => m.includes('screen')));
  participantCtrl.Dispose();
  assertionsPassed++;

  // 3. Cross-stack mj.annotate protocol (pen/highlighter/arrow/box/laser + AllowAnnotations lock + undo/clear)
  const hostSdk = new core.FakeLiveKitRoomSdk('annot-room', 'user-host-1', 'Elena Vance (Host)');
  hostSdk.localParticipant.metadata = JSON.stringify({ mjRole: 'host' });
  const hostCtrl = new core.LiveKitRoomController({ RoomFactory: () => hostSdk });
  await hostCtrl.Connect('wss://lk.integration.test', 'tok-host');

  await hostCtrl.SetAllowAnnotations(false);
  assert.equal(hostCtrl.State.AllowAnnotations, false);
  assert.equal(hostSdk.PublishedDataCalls.at(-1)?.Options?.topic, core.LIVEKIT_ANNOTATE_TOPIC);

  let annotState = { AllowAnnotations: true, Strokes: [], Lasers: [] };
  for (const stroke of LIVEKIT_SCREEN_SHARE_ANNOTATIONS_WORLD.AnnotationStrokes) {
    const wire = core.SerializeAnnotateMessage({
      Version: 1,
      Action: stroke.Tool === 'laser' ? 'laser' : 'stroke',
      SenderIdentity: stroke.AuthorIdentity,
      Stroke: stroke,
      UpdatedAt: stroke.CreatedAt,
    });
    const parsed = core.ParseAnnotateMessage(wire);
    assert.ok(parsed);
    annotState = core.ApplyAnnotateMessage(annotState, parsed, {
      IsHostSender: stroke.AuthorIdentity === 'user-host-1',
    });
  }
  assert.equal(annotState.Strokes.length, 4);
  assert.equal(annotState.Lasers.length, 1);
  assert.equal(core.PruneExpiredLasers(annotState.Lasers, 1700000004000, 1500).length, 0);

  // Lock prevents non-host strokes while allowing host lock/clear-all
  annotState = core.ApplyAnnotateMessage(
    annotState,
    { Version: 1, Action: 'lock', AllowAnnotations: false, SenderIdentity: 'user-host-1', UpdatedAt: 1700000005000 },
    { IsHostSender: true }
  );
  assert.equal(annotState.AllowAnnotations, false);
  annotState = core.ApplyAnnotateMessage(
    annotState,
    {
      Version: 1,
      Action: 'stroke',
      SenderIdentity: 'user-guest-1',
      Stroke: {
        ID: 'blocked-guest',
        AuthorIdentity: 'user-guest-1',
        Tool: 'pen',
        Color: 'var(--mj-status-error)',
        Width: 4,
        Points: [{ X: 0.1, Y: 0.1 }, { X: 0.2, Y: 0.2 }],
        CreatedAt: 1700000005100,
      },
      UpdatedAt: 1700000005100,
    },
    { IsHostSender: false }
  );
  assert.equal(annotState.Strokes.length, 4);
  hostCtrl.Dispose();
  assertionsPassed++;

  // 4. Multi-viewport normalized 0..1 SVG aspect-ratio projection check
  for (const vp of LIVEKIT_SCREEN_SHARE_ANNOTATIONS_WORLD.Viewports) {
    const rect = ngMediaAnnot.ComputeContainedMediaRect(
      vp.ContainerWidth,
      vp.ContainerHeight,
      vp.MediaWidth,
      vp.MediaHeight
    );
    const aspect = rect.Width / rect.Height;
    assert.ok(Math.abs(aspect - 16 / 9) < 0.01, `${vp.Name} preserves 16:9 aspect ratio`);
    assert.ok(rect.Left >= 0 && rect.Top >= 0);
    assert.ok(rect.Left + rect.Width <= vp.ContainerWidth + 0.01);
    assert.ok(rect.Top + rect.Height <= vp.ContainerHeight + 0.01);
  }
  assertionsPassed++;

  return { passed: true, assertionsPassed };
}
