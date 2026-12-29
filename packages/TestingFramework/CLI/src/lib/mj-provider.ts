import { SetProvider, Metadata, StartupManager, UserInfo, type IMetadataProvider, type RLSEnforcementRolloutConfig } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { setupSQLServerClient, SQLServerProviderConfigData } from '@memberjunction/sqlserver-dataprovider';
// `UserCache` moved to generic-database-provider upstream (dialect-neutral Refresh); the rest of
// this line is this branch's PG-parity work, which the merged body below still uses.
import { UserCache, resolveDbPlatformFromEnv, GetServerPrincipal } from '@memberjunction/generic-database-provider';
import sql from 'mssql';
import dotenv from 'dotenv';
import path from 'path';
import { LoadMJConfig, type MJConfig } from '../utils/config-loader';
import { DiscoverMJConfig, EffectiveProcessId, LoadDynamicPackages, StderrDynamicPackagesLogger } from '@memberjunction/dynamic-packages';
import { LoadMJComputerUse } from '@memberjunction/computer-use-engine';
import { LoadTestRequestTimeout } from '@memberjunction/testing-integration/registry';

// Load environment variables from .env file.
// `override` is deliberately FALSE so an explicitly-set variable wins over `.env`
// — see the note in config-loader.ts, which is where that decision is explained.
//
// This call is effectively a no-op: config-loader is imported statically above, so
// its own dotenv.config() has already run by the time this line executes, and with
// override:false a second pass cannot change anything it already set. It is kept
// only so the module states its own requirement rather than inheriting one
// silently. (It is NOT a standalone-use safety net, as this comment used to
// claim — a static import makes standalone use impossible to reach.)
dotenv.config({ path: path.resolve(process.cwd(), '.env'), quiet: true });

let isInitialized = false;
let connectionPool: sql.ConnectionPool | null = null;
let activeProvider: IMetadataProvider | null = null;
/** Set only on the PostgreSQL path; there is no mssql pool to close in that case. */
let pgProvider: { Close?: () => Promise<void> } | null = null;

