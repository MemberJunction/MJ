import { SetProvider, IMetadataProvider } from '@memberjunction/core';
import { ClientClauseScreen, RenderPipeline } from '@memberjunction/generic-database-provider';
import { setupSQLServerClient, SQLServerProviderConfigData } from '@memberjunction/sqlserver-dataprovider';
import { ActionEngineServer } from '@memberjunction/actions';
import sql from 'mssql';
import { LoadAIConfig } from '../config';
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

let isInitialized = false;
let connectionPool: sql.ConnectionPool | null = null;
let cliProvider: IMetadataProvider | null = null;

/**
 * Initialize this CLI process's MJ data provider and return it.
 *
 * The returned provider is also registered as the process-global default by
 * `setupSQLServerClient`, which is the established CLI/server bootstrap pattern in MJ
 * (see `MJServer/src/index.ts`, `CodeGenLib`, etc.). Callers that want to thread the
 * provider explicitly through their own code can capture the return value here rather
 * than reaching for `Metadata.Provider` later.
 *
 * Calling this more than once in a process is idempotent — the cached provider is returned.
 */
export async function InitializeMJProvider(): Promise<IMetadataProvider> {
  if (isInitialized && cliProvider) {
    return cliProvider;
  }

  try {
    const config = await LoadAIConfig();

    // Installed Open App server packages register their entity/action subclasses here, before the
    // provider exists. When this CLI runs inside `mj`, the prerun hook has already loaded them and
    // published its process id (`cli:ai:…`), which EffectiveProcessId adopts so the same scoping
    // and policy apply here; packages already loaded are returned from cache, their startup export
    // not re-run. Search strategy 'none' matches loadAIConfig() above (cwd only), so the packages
    // come from the same mj.config.cjs the database settings did.
    const raw = DiscoverMJConfig(undefined, { searchStrategy: 'none' });
    // Stderr logger: this CLI's stdout is a JSON envelope under --format=json / --output=json,
    // and the loader's default console logger would print its progress lines ahead of it.
    await LoadDynamicPackages({
      processId: EffectiveProcessId('ai-cli'),
      tier: 'server',
      config: raw.config,
      configFilePath: raw.configFilePath,
      log: StderrDynamicPackagesLogger,
    });
    
    // Validate required configuration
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

    if (!config.dbUsername || !config.dbPassword) {
      throw new Error(`❌ Database credentials missing

Problem: Database username or password not configured
Required: Both dbUsername and dbPassword must be set

Next steps:
1. Check your mj.config.cjs file
2. Set dbUsername and dbPassword properties
3. Verify credentials are correct for your SQL Server

For security, consider using environment variables:
  dbUsername: process.env.DB_USERNAME
  dbPassword: process.env.DB_PASSWORD`);
    }
    
    // Create SQL Server connection
    const sqlConfig: sql.config = {
      server: config.dbHost || 'localhost',
      port: config.dbPort ? (typeof config.dbPort === 'string' ? parseInt(config.dbPort) : config.dbPort) : 1433,
      database: config.dbDatabase!,
      user: config.dbUsername!,
      password: config.dbPassword!,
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
      config.coreSchema || '__mj',
      180000
    );

    // setupSQLServerClient creates the SQLServerDataProvider and registers it as the
    // global default — the established CLI bootstrap pattern. Capture the same instance
    // here so callers receive it directly without reading Metadata.Provider later.
    const sqlProvider = await setupSQLServerClient(providerConfig);
    cliProvider = sqlProvider as unknown as IMetadataProvider;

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
        const maxSeconds = 180;
        if (requestedSeconds == null || !Number.isFinite(requestedSeconds) || requestedSeconds <= 0) {
          return maxSeconds;
        }
        return Math.min(Math.floor(requestedSeconds), maxSeconds);
      },
    });
    actionEngine.SetReadOnlyProviderFactory(async () => sqlProvider);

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
      // Already formatted error, re-throw as is
      throw error;
    } else if (errObj.code === 'ECONNREFUSED') {
      throw new Error(`❌ Failed to connect to database server

Problem: Connection refused to ${errObj.address}:${errObj.port}
Likely cause: Database server not running or incorrect host/port

Next steps:
1. Verify SQL Server is running on the specified host/port
2. Check firewall settings allow connections
3. Test connection: telnet ${errObj.address} ${errObj.port}
4. Verify host and port in mj.config.cjs`);
    } else if (errObj.code === 'ELOGIN') {
      throw new Error(`❌ Database authentication failed

Problem: Invalid username or password
User: ${errObj.userName}

Next steps:
1. Verify username and password in mj.config.cjs
2. Check user has permission to access the database
3. Ensure SQL Server authentication is enabled
4. Test credentials with SQL Server Management Studio`);
    } else {
      throw new Error(`❌ Failed to initialize MJ data provider

Problem: ${errObj.message || 'Unknown error'}
Context: Setting up SQL Server connection and MJ infrastructure

Next steps:
1. Check your mj.config.cjs database settings
2. Verify SQL Server is accessible
3. Ensure MJ core packages are built: npm run build

For debugging, run with --verbose flag for detailed error information.`);
    }
  }
  // Unreachable — every branch above either returned or threw — but keeps TypeScript happy.
  throw new Error('initializeMJProvider: unreachable');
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
 * Returns the bound provider for this CLI process, or null if `initializeMJProvider()`
 * hasn't been called yet. Prefer calling `initializeMJProvider()` and capturing its
 * return value instead of relying on this getter — that keeps callers explicit about
 * provider ownership.
 */
export function GetMJProvider(): IMetadataProvider | null {
  return cliProvider;
}

/** @deprecated Use {@link GetMJProvider}. */
export function getMJProvider(): IMetadataProvider | null {
  return GetMJProvider();
}

export async function CloseMJProvider(): Promise<void> {
  cliProvider = null;
  if (connectionPool) {
    await connectionPool.close();
    connectionPool = null;
    isInitialized = false;
  }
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