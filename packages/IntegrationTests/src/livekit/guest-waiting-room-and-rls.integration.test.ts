import '../../../MJServer/node_modules/reflect-metadata/Reflect.js';

import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { countGuestWaitingRoomWorldRecords } from '../../world/guest-waiting-room-and-rls-world.mjs';
import {
  runGuestWaitingRoomAndRlsCheck,
  runGuestWaitingRoomSimulationCheck,
} from '../../checks/guest-waiting-room-and-rls.check.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const ROOT_ENV_PATH = resolve(REPO_ROOT, '.env');
if (!process.env.DB_DATABASE && existsSync(ROOT_ENV_PATH) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(ROOT_ENV_PATH);
}

function hasRealSqlServerConfig() {
  const db = process.env.SQLSERVER_DATABASE ?? process.env.DB_DATABASE;
  const pwd = process.env.SQLSERVER_PASSWORD ?? process.env.DB_PASSWORD;
  const isDefaultSqlServer = (process.env.DB_PLATFORM ?? 'sqlserver').trim().toLowerCase() === 'sqlserver';
  return Boolean(db && pwd && (process.env.SQLSERVER_DATABASE || isDefaultSqlServer));
}

function hasRealPostgresConfig() {
  return Boolean(
    process.env.PG_DATABASE ||
      (process.env.DB_DATABASE && (process.env.DB_PLATFORM ?? '').trim().toLowerCase() === 'postgresql'),
  );
}

describe('External Guest & RLS Simulation Unit Checks (No DB)', () => {
  it('seeds >= 20 realistic multi-entity world records and validates passcode/scope helpers', async () => {
    expect(countGuestWaitingRoomWorldRecords()).toBeGreaterThanOrEqual(20);
    const simResult = await runGuestWaitingRoomSimulationCheck('postgresql');
    expect(simResult.passed).toBe(true);
    expect(simResult.simulated).toBe(true);
    expect(simResult.assertionsPassed).toBeGreaterThanOrEqual(4);
  });
});

describe('External Guest Meeting Access, Pre-JWT Waiting Room & Dual-DB Kernel RLS Integration (REQ-7.3, REQ-7.5)', () => {
  const sqlServerConfigured = hasRealSqlServerConfig();
  const postgresConfigured = hasRealPostgresConfig();

  it.skipIf(!sqlServerConfigured)(
    'exercises real SQLServerDataProvider, installed V202612130500 security policies, kernel RLS, and guest admission workflows',
    async () => {
      const result = await runGuestWaitingRoomAndRlsCheck({ platform: 'sqlserver' });
      expect(result.passed).toBe(true);
      expect(result.platform).toBe('sqlserver');
      expect(result.assertionsPassed).toBeGreaterThanOrEqual(8);
    },
    60_000,
  );

  it.skipIf(!postgresConfigured)(
    'exercises real PostgreSQLDataProvider, installed V202612130500 pg_policies, kernel RLS, and guest admission workflows',
    async () => {
      const result = await runGuestWaitingRoomAndRlsCheck({ platform: 'postgresql' });
      expect(result.passed).toBe(true);
      expect(result.platform).toBe('postgresql');
      expect(result.assertionsPassed).toBeGreaterThanOrEqual(8);
    },
    60_000,
  );
});
