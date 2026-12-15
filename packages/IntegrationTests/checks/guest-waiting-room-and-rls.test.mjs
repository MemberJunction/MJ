import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { countGuestWaitingRoomWorldRecords } from '../world/guest-waiting-room-and-rls-world.mjs';
import {
  runGuestWaitingRoomAndRlsCheck,
  runGuestWaitingRoomSimulationCheck,
} from './guest-waiting-room-and-rls.check.mjs';

const hasSqlServer = Boolean(
  (process.env.SQLSERVER_DATABASE || process.env.DB_DATABASE) &&
    (process.env.SQLSERVER_PASSWORD || process.env.DB_PASSWORD) &&
    (process.env.SQLSERVER_DATABASE || (process.env.DB_PLATFORM ?? 'sqlserver').toLowerCase() === 'sqlserver'),
);
const hasPostgres = Boolean(
  process.env.PG_DATABASE ||
    (process.env.DB_DATABASE && (process.env.DB_PLATFORM ?? '').toLowerCase() === 'postgresql'),
);

describe('External Guest Meeting Access, Pre-JWT Waiting Room & Dual-DB RLS Integration', () => {
  it('seeds >= 20 multi-entity records and passes deterministic in-memory simulation helpers', async () => {
    assert.ok(countGuestWaitingRoomWorldRecords() >= 20);
    const sim = await runGuestWaitingRoomSimulationCheck('sqlserver');
    assert.equal(sim.passed, true);
    assert.equal(sim.simulated, true);
  });

  it('proves real SQL Server kernel RLS and GuestMeetingResolver workflow (skips honestly if SQL Server env absent)', { skip: !hasSqlServer }, async () => {
    const result = await runGuestWaitingRoomAndRlsCheck({ platform: 'sqlserver' });
    assert.equal(result.passed, true);
    assert.equal(result.platform, 'sqlserver');
    assert.ok(result.assertionsPassed >= 8);
  });

  it('proves real PostgreSQL kernel RLS and GuestMeetingResolver workflow (skips honestly if PostgreSQL env absent)', { skip: !hasPostgres }, async () => {
    const result = await runGuestWaitingRoomAndRlsCheck({ platform: 'postgresql' });
    assert.equal(result.passed, true);
    assert.equal(result.platform, 'postgresql');
    assert.ok(result.assertionsPassed >= 8);
  });
});
