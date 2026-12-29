import { DatabaseProviderBase, IMetadataProvider, ResolveStartupMode, SetProvider, StartupManager, type RLSEnforcementRolloutConfig } from '@memberjunction/core';
import { ClientClauseScreen, GetServerPrincipal, RenderPipeline, ResolveRLSEnforcementRolloutConfig, UserCache } from '@memberjunction/generic-database-provider';
import { setupSQLServerClient, SQLServerProviderConfigData } from '@memberjunction/sqlserver-dataprovider';
import { ActionEngineServer } from '@memberjunction/actions';
import sql from 'mssql';
import { AICliConfig, LoadAIConfig } from '../config';
import { DiscoverMJConfig, EffectiveProcessId, LoadDynamicPackages, StderrDynamicPackagesLogger } from '@memberjunction/dynamic-packages';
import dotenv from 'dotenv';
import path from 'path';

// Load environment variables from .env file
dotenv.config({ path: path.resolve(process.cwd(), '.env'), quiet: true });

// Import action and agent registrations
import '@memberjunction/core-actions';  // Register core actions
import '@memberjunction/ai-agents';     // Register agent types

// Import LLM providers to register them with ClassFactory
import '@memberjunction/ai-openai';
import '@memberjunction/ai-groq';
import '@memberjunction/ai-anthropic';
import '@memberjunction/ai-mistral';
import '@memberjunction/ai-cerebras';

/** Standard TCP port for Microsoft SQL Server when dbPort is not configured. */
const DEFAULT_SQLSERVER_PORT = 1433;
/** Standard TCP port for PostgreSQL when dbPort is not configured. */
const DEFAULT_POSTGRESQL_PORT = 5432;
/** Upper bound on concurrent pool connections for single-process CLI executions. */
const DEFAULT_POOL_MAX = 10;
/** Minimum warm SQL Server pool connections kept ready for CLI queries. */
const DEFAULT_SQL_POOL_MIN = 2;
/** Minimum warm PostgreSQL pool connections kept ready for CLI queries. */
const DEFAULT_PG_POOL_MIN = 1;
/** Idle connection eviction timeout in milliseconds for CLI database pools. */
const DEFAULT_POOL_IDLE_TIMEOUT_MS = 30_000;
/** Maximum wait in milliseconds for a PostgreSQL connection, matching the PostgreSQL provider's own pool. */
const DEFAULT_PG_CONNECTION_TIMEOUT_MS = 30_000;
/** Metadata refresh interval in milliseconds passed to database provider config. */
const DEFAULT_METADATA_REFRESH_INTERVAL_MS = 180_000;
/** Maximum wait in milliseconds for pool and provider teardown during CLI shutdown. */
const DEFAULT_CLOSE_TIMEOUT_MS = 4_000;
/** Upper bound in seconds for ad-hoc SQL action execution timeouts. */
const MAX_ADHOC_SQL_TIMEOUT_SECONDS = 180;

let isInitialized = false;
let connectionPool: sql.ConnectionPool | null = null;
let pgPool: { end: () => Promise<void> } | null = null;
let cliProvider: IMetadataProvider | null = null;