export async function InitializeMJProvider(): Promise<void> {
  // Ensure built-in ComputerUseTestDriver is registered with ClassFactory before any
  // `mj test run` / `mj test suite` / `mj test scripts` execution (no NODE_OPTIONS needed).
  LoadMJComputerUse();

  if (isInitialized) {
    return;
  }

  // Check if MJ provider is already initialized
  if (Metadata.Provider) { // global-provider-ok: CLI tool, single-provider context
    console.log('MJ Provider already initialized');
    activeProvider = Metadata.Provider; // global-provider-ok: CLI tool, single-provider context
    isInitialized = true;
    return;
  }

  try {
    const config = await LoadMJConfig();

    // Installed Open App server packages register their entity/action subclasses here, before the
    // provider exists. When this CLI runs inside `mj`, the prerun hook has already loaded them and
    // published its process id (`cli:test:…`), which EffectiveProcessId adopts so the same scoping
    // and policy apply here; packages already loaded are returned from cache, their startup export
    // not re-run. Search strategy 'none' matches loadMJConfig() above (cwd only).
    const raw = DiscoverMJConfig(undefined, { searchStrategy: 'none' });
    // Stderr logger: this CLI's stdout is a JSON envelope under --format=json / --output=json,
    // and the loader's default console logger would print its progress lines ahead of it.
    await LoadDynamicPackages({
      processId: EffectiveProcessId('testing-cli'),
      tier: 'server',
      config: raw.config,
      configFilePath: raw.configFilePath,
      log: StderrDynamicPackagesLogger,
    });

    // Debug: Check what's in process.env and config
    console.log(`process.env.DB_DATABASE: ${process.env.DB_DATABASE}`);
    console.log(`config.dbDatabase: ${config.dbDatabase}`);

    // Get database config from either legacy or new format
    const dbName = config.database?.name || config.dbDatabase;
    const dbHost = config.database?.host || config.dbHost;
    const dbPort = config.database?.port || config.dbPort;
    const dbUsername = config.database?.username || config.dbUsername;
    const dbPassword = config.database?.password || config.dbPassword;
    const dbSchema = config.database?.schema || config.coreSchema;

    // Validate required configuration
    if (!dbName) {
      throw new Error(`❌ Database configuration missing

Problem: Database name not specified in configuration
Required: Database name must be set in mj.config.cjs

Next steps:
1. Check your mj.config.cjs file
2. Set dbDatabase property to your MJ database name
3. Verify other database settings (dbHost, dbUsername, dbPassword)

Example configuration:
  module.exports = {
    dbDatabase: 'MemberJunction_Dev',
    dbHost: 'localhost',
    dbUsername: process.env.DB_USERNAME,
    dbPassword: process.env.DB_PASSWORD
  }`);
    }

    if (!dbUsername || !dbPassword) {
      throw new Error(`❌ Database credentials missing

Problem: Database username or password not configured
Required: Both dbUsername and dbPassword must be set

Next steps:
1. Check your mj.config.cjs file
2. Set dbUsername and dbPassword properties
3. Verify credentials are correct for your SQL Server

For security, use environment variables:
  module.exports = {
    dbUsername: process.env.DB_USERNAME,
    dbPassword: process.env.DB_PASSWORD
  }`);
    }

    const rlsEnforcementRolloutConfig = resolveRLSEnforcementRolloutConfig(raw.config);

    // Which backend? mj.config.cjs wins; DB_PLATFORM is the fallback for configs predating the
    // key. Every other MJ entry point (MJCLI, MetadataSync, MJServer, CodeGenLib) resolves the
    // platform this way — until now the testing CLI was the one that did not, which is why
    // `mj test` could never run against PostgreSQL (issue #3257).
    const platform = config.dbPlatform ?? resolveDbPlatformFromEnv() ?? 'sqlserver';

    if (platform === 'postgresql') {
      await initializePostgresProvider({ dbName, dbHost, dbPort, dbUsername, dbPassword, dbSchema, rlsEnforcementRolloutConfig });
    } else {
      // Create SQL Server connection
      console.log(`Connecting to database: ${dbName} on ${dbHost || 'localhost'}`);
      const sqlConfig: sql.config = {
        server: dbHost || 'localhost',
        port: typeof dbPort === 'string' ? parseInt(dbPort) : (dbPort || 1433),
        database: dbName,
        user: dbUsername,
        password: dbPassword,
        requestTimeout: LoadTestRequestTimeout(),
        options: {
          encrypt: true,
          trustServerCertificate: true,
          enableArithAbort: true,
        },
        pool: {
          max: 10,
          min: 2,
          idleTimeoutMillis: 30000,
        },
      };

      connectionPool = new sql.ConnectionPool(sqlConfig);
      await connectionPool.connect();

      const providerConfig = new SQLServerProviderConfigData(
        connectionPool,
        dbSchema || '__mj',
        180000
      );
      providerConfig.RLSEnforcementRolloutConfig = rlsEnforcementRolloutConfig;

      const startupOptions = process.env.MJ_INTEGRATION_TEST === '1' ? { awaitDeferred: true } : undefined;
      await setupSQLServerClient(providerConfig, startupOptions);
      activeProvider = Metadata.Provider; // global-provider-ok: CLI just installed this single provider
    }

    // Debug: Log entity counts
    const md = new Metadata(); // global-provider-ok: CLI tool, single-provider context
    console.log(`Total entities loaded: ${md.Entities.length}`);
    const testEntities = md.Entities.filter(e => e.Name.toLowerCase().includes('test'));
    console.log(`Test-related entities found: ${testEntities.length}`);
    testEntities.forEach(e => console.log(`  - ${e.Name}`));

    // Show first 10 entities as sample
    console.log(`First 10 entities loaded:`);
    md.Entities.slice(0, 10).forEach(e => console.log(`  - ${e.Name}`));

    isInitialized = true;

  } catch (error: any) {
    if (error?.message?.startsWith('❌')) {
      // Already formatted error, re-throw as is
      throw error;
    } else if (error?.code === 'ECONNREFUSED') {
      throw new Error(`❌ Failed to connect to database server

Problem: Connection refused to ${error.address}:${error.port}
Likely cause: Database server not running or incorrect host/port

Next steps:
1. Verify SQL Server is running on the specified host/port
2. Check firewall settings allow connections
3. Verify host and port in mj.config.cjs`);
    } else if (error?.code === 'ELOGIN') {
      throw new Error(`❌ Database authentication failed

Problem: Invalid username or password
User: ${error.userName}

Next steps:
1. Verify username and password in mj.config.cjs
2. Check user has permission to access the database
3. Ensure SQL Server authentication is enabled`);
    } else {
      throw new Error(`❌ Failed to initialize MJ data provider

Problem: ${error?.message || 'Unknown error'}
Context: Setting up SQL Server connection and MJ infrastructure

Next steps:
1. Check your mj.config.cjs database settings
2. Verify SQL Server is accessible
3. Ensure MJ core packages are built: npm run build

For debugging, run with --verbose flag for detailed error information.`);
    }
  }
}

