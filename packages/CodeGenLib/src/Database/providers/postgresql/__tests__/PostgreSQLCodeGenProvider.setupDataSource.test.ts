import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PGConnectionConfig } from '@memberjunction/postgresql-dataprovider';

const mocks = vi.hoisted(() => ({
    pgConnection: vi.fn(),
    getPgConfig: vi.fn<() => PGConnectionConfig | undefined>(),
    providerConfig: vi.fn(),
    setProvider: vi.fn(),
    userCacheRefresh: vi.fn(),
    getServerPrincipal: vi.fn(),
    startup: vi.fn(),
}));

vi.mock('../../../../Config/pg-connection', () => ({
    PGConnection: mocks.pgConnection,
    GetPgConfig: mocks.getPgConfig,
}));

vi.mock('@memberjunction/postgresql-dataprovider', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/postgresql-dataprovider')>();
    return {
        ...actual,
        PostgreSQLDataProvider: vi.fn(function () {
            return {
                Config: mocks.providerConfig,
            };
        }),
    };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        SetProvider: mocks.setProvider,
        StartupManager: {
            Instance: {
                Startup: mocks.startup,
            },
        },
        ResolveStartupMode: vi.fn(() => ({ mode: 'task' })),
    };
});

vi.mock('@memberjunction/generic-database-provider', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/generic-database-provider')>();
    return {
        ...actual,
        UserCache: {
            Instance: {
                Refresh: mocks.userCacheRefresh,
            },
        },
        GetServerPrincipal: mocks.getServerPrincipal,
    };
});

vi.mock('../../../../Misc/status_logging', () => ({
    logError: vi.fn(),
    logStatus: vi.fn(),
    LogWarning: vi.fn(),
    StartSpinner: vi.fn(),
    SucceedSpinner: vi.fn(),
}));

import { PostgreSQLProviderConfigData } from '@memberjunction/postgresql-dataprovider';
import { PostgreSQLCodeGenProvider } from '../PostgreSQLCodeGenProvider';

describe('PostgreSQLCodeGenProvider.SetupDataSource', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.pgConnection.mockResolvedValue({ query: vi.fn() });
        mocks.providerConfig.mockResolvedValue(true);
        mocks.userCacheRefresh.mockResolvedValue(undefined);
        mocks.getServerPrincipal.mockReturnValue({ ID: 'user-1', Name: 'System' });
        mocks.startup.mockResolvedValue(undefined);
    });

    it('forwards SSL, PasswordSource, and pool options from GetPgConfig() into PostgreSQLProviderConfigData', async () => {
        const sslConfig = {
            rejectUnauthorized: true,
            ca: '-----BEGIN CERTIFICATE-----\nTESTCA\n-----END CERTIFICATE-----',
            servername: 'db.internal.example',
        };
        const passwordSource = vi.fn(async () => 'short-lived-token');
        const pgConfig: PGConnectionConfig = {
            Host: 'db.example.com',
            Port: 5433,
            Database: 'mj_prod',
            User: 'mj_codegen',
            Password: 'secret',
            PasswordSource: passwordSource,
            SSL: sslConfig,
            MaxConnections: 15,
            MinConnections: 2,
            IdleTimeoutMillis: 45000,
            ConnectionTimeoutMillis: 12000,
            Options: '-c statement_timeout=60000',
            MJCoreSchemaName: '__mj',
        };
        mocks.getPgConfig.mockReturnValue(pgConfig);

        const codeGenProvider = new PostgreSQLCodeGenProvider();
        await codeGenProvider.SetupDataSource();

        expect(mocks.providerConfig).toHaveBeenCalledTimes(1);
        const passedConfig = mocks.providerConfig.mock.calls[0][0] as PostgreSQLProviderConfigData;
        expect(passedConfig).toBeInstanceOf(PostgreSQLProviderConfigData);
        expect(passedConfig.ConnectionConfig.SSL).toEqual(sslConfig);
        expect(passedConfig.ConnectionConfig.PasswordSource).toBe(passwordSource);
        expect(passedConfig.ConnectionConfig.Options).toBe('-c statement_timeout=60000');
        expect(passedConfig.ConnectionConfig.MaxConnections).toBe(15);
        expect(passedConfig.ConnectionConfig.MinConnections).toBe(2);
        expect(passedConfig.ConnectionConfig.IdleTimeoutMillis).toBe(45000);
        expect(passedConfig.ConnectionConfig.ConnectionTimeoutMillis).toBe(12000);
    });

    it('preserves explicit SSL: false when pgConfig disables TLS', async () => {
        mocks.getPgConfig.mockReturnValue({
            Host: 'localhost',
            Database: 'mj_local',
            User: 'postgres',
            Password: 'pw',
            SSL: false,
        });

        const codeGenProvider = new PostgreSQLCodeGenProvider();
        await codeGenProvider.SetupDataSource();

        const passedConfig = mocks.providerConfig.mock.calls[0][0] as PostgreSQLProviderConfigData;
        expect(passedConfig.ConnectionConfig.SSL).toBe(false);
        expect(passedConfig.ConnectionConfig.Port).toBe(5432);
    });
});
