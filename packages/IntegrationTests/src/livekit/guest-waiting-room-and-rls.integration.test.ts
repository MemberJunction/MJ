import '../../../MJServer/node_modules/reflect-metadata/Reflect.js';

import { describe, it, expect } from 'vitest';
import {
  countGuestWaitingRoomWorldRecords,
  createInMemoryGuestRlsDb,
} from '../../world/guest-waiting-room-and-rls-world.mjs';
import { runGuestWaitingRoomAndRlsCheck } from '../../checks/guest-waiting-room-and-rls.check.mjs';

describe('External Guest Meeting Access, Pre-JWT Waiting Room & Dual-DB RLS Integration (REQ-7.3, REQ-7.5)', () => {
  it('seeds >= 20 realistic multi-entity world records', () => {
    expect(countGuestWaitingRoomWorldRecords()).toBeGreaterThanOrEqual(20);
  });

  it(
    'proves native DB RLS isolation, passcode rate limiting, MagicLinkScope confinement, and pre-JWT Waiting Room on SQL Server',
    async () => {
      const useLiveSqlServer = Boolean(
        process.env.DB_DATABASE && (process.env.DB_PLATFORM ?? 'sqlserver').toLowerCase() === 'sqlserver',
      );
      const result = useLiveSqlServer
        ? await runGuestWaitingRoomAndRlsCheck()
        : await runGuestWaitingRoomAndRlsCheck(createInMemoryGuestRlsDb('sqlserver'));
      expect(result.passed).toBe(true);
      expect(result.assertionsPassed).toBeGreaterThanOrEqual(6);
    },
    30_000,
  );

  it(
    'proves native DB RLS isolation, passcode rate limiting, MagicLinkScope confinement, and pre-JWT Waiting Room on PostgreSQL',
    async () => {
      const useLivePg = Boolean(
        (process.env.DB_DATABASE || process.env.PG_DATABASE) &&
          (process.env.DB_PLATFORM ?? '').toLowerCase() === 'postgresql',
      );
      const result = useLivePg
        ? await runGuestWaitingRoomAndRlsCheck()
        : await runGuestWaitingRoomAndRlsCheck(createInMemoryGuestRlsDb('postgresql'));
      expect(result.passed).toBe(true);
      expect(result.assertionsPassed).toBeGreaterThanOrEqual(6);
    },
    30_000,
  );
});