/** @deprecated Use {@link InitializeMJProvider}. */
export async function initializeMJProvider(): Promise<void> {
  return InitializeMJProvider();
}

/** Connection details shared by both platform initializers. */
type ResolvedDbConfig = {
  dbName: string;
  dbHost?: string;
  dbPort?: number | string;
  dbUsername?: string;
  dbPassword?: string;
  dbSchema?: string;
  rlsEnforcementRolloutConfig: RLSEnforcementRolloutConfig;
};

interface RawRLSEnforcementSection {
  mode?: RLSEnforcementRolloutConfig['Mode'];
  entityOverrides?: Record<string, 'on' | 'off'>;
  allowBootstrapEntities?: boolean;
}

/**
 * Resolves the native RLS rollout config for the testing CLI from `mj.config.cjs`'s
 * `rlsEnforcement` block, defaulting to `Mode: 'sensitive'` so CLI test runs stamp
 * `SESSION_CONTEXT` / `set_config` on non-exempt logins just like MJServer.
 */
function resolveRLSEnforcementRolloutConfig(rawConfig: Record<string, unknown> | undefined): RLSEnforcementRolloutConfig {
  const section = rawConfig?.rlsEnforcement as RawRLSEnforcementSection | undefined;
  return {
    Mode: section?.mode ?? 'sensitive',
    EntityOverrides: section?.entityOverrides,
    AllowBootstrapEntities: section?.allowBootstrapEntities ?? false,
  };
}

/**
 * PostgreSQL provider setup for the testing CLI.
 *
 * The provider is imported dynamically and declared in optionalDependencies so SQL-Server-only
 * consumers of this published package never have to resolve `pg` — the same category-2 exception
 * `@memberjunction/testing-integration` already takes for its own PG bootstrap.
 */
async function initializePostgresProvider(cfg: ResolvedDbConfig): Promise<void> {
  const { PostgreSQLDataProvider, PostgreSQLProviderConfigData } = await import('@memberjunction/postgresql-dataprovider');

  const coreSchema = cfg.dbSchema || '__mj';
  console.log(`Connecting to PostgreSQL database: ${cfg.dbName} on ${cfg.dbHost || 'localhost'}`);

  const provider = new PostgreSQLDataProvider();
  const pgConfigData = new PostgreSQLProviderConfigData(
    {
      Host: cfg.dbHost || 'localhost',
      Port: typeof cfg.dbPort === 'string' ? parseInt(cfg.dbPort) : (cfg.dbPort || 5432),
      Database: cfg.dbName,
      User: cfg.dbUsername ?? '',
      Password: cfg.dbPassword ?? '',
      MaxConnections: 10,
      MinConnections: 2,
    },
    coreSchema,
    1, // must be > 0 or PostgreSQLDataProvider skips the initial metadata load
  );
  pgConfigData.RLSEnforcementRolloutConfig = cfg.rlsEnforcementRolloutConfig;
  await provider.Config(pgConfigData);
  activeProvider = provider as unknown as IMetadataProvider;
  SetProvider(activeProvider);
  pgProvider = provider as unknown as { Close?: () => Promise<void> };

  await refreshUserCacheFromPG(provider, coreSchema);
  await runStartupEngines(provider);
}

/**
 * Runs the registered startup engines against the PostgreSQL provider, as `setupSQLServerClient`
 * does on SQL Server. Engines load once and stay bound to the provider they first load on, so
 * without this they would first load later, on whatever provider is installed by then (in a
 * client-transport run, the GraphQL provider), and every engine reload would go through MJAPI
 * on PostgreSQL while it stays in this process on SQL Server.
 */
