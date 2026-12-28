import { describe, expect, it, vi } from 'vitest';
import {
    CheckLiveApiReachable,
    DEFAULT_LIVE_API_PORT,
    HasLiveTestToken,
    IsLiveRequired,
    ResolveLiveGraphqlUrl,
    RunLivePreflight,
} from './integration/preflight';

describe('mobile integration preflight', () => {
    it('resolves the GraphQL URL with the same precedence as src/config/env.ts', () => {
        expect(ResolveLiveGraphqlUrl({})).toBe(`http://localhost:${DEFAULT_LIVE_API_PORT}/graphql`);
        expect(ResolveLiveGraphqlUrl({ EXPO_PUBLIC_MJ_API_HOST: '127.0.0.1', EXPO_PUBLIC_MJ_API_PORT: '4005' })).toBe(
            'http://127.0.0.1:4005/graphql',
        );
        expect(
            ResolveLiveGraphqlUrl({
                EXPO_PUBLIC_MJ_GRAPHQL_URL: 'https://api.example.com/graphql',
                EXPO_PUBLIC_MJ_API_PORT: '4005',
            }),
        ).toBe('https://api.example.com/graphql');
    });

    it('detects token presence and strict live flag cleanly', () => {
        expect(HasLiveTestToken({})).toBe(false);
        expect(HasLiveTestToken({ MJ_TEST_JWT: '   ' })).toBe(false);
        expect(HasLiveTestToken({ MJ_TEST_JWT: 'tok' })).toBe(true);

        expect(IsLiveRequired({})).toBe(false);
        expect(IsLiveRequired({ MJ_TEST_REQUIRE_LIVE: '0' })).toBe(false);
        expect(IsLiveRequired({ MJ_TEST_REQUIRE_LIVE: '1' })).toBe(true);
        expect(IsLiveRequired({ MJ_TEST_REQUIRE_LIVE: 'true' })).toBe(true);
    });

    it('skips cleanly when MJ_TEST_JWT is unset and MJ_TEST_REQUIRE_LIVE is false', async () => {
        const fetchSpy = vi.fn();
        const result = await RunLivePreflight({}, { FetchFn: fetchSpy });
        expect(result.Status).toBe('skipped');
        expect(result.Reason).toMatch(/MJ_TEST_JWT is not set/);
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('fails fast when MJ_TEST_REQUIRE_LIVE=1 and MJ_TEST_JWT is unset', async () => {
        await expect(RunLivePreflight({ MJ_TEST_REQUIRE_LIVE: '1' })).rejects.toThrow(
            /MJ_TEST_REQUIRE_LIVE is enabled, but MJ_TEST_JWT is unset/,
        );
    });

    it('succeeds when MJ_TEST_JWT is set and MJAPI responds on HTTP 200 or 400', async () => {
        const okFetch = vi.fn(async () => ({ Status: 200 }));
        const ready = await RunLivePreflight(
            { MJ_TEST_JWT: 'jwt-value', EXPO_PUBLIC_MJ_GRAPHQL_URL: 'http://127.0.0.1:4000/graphql' },
            { FetchFn: okFetch },
        );
        expect(ready.Status).toBe('ready');
        expect(ready.GraphqlUrl).toBe('http://127.0.0.1:4000/graphql');
        expect(okFetch).toHaveBeenCalledTimes(1);

        await expect(
            CheckLiveApiReachable('http://127.0.0.1:4000/graphql', {
                FetchFn: async () => ({ Status: 400 }),
            }),
        ).resolves.toBeUndefined();
    });

    it('fails fast with actionable diagnostics on connection error, timeout, or 503', async () => {
        await expect(
            CheckLiveApiReachable('http://127.0.0.1:4999/graphql', {
                TimeoutMs: 500,
                FetchFn: async () => {
                    throw new Error('fetch failed: ECONNREFUSED');
                },
            }),
        ).rejects.toThrow(/MJAPI is unreachable at http:\/\/127\.0\.0\.1:4999\/graphql.*ECONNREFUSED/);

        await expect(
            CheckLiveApiReachable('http://127.0.0.1:4999/graphql', {
                TimeoutMs: 250,
                FetchFn: async () => {
                    const abortErr = new Error('aborted');
                    abortErr.name = 'AbortError';
                    throw abortErr;
                },
            }),
        ).rejects.toThrow(/request timed out; timeout=250ms/);

        await expect(
            CheckLiveApiReachable('http://127.0.0.1:4999/graphql', {
                TimeoutMs: 500,
                FetchFn: async () => ({ Status: 503 }),
            }),
        ).rejects.toThrow(/HTTP 503/);
    });
});
