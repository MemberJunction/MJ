import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const state = vi.hoisted(() => ({
    poolOn: vi.fn(),
    configWithSharedPool: vi.fn(async (_config: unknown, _pool: unknown) => true),
    setupSQLServerClient: vi.fn(async (_config: unknown, _options: unknown) => ({ PlatformKey: 'sqlserver' })),
}));

vi.mock('pg', () => ({
    default: {
        Pool: class MockPgPool {
            on = state.poolOn;
            async connect() {
                return { query: async () => ({ rows: [] }), release: () => undefined };
            }
            async end() {
                return undefined;
            }
        },
    },
}));

vi.mock('mssql', () => ({
    default: {
        ConnectionPool: class MockSqlPool {
            connected = false;
            async connect() {
                return this;
            }
        },
    },
}));

vi.mock('@memberjunction/postgresql-dataprovider', () => ({
    PostgreSQLDataProvider: class MockPGProvider {
        ConfigWithSharedPool = state.configWithSharedPool;
    },
    PostgreSQLProviderConfigData: class MockPGConfigData {},
    MJPostgresTypes: {},
    BuildPgSslConfig: () => false,
    BuildPgPasswordSource: () => undefined,
    ResolvePgAuthMode: () => 'password',
}));

vi.mock('@memberjunction/sqlserver-dataprovider', () => ({
    SQLServerProviderConfigData: class MockSQLConfigData {},
    setupSQLServerClient: state.setupSQLServerClient,
}));

vi.mock('@memberjunction/generic-database-provider', () => ({
    UserCache: { Instance: { Refresh: vi.fn(async () => undefined) } },
    GetServerPrincipal: vi.fn(() => undefined),
}));

vi.mock('@memberjunction/core', () => ({
    SetProvider: vi.fn(),
    ResolveStartupMode: vi.fn(() => ({ mode: 'task', source: 'default' })),
    StartupManager: { Instance: { Startup: vi.fn(async () => ({ success: true, results: [] })) } },
}));

import { InitializeProvider, CleanupProvider } from '../lib/provider-utils';

describe('InitializeProvider', () => {
    const RLSEnforcementRolloutConfig = { Mode: 'sensitive' as const };
    const baseConfig = { dbHost: '127.0.0.1', dbDatabase: 'testdb', dbUsername: 'mj_runtime', dbPassword: 'pw' };

    beforeEach(() => vi.clearAllMocks());
    afterEach(() => CleanupProvider());

    it('passes the RLS rollout to the PostgreSQL provider', async () => {
        await InitializeProvider({ ...baseConfig, dbPlatform: 'postgresql', RLSEnforcementRolloutConfig });
        expect(state.configWithSharedPool.mock.calls[0][0]).toMatchObject({ RLSEnforcementRolloutConfig });
    });

    it('passes the RLS rollout to the SQL Server provider', async () => {
        await InitializeProvider({ ...baseConfig, dbPlatform: 'sqlserver', RLSEnforcementRolloutConfig });
        expect(state.setupSQLServerClient.mock.calls[0][0]).toMatchObject({ RLSEnforcementRolloutConfig });
    });

    it('handles an error on an idle PostgreSQL connection', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await InitializeProvider({ ...baseConfig, dbPlatform: 'postgresql' });

        const listener = state.poolOn.mock.calls.find(([event]) => event === 'error')?.[1] as ((err: Error) => void) | undefined;
        expect(listener).toBeTypeOf('function');
        listener!(new Error('terminating connection'));
        expect(consoleError).toHaveBeenCalledWith(expect.any(String), 'terminating connection');
        consoleError.mockRestore();
    });
});