async function runStartupEngines(provider: IMetadataProvider): Promise<void> {
  const systemUser = GetServerPrincipal() ?? undefined;
  const startupOptions = process.env.MJ_INTEGRATION_TEST === '1' ? { awaitDeferred: true } : undefined;
  await StartupManager.Instance.Startup(false, systemUser, provider, startupOptions);
}

/**
 * Populate UserCache from PG `vwUsers`/`vwUserRoles`.
 *
 * This path exists because the rows have to be stitched here: the `UserInfo[]` is built before
 * there is a `DatabaseProviderBase` to hand `UserCache.Refresh`, and it also swallows its own
 * errors, which is why an unpopulated cache presents as "no users" rather than as a failure.
 * MJServer and MetadataSync each carry a private copy of this for the same reason; consolidating
 * the three belongs in the package that owns the cache and is filed separately.
 *
 * The HAND-OFF, though, now goes through `UserCache.SetUsers` rather than assigning the private
 * `_users` field by string index. That cast type-checked forever and failed silently — rename the
 * field and the cache is never populated, with no compile error and the symptom surfacing
 * arbitrarily far away. The public seam makes the rename a build error.
 */
async function refreshUserCacheFromPG(provider: { ExecuteSQL: <T>(sql: string) => Promise<T[]> }, coreSchema: string): Promise<void> {
  const users = await provider.ExecuteSQL<Record<string, unknown>>(`SELECT * FROM "${coreSchema}"."vwUsers"`);
  const roles = await provider.ExecuteSQL<Record<string, unknown>>(`SELECT * FROM "${coreSchema}"."vwUserRoles"`);

  const userInfos = (users ?? []).map(u => new UserInfo(
    Metadata.Provider, // global-provider-ok: dedicated single-provider CLI process, just installed above
    { ...u, UserRoles: (roles ?? []).filter(r => UUIDsEqual(r.UserID as string, u.ID as string)) }
  ));
  UserCache.Instance.SetUsers(userInfos);
}

/** The provider InitializeMJProvider just installed. CLI commands use this instead of the global. */
export function GetMJProvider(): IMetadataProvider {
  if (!activeProvider) throw new Error('MJ Provider not initialized. Call InitializeMJProvider() first.');
  return activeProvider;
}

export function GetConnectionPool(): sql.ConnectionPool {
  if (!connectionPool) {
    throw new Error(`❌ MJ Provider not initialized

Problem: Database connection not established
Likely cause: initializeMJProvider() was not called, or this run is on PostgreSQL
              (there is no mssql pool on that platform)

This is an internal error. Please report this issue.`);
  }
  return connectionPool;
}

/** @deprecated Use {@link GetConnectionPool}. */
export function getConnectionPool(): sql.ConnectionPool {
  return GetConnectionPool();
}

export async function CloseMJProvider(): Promise<void> {
  if (connectionPool) {
    await connectionPool.close();
    connectionPool = null;
    isInitialized = false;
  }
  if (pgProvider) {
    await pgProvider.Close?.();
    pgProvider = null;
    isInitialized = false;
  }
}

/** @deprecated Use {@link CloseMJProvider}. */
export async function closeMJProvider(): Promise<void> {
  return CloseMJProvider();
}

/**
 * Get a context user for CLI operations
 * Tries the user named "System" first, then the active system user, then the lowest-ID active Owner
 */
export async function GetContextUser(): Promise<import('@memberjunction/core').UserInfo> {
  // Try to get the System user like other CLIs do
  let user = UserCache.Instance.UserByName("System", false);

  // Then the active system user, else the lowest-ID active Owner (`Type` is space-padded in both
  // ledgers; the shared ladder trims it). Never an arbitrary cached user.
  if (!user) {
    user = GetServerPrincipal() ?? undefined;
  }

  if (!user) {
    throw new Error('No active system user or Owner found for the execution context');
  }

  return user;
}

/** @deprecated Use {@link GetContextUser}. */
export async function getContextUser(): Promise<import('@memberjunction/core').UserInfo> {
  return GetContextUser();
}
