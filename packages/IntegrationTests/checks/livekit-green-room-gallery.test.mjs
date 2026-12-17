import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { countLiveKitGreenRoomGalleryWorldRecords } from '../world/livekit-green-room-gallery-world.mjs';
import { runLiveKitGreenRoomGalleryCheck } from './livekit-green-room-gallery.check.mjs';

describe('LiveKit Green Room (UserInfoEngine), Paginated Gallery, Host Spotlight & Floating PiP Integration', () => {
  it('seeds >= 20 realistic multi-entity records across companies, users, participants, and tab transitions', () => {
    assert.ok(countLiveKitGreenRoomGalleryWorldRecords() >= 20);
  });

  it('verifies Green Room prefs roundtrip, Wake Lock lifecycle, 9/16/25 speaker-bubbled gallery, mj.roomState Host Spotlight, and MeetActiveSessionService', async () => {
    const result = await runLiveKitGreenRoomGalleryCheck();
    assert.equal(result.passed, true);
    assert.equal(result.assertionsPassed, 5);
  });
});