function resolvePort(port: number | string | undefined, fallback: number): number {
  if (typeof port === 'number' && Number.isFinite(port)) {
    return port;
  }
  if (typeof port === 'string' && port.trim() !== '') {
    const parsed = parseInt(port, 10);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return fallback;
}

function buildMissingCredentialsError(platformLabel: string, config: AICliConfig, requirePassword: boolean): Error {
  const missing = [
    ...(config.dbUsername ? [] : ['dbUsername (env: DB_USERNAME)']),
    ...(requirePassword && !config.dbPassword ? ['dbPassword (env: DB_PASSWORD)'] : []),
  ];
  const requirement = requirePassword
    ? 'Both dbUsername and dbPassword must be set'
    : 'dbUsername must be set';
  return new Error(`❌ Database credentials missing

Problem: Database username${requirePassword ? ' or password' : ''} not configured
Missing: ${missing.join(', ')}
Required: ${requirement}

Next steps:
1. Check your mj.config.cjs file
2. Set dbUsername${requirePassword ? ' and dbPassword' : ''} properties
3. Verify credentials are correct for your ${platformLabel} instance

For security, consider using environment variables:
  dbUsername: process.env.DB_USERNAME
  dbPassword: process.env.DB_PASSWORD`);
}

/** True when the server's TLS certificate is self-signed or signed by a CA that Node does not trust. */
function isUntrustedCertificateError(message: string | undefined): boolean {
  return /self[- ]signed certificate|unable to verify the first certificate|unable to get local issuer certificate/i.test(message ?? '');
}

async function initializeSqlServerProvider(config: AICliConfig, rlsRollout: RLSEnforcementRolloutConfig): Promise<DatabaseProviderBase> {
  if (!config.dbUsername || !config.dbPassword) {
    throw buildMissingCredentialsError('SQL Server', config, true);
  }

  const sqlConfig: sql.config = {
    server: config.dbHost || 'localhost',
    port: resolvePort(config.dbPort, DEFAULT_SQLSERVER_PORT),
    database: config.dbDatabase!,
    user: config.dbUsername,
    password: config.dbPassword,
    options: {
      encrypt: config.dbEncrypt !== false,
      trustServerCertificate: config.dbTrustServerCertificate !== false,
      enableArithAbort: true,
    },
    pool: {
      max: DEFAULT_POOL_MAX,
      min: DEFAULT_SQL_POOL_MIN,
      idleTimeoutMillis: DEFAULT_POOL_IDLE_TIMEOUT_MS,
    },
  };

  connectionPool = new sql.ConnectionPool(sqlConfig);
  await connectionPool.connect();

  const providerConfig = new SQLServerProviderConfigData(
    connectionPool,
    config.coreSchema || '__mj',
    DEFAULT_METADATA_REFRESH_INTERVAL_MS
  );

  providerConfig.RLSEnforcementRolloutConfig = rlsRollout;

  const sqlProvider = await setupSQLServerClient(providerConfig);
  return sqlProvider as unknown as DatabaseProviderBase;
}

async function initializePostgreSQLProvider(config: AICliConfig, rlsRollout: RLSEnforcementRolloutConfig): Promise<DatabaseProviderBase> {
  const pg = (await import('pg')).default;
  const {
    PostgreSQLDataProvider,
    PostgreSQLProviderConfigData,
    MJPostgresTypes,
    BuildPgSslConfig,
    BuildPgPasswordSource,
    ResolvePgAuthMode,
  } = await import('@memberjunction/postgresql-dataprovider');

  const host = config.dbHost || 'localhost';
  const port = resolvePort(config.dbPort, DEFAULT_POSTGRESQL_PORT);
  const coreSchema = config.coreSchema || '__mj';
  const authMode = ResolvePgAuthMode();
  const ssl = BuildPgSslConfig(host);

  if (!config.dbUsername || (authMode === 'password' && !config.dbPassword)) {
    throw buildMissingCredentialsError('PostgreSQL', config, authMode === 'password');
  }

  const passwordSource = BuildPgPasswordSource(authMode, {
    Host: host,
    Port: port,
    User: config.dbUsername,
    Database: config.dbDatabase!,
  }, ssl);

  const pool = new pg.Pool({
    host,
    port,
    user: config.dbUsername,
    password: passwordSource ?? config.dbPassword,
    database: config.dbDatabase!,
    ssl,
    max: DEFAULT_POOL_MAX,
    min: DEFAULT_PG_POOL_MIN,
    idleTimeoutMillis: DEFAULT_POOL_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: DEFAULT_PG_CONNECTION_TIMEOUT_MS,
    types: MJPostgresTypes,
  });
  // Node exits on an unhandled pool 'error' event, which pg emits when the server drops an idle connection.
  pool.on('error', (err) => console.error('[PostgreSQL pool] Idle connection error (connection evicted):', err.message));

  try {
    const testClient = await pool.connect();
    try {
      await testClient.query('SELECT 1');
    } finally {
      testClient.release();
    }
    pgPool = pool;

    const pgConfigData = new PostgreSQLProviderConfigData(
      {
        Host: host,
        Port: port,
        Database: config.dbDatabase!,
        User: config.dbUsername,
        Password: config.dbPassword || '',
        ...(passwordSource ? { PasswordSource: passwordSource } : {}),
        SSL: ssl,
        MaxConnections: DEFAULT_POOL_MAX,
        MinConnections: DEFAULT_PG_POOL_MIN,
      },
      coreSchema,
      DEFAULT_METADATA_REFRESH_INTERVAL_MS
    );
    pgConfigData.RLSEnforcementRolloutConfig = rlsRollout;

    const pgProvider = new PostgreSQLDataProvider();
    const configured = await pgProvider.ConfigWithSharedPool(pgConfigData, pool);
    if (!configured) {
      throw new Error('PostgreSQL provider configuration failed.');
    }

    SetProvider(pgProvider);
    await UserCache.Instance.Refresh(pgProvider);

    const startupMode = ResolveStartupMode({ configValue: config.startup?.mode, defaultMode: 'task' });
    const startupUser = GetServerPrincipal() ?? undefined;
    await StartupManager.Instance.Startup(false, startupUser, pgProvider, { mode: startupMode.mode });

    return pgProvider;
  } catch (error) {
    pgPool = null;
    await pool.end().catch(() => {});
    throw error;
  }
}

/**
 * Initialize this CLI process's MJ data provider (SQL Server or PostgreSQL) and return it.
 *
 * Calling this more than once in a process is idempotent — the cached provider is returned.
 */
export async function InitializeMJProvider(): Promise<IMetadataProvider> {
  if (isInitialized && cliProvider) {
    return cliProvider;
  }

  let platformLabel = 'SQL Server';
  let config: AICliConfig | undefined;
  let isPostgreSQL = false;
  try {
    config = await LoadAIConfig();
    isPostgreSQL = (config.dbPlatform ?? 'sqlserver').toLowerCase() === 'postgresql';
    platformLabel = isPostgreSQL ? 'PostgreSQL' : 'SQL Server';

    // Installed Open App server packages register their entity/action subclasses before the
    // provider exists. Search strategy 'none' matches LoadAIConfig() (cwd only).
    const raw = DiscoverMJConfig(undefined, { searchStrategy: 'none' });
    await LoadDynamicPackages({
      processId: EffectiveProcessId('ai-cli'),
      tier: 'server',
      config: raw.config,
      configFilePath: raw.configFilePath,
      log: StderrDynamicPackagesLogger,
    });

    if (!config.dbDatabase) {
      throw new Error(`❌ Database configuration missing

Problem: Database name not specified in mj.config.cjs
Required: dbDatabase property must be set

Next steps:
1. Check your mj.config.cjs file
2. Ensure dbDatabase is set to your MJ database name
3. Verify other database settings (dbHost, dbUsername, dbPassword)

Example configuration:
  dbDatabase: 'MemberJunction_Dev'`);
    }

    const rlsRollout = ResolveRLSEnforcementRolloutConfig(raw.config);
    const dbProvider = isPostgreSQL
      ? await initializePostgreSQLProvider(config, rlsRollout)
      : await initializeSqlServerProvider(config, rlsRollout);

    cliProvider = dbProvider as unknown as IMetadataProvider;

    const actionEngine = ActionEngineServer.Instance;
    actionEngine.SetAdhocSQLAuthorizer({
      Authorize: (sqlText, provider, contextUser) => {
        try {
          const protectedBaseTables = ClientClauseScreen.ProtectedBaseTablesOf(provider);
          const rendered = RenderPipeline.Run(sqlText, {
            Platform: provider.PlatformKey,
            ContextUser: contextUser,
            RequireReadStatement: true,
            ProtectedBaseTables: protectedBaseTables,
            Entities: provider.Entities,
          });
          const dialect = ClientClauseScreen.DialectFor(provider);
          ClientClauseScreen.AssertFullStatementUsesReadableEntityViews(
            rendered.Trace.AfterTemplates,
            provider.Entities,
            dialect,
            contextUser,
            'ad-hoc SQL',
            protectedBaseTables
          );
          return null;
        } catch (err: unknown) {
          return err instanceof Error ? err.message : String(err);
        }
      },
      ClampTimeoutSeconds: (requestedSeconds?: number) => {
        if (requestedSeconds == null || !Number.isFinite(requestedSeconds) || requestedSeconds <= 0) {
          return MAX_ADHOC_SQL_TIMEOUT_SECONDS;
        }
        return Math.min(Math.floor(requestedSeconds), MAX_ADHOC_SQL_TIMEOUT_SECONDS);
      },
    });
    actionEngine.SetReadOnlyProviderFactory(async () => dbProvider);

    isInitialized = true;
    return cliProvider;
  } catch (error: unknown) {
    const errObj = (error && typeof error === 'object' ? error : {}) as {
      message?: string;
      code?: string;
      address?: string;
      port?: number;
      userName?: string;
    };
    if (errObj.message?.startsWith('❌')) {
      throw error;
    } else if (!isPostgreSQL && config?.dbTrustServerCertificate === false && isUntrustedCertificateError(errObj.message)) {
      throw new Error(`❌ Database server certificate is not trusted

Problem: ${errObj.message}
Likely cause: The server uses a self-signed certificate, and certificate checks are on

Next steps:
1. For a local or development server, set DB_TRUST_SERVER_CERTIFICATE=1 in your .env (or dbTrustServerCertificate: true in mj.config.cjs)
2. For any other server, install a certificate signed by a trusted CA`);
    } else if (errObj.code === 'ECONNREFUSED') {
      // Node's combined IPv4/IPv6 error for a host such as localhost has no address or port of its own.
      const host = errObj.address ?? config?.dbHost ?? 'localhost';
      const port = errObj.port ?? resolvePort(config?.dbPort, isPostgreSQL ? DEFAULT_POSTGRESQL_PORT : DEFAULT_SQLSERVER_PORT);
      throw new Error(`❌ Failed to connect to database server

Problem: Connection refused to ${host}:${port}
Likely cause: Database server not running or incorrect host/port

Next steps:
1. Verify ${platformLabel} is running on the specified host/port
2. Check firewall settings allow connections
3. Test connection: telnet ${host} ${port}
4. Verify host and port in mj.config.cjs`);
    } else if (errObj.code === 'ELOGIN' || errObj.code === '28P01') {
      throw new Error(`❌ Database authentication failed

Problem: Invalid username or password
User: ${errObj.userName ?? '(configured user)'}

Next steps:
1. Verify username and password in mj.config.cjs or .env
2. Check user has permission to access the database
3. Ensure ${platformLabel} authentication is enabled`);
    } else {
      throw new Error(`❌ Failed to initialize MJ data provider

Problem: ${errObj.message || 'Unknown error'}
Context: Setting up ${platformLabel} connection and MJ infrastructure

Next steps:
1. Check your mj.config.cjs database settings
2. Verify ${platformLabel} is accessible
3. Ensure MJ core packages are built: npm run build

For debugging, run with --verbose flag for detailed error information.`);
    }
  }
}

/** @deprecated Use {@link InitializeMJProvider}. */
export async function initializeMJProvider(): Promise<IMetadataProvider> {
  return InitializeMJProvider();
}

export function GetConnectionPool(): sql.ConnectionPool {
  if (!connectionPool) {
    throw new Error(`❌ MJ Provider not initialized

Problem: Database connection not established
Likely cause: initializeMJProvider() was not called

This is an internal error. Please report this issue.`);
  }
  return connectionPool;
}

/** @deprecated Use {@link GetConnectionPool}. */
export function getConnectionPool(): sql.ConnectionPool {
  return GetConnectionPool();
}

/**
 * Returns the bound provider for this CLI process, or null if `InitializeMJProvider()`
 * hasn't been called yet.
 */
export function GetMJProvider(): IMetadataProvider | null {
  return cliProvider;
}

/** @deprecated Use {@link GetMJProvider}. */
export function getMJProvider(): IMetadataProvider | null {
  return GetMJProvider();
}

async function closeWithTimeout(fn: () => Promise<void>): Promise<void> {
  await Promise.race([
    fn(),
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, DEFAULT_CLOSE_TIMEOUT_MS);
      timer.unref();
    }),
  ]).catch(() => {
    /* best-effort shutdown */
  });
}

