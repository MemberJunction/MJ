import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { countLiveKitMediaDiagnosticsWorldRecords } from '../world/livekit-media-diagnostics-world.mjs';
import { runLiveKitMediaDiagnosticsCheck } from './livekit-media-diagnostics.check.mjs';

describe('LiveKit Adaptive Media, RNNoise Fallback, Hot-Swap, RMS Alert & WebRTC Diagnostics Integration', () => {
    it('seeds >= 20 realistic multi-entity world records across companies, users, deployments, devices, stats, and RMS frames', () => {
        assert.ok(countLiveKitMediaDiagnosticsWorldRecords() >= 20);
    });

    it('verifies adaptive simulcast defaults, RNNoise fallback, BT/USB hot-swap, muted-speech RMS, WebRTC stats, and E2EE policy', async () => {
        const result = await runLiveKitMediaDiagnosticsCheck();
        assert.equal(result.passed, true);
        assert.equal(result.assertionsPassed, 6);
    });
});
