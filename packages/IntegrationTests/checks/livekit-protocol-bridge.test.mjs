import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { countLiveKitProtocolWorldRecords } from '../world/livekit-protocol-world.mjs';
import { runLiveKitProtocolBridgeCheck } from './livekit-protocol-bridge.check.mjs';

describe('LiveKit Protocol, Token Security & bridge-room-transcript-sink / ParseParticipantIdentity Integration', () => {
    it('seeds a realistic multi-entity world fixture (>= 20 records across orgs, users, agents, rooms, transcripts)', () => {
        assert.ok(countLiveKitProtocolWorldRecords() >= 20);
    });

    it('passes cross-stack bridge-room-transcript-sink and ParseParticipantIdentity checks across Core, Server, LiveKitBridge, and AI/Agents', async () => {
        const result = await runLiveKitProtocolBridgeCheck();
        assert.equal(result.passed, true);
        assert.equal(result.assertionsPassed, 7);
        assert.equal(result.persistedDetailCount, 3);
    });
});
