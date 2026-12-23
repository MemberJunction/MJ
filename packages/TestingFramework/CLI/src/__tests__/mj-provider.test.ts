import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import sql from 'mssql';

vi.mock('../utils/config-loader', () => ({
  LoadMJConfig: async () => ({ dbPlatform: 'sqlserver', dbHost: 'h', dbDatabase: 'd', dbUsername: 'u', dbPassword: 'p' }),
}));

import { InitializeMJProvider } from '../lib/mj-provider';

const NO_CONNECTION = 'unit tests open no database connection';

/** Runs the provider setup until it creates its pool, and returns the config it passes to the driver. */
async function capturePoolConfig(): Promise<sql.config> {
  const createPool = vi.spyOn(sql, 'ConnectionPool').mockImplementation(function () { throw new Error(NO_CONNECTION); });
  await expect(InitializeMJProvider()).rejects.toThrow(NO_CONNECTION);
  return createPool.mock.calls[0][0] as sql.config;
}

describe('InitializeMJProvider SQL Server pool', () => {
  beforeEach(() => {
    vi.stubEnv('MJ_TEST_REQUEST_TIMEOUT', undefined);
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => { vi.unstubAllEnvs(); });

  it('gives a statement more time than the 15 second default of the mssql driver', async () => {
    const config = await capturePoolConfig();
    expect(config.requestTimeout).toBeGreaterThan(15_000);
  });

  it('takes the request timeout from MJ_TEST_REQUEST_TIMEOUT', async () => {
    vi.stubEnv('MJ_TEST_REQUEST_TIMEOUT', '45000');
    const config = await capturePoolConfig();
    expect(config.requestTimeout).toBe(45_000);
  });
});