export async function CloseMJProvider(): Promise<void> {
  const provider = cliProvider as (IMetadataProvider & { Dispose?: () => Promise<void> }) | null;
  cliProvider = null;

  if (provider && typeof provider.Dispose === 'function') {
    await closeWithTimeout(() => provider.Dispose!());
  }
  if (connectionPool) {
    const poolToClose = connectionPool;
    connectionPool = null;
    await closeWithTimeout(() => poolToClose.close());
  }
  if (pgPool) {
    const poolToEnd = pgPool;
    pgPool = null;
    await closeWithTimeout(() => poolToEnd.end());
  }
  isInitialized = false;
}

/** @deprecated Use {@link CloseMJProvider}. */
export async function closeMJProvider(): Promise<void> {
  return CloseMJProvider();
}

/**
 * Flushes `process.stdout` before an explicit `process.exit()` so buffered output
 * exceeding pipe buffer capacity (e.g., >64-128 KB over non-TTY pipes) is never truncated.
 */
export async function FlushStdout(): Promise<void> {
  if (process.stdout.destroyed || !process.stdout.writable) {
    return;
  }
  if (process.stdout.writableNeedDrain || !process.stdout.write('')) {
    await new Promise<void>((resolve) => {
      const done = (): void => {
        process.stdout.off('drain', done);
        process.stdout.off('error', done);
        process.stdout.off('close', done);
        resolve();
      };
      process.stdout.once('drain', done);
      process.stdout.once('error', done);
      process.stdout.once('close', done);
    });
  }
}
