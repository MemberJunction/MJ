import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { countLiveKitRoomRegistryWorldRecords } from '../world/livekit-room-registry-world.mjs';
import { runLiveKitRoomRegistryCheck } from './livekit-room-registry.check.mjs';

describe('Multi-Instance LiveKitRoomRegistry Dual-DB Integration', () => {
  it('seeds a realistic multi-entity world fixture (>= 15 records across instances, orgs, users, rooms, leases)', () => {
    assert.ok(countLiveKitRoomRegistryWorldRecords() >= 15);
  });

  it('proves CAS SIP leasing, extension watcher failover, cross-instance auth, mj.turn fallback, and idempotent egress_ended against live DB', async () => {
    const result = await runLiveKitRoomRegistryCheck();
    assert.equal(result.passed, true);
    assert.ok(result.assertionsPassed >= 5);
  });
});
