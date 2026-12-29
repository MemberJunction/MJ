import { describe, it, expect, vi, afterEach } from 'vitest';
import { LocalCacheManager } from '@memberjunction/core';
import { BootstrapIntegrationServer, serverProcessAlreadyClaimed } from '../bootstrap';
import { BootstrapIntegrationClient } from '../bootstrap-client';
import { AssertIntegrationStartupSucceeded, PreflightMJAPI } from '../bootstrap-shared';

/**
 * Proves the D1 anti-corruption guard WITHOUT a DB: when LocalCacheManager is
 * already initialized (i.e. we are mis-hosted in a process whose provider claimed
 * the cache first), the owning bootstraps refuse to run — before any connection or
 * config read — rather than silently no-op the instrumentation.
 */
describe('integration bootstrap ownership guard', () => {
    afterEach(() => { vi.restoreAllMocks(); });

    it('bootstrapIntegrationServer throws when the cache is already initialized', async () => {
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(true);
        await expect(BootstrapIntegrationServer()).rejects.toThrow(/must own its process/);
    });

    it('bootstrapIntegrationClient throws when the cache is already initialized', async () => {
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(true);
        await expect(BootstrapIntegrationClient()).rejects.toThrow(/must own its process/);
    });

    it('serverProcessAlreadyClaimed reflects LocalCacheManager.IsInitialized (the D1 host check)', () => {
        // The driver reads this to fail fast with an actionable message when a server bundle is
        // requested inside a live MJAPI (cache already claimed) rather than wedging instrumentation.
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(true);
        expect(serverProcessAlreadyClaimed()).toBe(true);
        vi.restoreAllMocks();
        vi.spyOn(LocalCacheManager.Instance, 'IsInitialized', 'get').mockReturnValue(false);
        expect(serverProcessAlreadyClaimed()).toBe(false);
    });

    it('PreflightMJAPI fails immediately without retrying on ECONNREFUSED', async () => {
        const err = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(err);
        await expect(PreflightMJAPI('http://localhost:4000/', 'test-key')).rejects.toThrow(/MJAPI is not reachable/);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('PreflightMJAPI retries transient timeout errors and succeeds when MJAPI responds', async () => {
        const timeoutErr = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        const okResponse = new Response(JSON.stringify({ data: { __typename: 'Query' } }), { status: 200 });
        const fetchSpy = vi.spyOn(globalThis, 'fetch')
            .mockRejectedValueOnce(timeoutErr)
            .mockResolvedValueOnce(okResponse);
        await expect(PreflightMJAPI('http://localhost:4000/', 'test-key')).resolves.toBeUndefined();
        expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it('AssertIntegrationStartupSucceeded logs non-fatal deferred failures without throwing', () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const startupResult = { success: true, results: [], totalDurationMs: 10 };
        const flushed = [
            { className: 'DelayedNonFatalEngine', success: false, severity: 'error' as const, error: new Error('boom'), durationMs: 5 },
        ];
        expect(() => AssertIntegrationStartupSucceeded('SQL Server', startupResult, flushed)).not.toThrow();
        expect(errorSpy).toHaveBeenCalledWith(
            expect.stringContaining("DelayedNonFatalEngine"),
            expect.objectContaining({ message: 'boom' }),
        );
    });

    it('AssertIntegrationStartupSucceeded throws on fatal flushed deferred engine failures', () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const startupResult = { success: true, results: [], totalDurationMs: 10 };
        const flushed = [
            { className: 'DelayedFatalEngine', success: false, severity: 'fatal' as const, error: new Error('fatal boom'), durationMs: 5 },
        ];
        expect(() => AssertIntegrationStartupSucceeded('PostgreSQL', startupResult, flushed)).toThrow(
            /Fatal startup engine failure during PostgreSQL integration bootstrap \(DelayedFatalEngine\): fatal boom/,
        );
        expect(errorSpy).toHaveBeenCalledTimes(1);
    });
});
