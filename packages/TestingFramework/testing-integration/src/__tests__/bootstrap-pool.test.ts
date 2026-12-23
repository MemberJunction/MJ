import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import sql from 'mssql';
import { LocalCacheManager } from '@memberjunction/core';
import { BootstrapIntegrationServer } from '../bootstrap';

const NO_CONNECTION = 'unit tests open no database connection';

/** Runs the server bootstrap until it creates its pool, and returns the config it passes to the driver. */
async function capturePoolConfig(): Promise<sql.config> {
    const createPool = vi.spyOn(sql, 'ConnectionPool').mockImplementation(function () { throw new Error(NO_CONNECTION); });
    await expect(BootstrapIntegrationServer()).rejects.toThrow(NO_CONNECTION);
    return createPool.mock.calls[0][0] as sql.config;
}

describe('BootstrapIntegrationServer SQL Server pool', () => {
    beforeEach(() => {
        vi.stubEnv('DB_PLATFORM', 'sqlserver');
        vi.stubEnv('DB_HOST', 'h');
        vi.stubEnv('DB_USERNAME', 'u');
        vi.stubEnv('DB_PASSWORD', 'p');
        vi.stubEnv('DB_DATABASE', 'd');
        vi.stubEnv('MJ_TEST_REQUEST_TIMEOUT', undefined);
        // Every test boots in the same process, so the cache that an earlier boot claimed must look free.
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(false);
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
