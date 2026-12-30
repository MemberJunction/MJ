import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as core from '../../LiveKitRoomCore/dist/index.js';
import * as media from '../../AI/RealtimeClient/dist/media/index.js';
import * as meetSessionMod from '../../Angular/Explorer/base-application/dist/lib/meet-active-session.service.js';
import { LIVEKIT_GREEN_ROOM_GALLERY_WORLD } from '../world/livekit-green-room-gallery-world.mjs';

const requireFromLiveKitCore = createRequire(new URL('../../LiveKitRoomCore/package.json', import.meta.url));
const livekitClient = requireFromLiveKitCore('livekit-client');

/**
 * Cross-stack integration check verifying:
 * 1. UserInfoEngine-style Green Room preference serialization & roundtrip without localStorage.
 * 2. Speaker setSinkId, iOS audio unlock detection, and Screen Wake Lock acquire/dispose lifecycle.
 * 3. 9/16/25 paginated gallery, speaker-first page-1 bubbling, view filters, and Host Spotlight synced over mj.roomState.
 * 4. L3 MeetActiveSessionService call lifecycle across Explorer tab transitions.
 */
export async function runLiveKitGreenRoomGalleryCheck() {
  let assertionsPassed = 0;

  // 1. Multi-user Green Room UserInfoEngine settings roundtrip (zero browser storage)
  for (const user of LIVEKIT_GREEN_ROOM_GALLERY_WORLD.Users) {
    const userSettings = new Map();
    const prefs = new media.GreenRoomMediaPrefs(() => ({
      GetSetting: (key) => userSettings.get(key),
      SetSettingDebounced: (key, value) => {
        userSettings.set(key, value);
      },
    }));

    const initial = prefs.Load();
    assert.equal(initial.BackgroundEffect, 'none');

    const saved = prefs.Save(user.GreenRoomSettings);
    assert.equal(saved.SpeakerDeviceID, user.GreenRoomSettings.SpeakerDeviceID);
    assert.equal(saved.BackgroundEffect, user.GreenRoomSettings.BackgroundEffect);
    assert.equal(saved.NoiseFilterEnabled, user.GreenRoomSettings.NoiseFilterEnabled);

    const raw = userSettings.get(media.GREEN_ROOM_DEFAULTS_PREF_KEY);
    assert.equal(typeof raw, 'string');
    const reloaded = prefs.Load();
    assert.deepEqual(reloaded, saved);
  }
  assertionsPassed++;

  // 2. Speaker sinkId, iOS unlock detection, and Wake Lock acquire/release lifecycle
  const iosUser = LIVEKIT_GREEN_ROOM_GALLERY_WORLD.Users[2];
  assert.equal(media.IsIosAudioUnlockNeeded(iosUser.UserAgent), true);
  assert.equal(media.IsIosAudioUnlockNeeded('Mozilla/5.0 (Macintosh; Intel Mac OS X)'), false);

  let routedSink = null;
  const sinkApplied = await media.ApplyAudioSinkId(
    {
      setSinkId: async (id) => {
        routedSink = id;
      },
    },
    'spk-studio-display'
  );
  assert.equal(sinkApplied, true);
  assert.equal(routedSink, 'spk-studio-display');

  let wakeLockReleased = false;
  const listeners = new Map();
  const wakeLock = new media.GreenRoomWakeLockManager(
    {
      request: async () => ({
        released: false,
        release: async () => {
          wakeLockReleased = true;
        },
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    },
    {
      visibilityState: 'visible',
      addEventListener: (type, cb) => listeners.set(type, cb),
      removeEventListener: (type) => listeners.delete(type),
    }
  );
  const acquired = await wakeLock.Acquire();
  assert.equal(acquired, true);
  assert.equal(wakeLock.IsHeld, true);
  await wakeLock.Dispose();
  assert.equal(wakeLockReleased, true);
  assert.equal(listeners.size, 0);
  assertionsPassed++;

  // 3. Paginated Gallery (9/16/25), active-speaker page-1 bubbling & Host Spotlight precedence
  const participants = LIVEKIT_GREEN_ROOM_GALLERY_WORLD.Participants;
  const page1 = core.SortAndPaginateGalleryTiles({
    Participants: participants,
    ActiveSpeakerIdentities: ['attendee-18'],
    LastSpokeAtByIdentity: { 'attendee-16': 9500 },
    PageSize: 9,
    PageIndex: 0,
  });
  assert.equal(page1.TotalPages, 3);
  assert.equal(page1.PageItems.length, 9);
  assert.equal(page1.PageItems[0].Identity, 'attendee-18'); // Speaking tile on page 3 bubbled to slot 0
  assert.equal(page1.PageItems[1].Identity, 'attendee-16'); // Recent speaker bubbled right behind

  const hostSpotlighted = core.SortAndPaginateGalleryTiles({
    Participants: participants,
    ActiveSpeakerIdentities: ['attendee-18'],
    HostSpotlightIdentity: 'attendee-21',
    LocalPinnedIdentity: 'attendee-04',
    HideSelfView: true,
    HideNonVideo: false,
    PageSize: 16,
    PageIndex: 0,
  });
  assert.equal(hostSpotlighted.SpotlightIdentity, 'attendee-21');
  assert.equal(hostSpotlighted.PageItems[0].Identity, 'attendee-21');
  assert.equal(hostSpotlighted.PageItems.some((p) => p.IsLocal), false);
  assert.equal(hostSpotlighted.TotalPages, 2);
  assertionsPassed++;

  // 4. LiveKitRoomController mj.roomState Host Spotlight broadcast & ingest
  const fakeSdk = new core.FakeLiveKitRoomSdk();
  const hostParticipant = fakeSdk.AddRemoteParticipant('alice-host', { name: 'Alice Host' });
  const controller = new core.LiveKitRoomController({ RoomFactory: () => fakeSdk });
  await controller.Connect('wss://lk.example.test', 'tok-host', {
    SpeakerDeviceId: 'spk-studio-display',
  });
  await controller.SetHostSpotlight('attendee-21');
  assert.equal(controller.State.HostSpotlightIdentity, 'attendee-21');
  assert.equal(fakeSdk.PublishedDataCalls.at(-1)?.Options?.topic, core.LIVEKIT_ROOM_STATE_TOPIC);

  const remotePayload = new TextEncoder().encode(
    core.SerializeRoomStateMessage({
      Version: 1,
      SpotlightIdentity: 'attendee-05',
      UpdatedByIdentity: 'alice-host',
      UpdatedAt: Date.now(),
    })
  );
  fakeSdk.Emit(
    livekitClient.RoomEvent.DataReceived,
    remotePayload,
    hostParticipant,
    livekitClient.DataPacket_Kind.RELIABLE,
    core.LIVEKIT_ROOM_STATE_TOPIC
  );
  assert.equal(controller.State.HostSpotlightIdentity, 'attendee-05');
  controller.Dispose();
  assertionsPassed++;

  // 5. Explorer MeetActiveSessionService call lifecycle across tab switches
  const sessionSvc = new meetSessionMod.MeetActiveSessionService();
  let micMuted = false;
  const ownerToken = 'owner-exec-sync';
  assert.equal(
    sessionSvc.RegisterSession(
      {
        SessionId: 'mtg-exec-sync',
        RoomName: 'mj-mtg-exec-sync',
        MeetingId: 'mtg-exec-sync',
        Title: 'Executive Sync',
        SourceDriverClass: 'MeetingsResource',
        MicrophoneEnabled: true,
        CameraEnabled: true,
        ScreenShareEnabled: false,
        ActiveSpeakerName: 'Attendee 18',
        ParticipantCount: participants.length,
        PreviewVideoStream: null,
      },
      ownerToken,
      {
        ToggleMicrophone: () => {
          micMuted = !micMuted;
          sessionSvc.UpdateSession({ MicrophoneEnabled: !micMuted }, ownerToken);
        },
        LeaveCall: () => {
          sessionSvc.UnregisterSession(ownerToken);
        },
      }
    ),
    true
  );
  assert.equal(sessionSvc.HasActiveCall, true);
  assert.equal(sessionSvc.Current.ParticipantCount, 22);
  await sessionSvc.ToggleMicrophone();
  assert.equal(sessionSvc.Current.MicrophoneEnabled, false);
  await sessionSvc.LeaveCall();
  assert.equal(sessionSvc.HasActiveCall, false);
  assertionsPassed++;

  return { passed: true, assertionsPassed };
}
