/**
 * Unit tests for AICLI provider initialization (SQL Server + PostgreSQL) and teardown.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockLoadAIConfig = vi.fn();
const mockSetProvider = vi.fn();
const mockStartup = vi.fn(async () => undefined);
const mockUserCacheRefresh = vi.fn(async () => undefined);
const mockGetServerPrincipal = vi.fn(() => ({ ID: 'sys-1', Name: 'System' }));
const mockSetupSQLServerClient = vi.fn();
const mockSetAdhocSQLAuthorizer = vi.fn();
const mockSetReadOnlyProviderFactory = vi.fn();

const mockSqlConnect = vi.fn(async () => undefined);
const mockSqlClose = vi.fn(async () => undefined);
const mockSqlPoolCtor = vi.fn();

const mockPgClientQuery = vi.fn(async () => ({ rows: [{ '?column?': 1 }] }));
const mockPgClientRelease = vi.fn();
const mockPgPoolConnect = vi.fn(async () => ({
  query: mockPgClientQuery,
  release: mockPgClientRelease,
}));
const mockPgPoolEnd = vi.fn(async () => undefined);
const mockPgPoolCtor = vi.fn();

const mockBuildPgSslConfig = vi.fn();
const mockResolvePgAuthMode = vi.fn(() => 'password');
const mockBuildPgPasswordSource = vi.fn(() => undefined);
const mockPgConfigWithSharedPool = vi.fn(async () => true);
const mockPgProviderDispose = vi.fn(async () => undefined);
const mockPgProviderConfigCtor = vi.fn();
const mockPgPoolOn = vi.fn();
const mockDiscoverMJConfig = vi.fn(() => ({ config: {}, configFilePath: '/tmp/mj.config.cjs' }));
const mockResolveStartupMode = vi.fn(() => ({ mode: 'task', source: 'default' }));
const rolloutConfig = { Mode: 'sensitive' as const, AllowBootstrapEntities: false };
const mockResolveRLSEnforcementRolloutConfig = vi.fn(() => rolloutConfig);

vi.mock('../config', () => ({
  LoadAIConfig: () => mockLoadAIConfig(),
}));

vi.mock('@memberjunction/dynamic-packages', () => ({
  DiscoverMJConfig: () => mockDiscoverMJConfig(),
  EffectiveProcessId: vi.fn(() => 'ai-cli'),
  LoadDynamicPackages: vi.fn(async () => undefined),
  StderrDynamicPackagesLogger: {},
}));

vi.mock('@memberjunction/core', () => ({
  SetProvider: (...args: unknown[]) => mockSetProvider(...args),
  ResolveStartupMode: (...args: unknown[]) => mockResolveStartupMode(...args),
  StartupManager: {
    Instance: {
      Startup: (...args: unknown[]) => mockStartup(...args),
    },
  },
}));

vi.mock('@memberjunction/generic-database-provider', () => ({
  ClientClauseScreen: {
    ProtectedBaseTablesOf: vi.fn(() => []),
    DialectFor: vi.fn(() => ({})),
    AssertFullStatementUsesReadableEntityViews: vi.fn(),
  },
  RenderPipeline: {
    Run: vi.fn(() => ({ Trace: { AfterTemplates: '' } })),
  },
  UserCache: {
    Instance: {
      Refresh: (...args: unknown[]) => mockUserCacheRefresh(...args),
    },
  },
  GetServerPrincipal: () => mockGetServerPrincipal(),
  ResolveRLSEnforcementRolloutConfig: (...args: unknown[]) => mockResolveRLSEnforcementRolloutConfig(...args),
}));

vi.mock('@memberjunction/sqlserver-dataprovider', () => ({
  setupSQLServerClient: (...args: unknown[]) => mockSetupSQLServerClient(...args),
  SQLServerProviderConfigData: class MockSQLServerProviderConfigData {
    constructor(public ConnectionPool: unknown, public MJCoreSchemaName: string, public CheckRefreshIntervalSeconds: number) {}
  },
}));

vi.mock('@memberjunction/postgresql-dataprovider', () => ({
  PostgreSQLDataProvider: class MockPostgreSQLDataProvider {
    public PlatformKey = 'postgresql';
    public ConfigWithSharedPool = mockPgConfigWithSharedPool;
    public Dispose = mockPgProviderDispose;
  },
  PostgreSQLProviderConfigData: class MockPostgreSQLProviderConfigData {
    constructor(public ConnectionConfig: unknown, public MJCoreSchemaName: string, public CheckRefreshIntervalSeconds: number) {
      mockPgProviderConfigCtor(ConnectionConfig, MJCoreSchemaName, CheckRefreshIntervalSeconds);
    }
  },
  MJPostgresTypes: { getTypeParser: vi.fn() },
  BuildPgSslConfig: (...args: unknown[]) => mockBuildPgSslConfig(...args),
  ResolvePgAuthMode: () => mockResolvePgAuthMode(),
  BuildPgPasswordSource: (...args: unknown[]) => mockBuildPgPasswordSource(...args),
}));

vi.mock('@memberjunction/actions', () => ({
  ActionEngineServer: {
    Instance: {
      SetAdhocSQLAuthorizer: (...args: unknown[]) => mockSetAdhocSQLAuthorizer(...args),
      SetReadOnlyProviderFactory: (...args: unknown[]) => mockSetReadOnlyProviderFactory(...args),
    },
  },
}));

vi.mock('mssql', () => ({
  default: {
    ConnectionPool: class MockSqlConnectionPool {
      constructor(config: unknown) {
        mockSqlPoolCtor(config);
      }
      connect = mockSqlConnect;
      close = mockSqlClose;
    },
  },
}));

vi.mock('pg', () => ({
  default: {
    Pool: class MockPgPool {
      constructor(config: unknown) {
        mockPgPoolCtor(config);
      }
      connect = mockPgPoolConnect;
      end = mockPgPoolEnd;
      on = mockPgPoolOn;
    },
  },
}));

vi.mock('@memberjunction/core-actions', () => ({}));
vi.mock('@memberjunction/ai-agents', () => ({}));
vi.mock('@memberjunction/ai-openai', () => ({}));
vi.mock('@memberjunction/ai-groq', () => ({}));
vi.mock('@memberjunction/ai-anthropic', () => ({}));
vi.mock('@memberjunction/ai-mistral', () => ({}));
vi.mock('@memberjunction/ai-cerebras', () => ({}));

import { InitializeMJProvider, CloseMJProvider } from '../lib/mj-provider';

describe('InitializeMJProvider', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await CloseMJProvider();
    mockBuildPgSslConfig.mockReturnValue(false);
    mockResolvePgAuthMode.mockReturnValue('password');
    mockBuildPgPasswordSource.mockReturnValue(undefined);
    mockPgConfigWithSharedPool.mockResolvedValue(true);
    mockSetupSQLServerClient.mockResolvedValue({ PlatformKey: 'sqlserver' });
  });

  afterEach(async () => {
    await CloseMJProvider();
  });

  it('initializes PostgreSQLDataProvider with SSL config and runtime credentials when dbPlatform is postgresql', async () => {
    const sslObj = { rejectUnauthorized: true, ca: '---CERT---' };
    mockBuildPgSslConfig.mockReturnValue(sslObj);
    mockLoadAIConfig.mockResolvedValue({
      dbPlatform: 'postgresql',
      dbHost: 'pg.internal.example',
      dbPort: 15453,
      dbDatabase: 'mj_pg',
      dbUsername: 'mj_runtime',
      dbPassword: 'runtime-password',
      coreSchema: '__mj',
    });

    const provider = await InitializeMJProvider();

    expect(provider).toBeTruthy();
    expect(mockSqlPoolCtor).not.toHaveBeenCalled();
    expect(mockSetupSQLServerClient).not.toHaveBeenCalled();
    expect(mockBuildPgSslConfig).toHaveBeenCalledWith('pg.internal.example');
    expect(mockPgPoolCtor).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'pg.internal.example',
        port: 15453,
        database: 'mj_pg',
        user: 'mj_runtime',
        password: 'runtime-password',
        ssl: sslObj,
      })
    );
    expect(mockPgPoolConnect).toHaveBeenCalledTimes(1);
    expect(mockPgClientQuery).toHaveBeenCalledWith('SELECT 1');
    expect(mockPgClientRelease).toHaveBeenCalledTimes(1);
    expect(mockPgProviderConfigCtor).toHaveBeenCalledWith(
      expect.objectContaining({
        Host: 'pg.internal.example',
        Port: 15453,
        Database: 'mj_pg',
        User: 'mj_runtime',
        Password: 'runtime-password',
        SSL: sslObj,
      }),
      '__mj',
      expect.any(Number)
    );
    expect(mockPgConfigWithSharedPool).toHaveBeenCalledTimes(1);
    expect(mockSetProvider).toHaveBeenCalledWith(provider);
    expect(mockUserCacheRefresh).toHaveBeenCalledWith(provider);
    expect(mockStartup).toHaveBeenCalledTimes(1);
    expect(mockSetAdhocSQLAuthorizer).toHaveBeenCalledTimes(1);
    expect(mockSetReadOnlyProviderFactory).toHaveBeenCalledTimes(1);

    await CloseMJProvider();
    expect(mockPgProviderDispose).toHaveBeenCalledTimes(1);
    expect(mockPgPoolEnd).toHaveBeenCalledTimes(1);
  });

  it('supports PostgreSQL token auth when PG_AUTH_MODE provides PasswordSource without static dbPassword', async () => {
    const tokenFn = vi.fn(async () => 'aad-token');
    mockResolvePgAuthMode.mockReturnValue('azure-entra');
    mockBuildPgPasswordSource.mockReturnValue(tokenFn);
    mockBuildPgSslConfig.mockReturnValue({ rejectUnauthorized: true });
    mockLoadAIConfig.mockResolvedValue({
      dbPlatform: 'postgresql',
      dbHost: 'myserver.postgres.database.azure.com',
      dbPort: 5432,
      dbDatabase: 'mj_pg',
      dbUsername: 'mj_managed_id',
      dbPassword: '',
      coreSchema: '__mj',
    });

    await InitializeMJProvider();

    expect(mockPgPoolCtor).toHaveBeenCalledWith(
      expect.objectContaining({
        user: 'mj_managed_id',
        password: tokenFn,
      })
    );
    expect(mockPgProviderConfigCtor).toHaveBeenCalledWith(
      expect.objectContaining({
        User: 'mj_managed_id',
        PasswordSource: tokenFn,
      }),
      '__mj',
      expect.any(Number)
    );
  });

  it('preserves SQL Server initialization and pool teardown when dbPlatform is sqlserver or omitted', async () => {
    mockLoadAIConfig.mockResolvedValue({
      dbHost: 'sql.internal.example',
      dbPort: 1433,
      dbDatabase: 'mj_sql',
      dbUsername: 'mj_runtime',
      dbPassword: 'sql-password',
      coreSchema: '__mj',
    });

    const provider = await InitializeMJProvider();

    expect(provider).toEqual({ PlatformKey: 'sqlserver' });
    expect(mockPgPoolCtor).not.toHaveBeenCalled();
    expect(mockSqlPoolCtor).toHaveBeenCalledWith(
      expect.objectContaining({
        server: 'sql.internal.example',
        port: 1433,
        database: 'mj_sql',
        user: 'mj_runtime',
        password: 'sql-password',
      })
    );
    expect(mockSqlConnect).toHaveBeenCalledTimes(1);
    expect(mockSetupSQLServerClient).toHaveBeenCalledTimes(1);

    await CloseMJProvider();
    expect(mockSqlClose).toHaveBeenCalledTimes(1);
  });

  describe('with a login that row-level security applies to', () => {
    const rlsEnforcement = { mode: 'all' };

    beforeEach(() => {
      mockDiscoverMJConfig.mockReturnValue({ config: { rlsEnforcement }, configFilePath: '/tmp/mj.config.cjs' });
    });

    it('gives the PostgreSQL provider the configured RLS rollout', async () => {
      mockLoadAIConfig.mockResolvedValue({ dbPlatform: 'postgresql', dbDatabase: 'mj_pg', dbUsername: 'mj_runtime', dbPassword: 'pw' });

      await InitializeMJProvider();

      expect(mockResolveRLSEnforcementRolloutConfig).toHaveBeenCalledWith({ rlsEnforcement });
      expect(mockPgConfigWithSharedPool).toHaveBeenCalledWith(
        expect.objectContaining({ RLSEnforcementRolloutConfig: rolloutConfig }),
        expect.anything()
      );
    });

    it('gives the SQL Server provider the configured RLS rollout', async () => {
      mockLoadAIConfig.mockResolvedValue({ dbDatabase: 'mj_sql', dbUsername: 'mj_runtime', dbPassword: 'pw' });

      await InitializeMJProvider();

      expect(mockResolveRLSEnforcementRolloutConfig).toHaveBeenCalledWith({ rlsEnforcement });
      expect(mockSetupSQLServerClient).toHaveBeenCalledWith(
        expect.objectContaining({ RLSEnforcementRolloutConfig: rolloutConfig })
      );
    });
  });

  it('handles an error on an idle PostgreSQL connection', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockLoadAIConfig.mockResolvedValue({ dbPlatform: 'postgresql', dbDatabase: 'mj_pg', dbUsername: 'mj_runtime', dbPassword: 'pw' });

    await InitializeMJProvider();

    const listener = mockPgPoolOn.mock.calls.find(([event]) => event === 'error')?.[1] as ((err: Error) => void) | undefined;
    expect(listener).toBeTypeOf('function');
    listener!(new Error('terminating connection'));
    expect(consoleError).toHaveBeenCalledWith(expect.any(String), 'terminating connection');
    consoleError.mockRestore();
  });

  it('names the missing half of a credential pair', async () => {
    mockLoadAIConfig.mockResolvedValue({ dbPlatform: 'postgresql', dbDatabase: 'mj_pg', dbUsername: '', dbPassword: 'pw' });

    await expect(InitializeMJProvider()).rejects.toThrow('Missing: dbUsername (env: DB_USERNAME)');
  });

  it('applies dbEncrypt and dbTrustServerCertificate to the SQL Server connection', async () => {
    mockLoadAIConfig.mockResolvedValue({
      dbDatabase: 'mj_sql', dbUsername: 'mj_runtime', dbPassword: 'pw', dbEncrypt: false, dbTrustServerCertificate: false,
    });

    await InitializeMJProvider();

    expect(mockSqlPoolCtor).toHaveBeenCalledWith(
      expect.objectContaining({ options: expect.objectContaining({ encrypt: false, trustServerCertificate: false }) })
    );
  });

  it('tells the user how to trust a self-signed SQL Server certificate', async () => {
    mockLoadAIConfig.mockResolvedValue({
      dbDatabase: 'mj_sql', dbUsername: 'mj_runtime', dbPassword: 'pw', dbTrustServerCertificate: false,
    });
    mockSqlConnect.mockRejectedValueOnce(
      Object.assign(new Error('Failed to connect to localhost:1433 - self-signed certificate'), { code: 'ESOCKET' })
    );

    await expect(InitializeMJProvider()).rejects.toThrow('DB_TRUST_SERVER_CERTIFICATE=1');
  });

  it('names the configured host and port when a refused connection reports no address', async () => {
    mockLoadAIConfig.mockResolvedValue({
      dbPlatform: 'postgresql', dbHost: 'localhost', dbPort: 15453, dbDatabase: 'mj_pg', dbUsername: 'mj_runtime', dbPassword: 'pw',
    });
    mockPgPoolConnect.mockRejectedValueOnce(Object.assign(new AggregateError([]), { code: 'ECONNREFUSED' }));

    await expect(InitializeMJProvider()).rejects.toThrow('Connection refused to localhost:15453');
  });

  it('limits how long the PostgreSQL pool waits for a connection', async () => {
    mockLoadAIConfig.mockResolvedValue({ dbPlatform: 'postgresql', dbDatabase: 'mj_pg', dbUsername: 'mj_runtime', dbPassword: 'pw' });

    await InitializeMJProvider();

    expect(mockPgPoolCtor).toHaveBeenCalledWith(expect.objectContaining({ connectionTimeoutMillis: 30_000 }));
  });

  it('uses startup.mode from the config on PostgreSQL', async () => {
    mockLoadAIConfig.mockResolvedValue({
      dbPlatform: 'postgresql', dbDatabase: 'mj_pg', dbUsername: 'mj_runtime', dbPassword: 'pw', startup: { mode: 'full' },
    });

    await InitializeMJProvider();

    expect(mockResolveStartupMode).toHaveBeenCalledWith({ configValue: 'full', defaultMode: 'task' });
  });
});
