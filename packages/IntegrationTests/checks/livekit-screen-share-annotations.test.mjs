import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { countLiveKitScreenShareAnnotationsWorldRecords } from '../world/livekit-screen-share-annotations-world.mjs';
import { runLiveKitScreenShareAnnotationsCheck } from './livekit-screen-share-annotations.check.mjs';

describe('LiveKit Screen Share Audio, ContentHint, SharePolicy & mj.annotate Integration', () => {
  it('seeds >= 20 multi-entity records across companies, users, presets, viewports, strokes, and policies', () => {
    assert.ok(countLiveKitScreenShareAnnotationsWorldRecords() >= 20);
  });

  it('verifies ScreenShareAudio, contentHint, sharePolicy HostOnly enforcement, mj.annotate protocol, and multi-viewport SVG geometry', async () => {
    const result = await runLiveKitScreenShareAnnotationsCheck();
    assert.equal(result.passed, true);
    assert.equal(result.assertionsPassed, 4);
  });
});
