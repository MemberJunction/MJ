import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const state = vi.hoisted(() => ({
    poolEndImpl: () => Promise.resolve(),
    disposeSpy: vi.fn(async () => undefined),
}));

vi.mock('pg', () => ({
    default: {
        Pool: class MockPgPool {
            async connect() {
                return {
                    query: async () => ({ rows: [{ '?column?': 1 }] }),
                    release: () => undefined,
                };
            }
            on() {
                return this;
            }
            end() {
                return state.poolEndImpl();
            }
        },
    },
}));

vi.mock('@memberjunction/postgresql-dataprovider', () => ({
    PostgreSQLDataProvider: class MockPGProvider {
        async ConfigWithSharedPool() {
            return true;
        }
        async Dispose() {
            return state.disposeSpy();
        }
    },
    PostgreSQLProviderConfigData: class MockPGConfigData {},
    MJPostgresTypes: {},
    BuildPgSslConfig: () => false,
    BuildPgPasswordSource: () => undefined,
    ResolvePgAuthMode: () => 'password',
}));

vi.mock('@memberjunction/generic-database-provider', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/generic-database-provider')>();
    return {
        ...actual,
        UserCache: { Instance: { Refresh: vi.fn(async () => undefined) } },
        GetServerPrincipal: vi.fn(() => undefined),
    };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        SetProvider: vi.fn(),
        ResolveStartupMode: vi.fn(() => ({ mode: 'task', source: 'default' })),
        StartupManager: { Instance: { Startup: vi.fn(async () => ({ success: true, results: [] })) } },
    };
});

import { InitializeProvider, CleanupProvider } from '../lib/provider-utils';

describe('CleanupProvider PostgreSQL teardown hardening', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        state.poolEndImpl = () => Promise.resolve();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('disposes the global provider and resolves within the bounded timeout when pgPool.end() hangs', async () => {
        vi.useFakeTimers();
        state.poolEndImpl = () => new Promise<void>(() => { /* never resolves — simulates a checked-out client */ });

        await InitializeProvider({
            dbPlatform: 'postgresql',
            dbHost: '127.0.0.1',
            dbPort: 5432,
            dbDatabase: 'testdb',
            dbUsername: 'postgres',
            dbPassword: 'pw',
            mjCoreSchema: '__mj',
        });

        let cleaned = false;
        const cleanupPromise = CleanupProvider().then(() => {
            cleaned = true;
        });

        await vi.advanceTimersByTimeAsync(4500);
        expect(cleaned).toBe(true);
        await cleanupPromise;
        expect(state.disposeSpy).toHaveBeenCalledTimes(1);
    });
});
