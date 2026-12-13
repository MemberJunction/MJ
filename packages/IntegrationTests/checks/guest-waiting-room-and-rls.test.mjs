import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  countGuestWaitingRoomWorldRecords,
  createInMemoryGuestRlsDb,
} from '../world/guest-waiting-room-and-rls-world.mjs';
import { runGuestWaitingRoomAndRlsCheck } from './guest-waiting-room-and-rls.check.mjs';

describe('External Guest Meeting Access, Pre-JWT Waiting Room & Dual-DB RLS Integration', () => {
  it('seeds >= 20 multi-entity records spanning organizations, hosts, co-hosts, attendees, guests, and banned users', () => {
    assert.ok(countGuestWaitingRoomWorldRecords() >= 20);
  });

  it('proves native DB RLS isolation, passcode rate limiting, MagicLinkScope confinement, and pre-JWT Waiting Room on SQL Server dialect', async () => {
    const useLiveDb = Boolean(process.env.DB_DATABASE && (process.env.DB_PLATFORM ?? 'sqlserver').toLowerCase() === 'sqlserver');
    const result = useLiveDb
      ? await runGuestWaitingRoomAndRlsCheck()
      : await runGuestWaitingRoomAndRlsCheck(createInMemoryGuestRlsDb('sqlserver'));
    assert.equal(result.passed, true);
    assert.ok(result.assertionsPassed >= 6);
  });

  it('proves native DB RLS isolation, passcode rate limiting, MagicLinkScope confinement, and pre-JWT Waiting Room on PostgreSQL dialect', async () => {
    const useLivePg = Boolean(
      (process.env.DB_DATABASE || process.env.PG_DATABASE) &&
        (process.env.DB_PLATFORM ?? '').toLowerCase() === 'postgresql',
    );
    const result = useLivePg
      ? await runGuestWaitingRoomAndRlsCheck()
      : await runGuestWaitingRoomAndRlsCheck(createInMemoryGuestRlsDb('postgresql'));
    assert.equal(result.passed, true);
    assert.ok(result.assertionsPassed >= 6);
  });
});
