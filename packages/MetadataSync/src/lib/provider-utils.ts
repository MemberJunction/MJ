/**
 * @fileoverview Database provider utilities for MetadataSync
 * @module provider-utils
 * 
 * This module provides utilities for initializing and managing the database
 * connection, accessing system users, and finding entity directories. It handles
 * the mssql ConnectionPool lifecycle and MemberJunction provider initialization.
 */

import sql from 'mssql';
import { SQLServerProviderConfigData, setupSQLServerClient } from '@memberjunction/sqlserver-dataprovider';
import { UserCache, GetServerPrincipal } from '@memberjunction/generic-database-provider';
import type { MJConfig } from '../config';
import * as fs from 'fs';
import * as path from 'path';
import { DatabaseProviderBase, Metadata, ResolveStartupMode, SetProvider, StartupManager, UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { minimatch } from 'minimatch';
import { IsIgnoredDirectoryName } from './ignore-directories';

/** Global mssql ConnectionPool (SQL Server path only) */
let globalPool: sql.ConnectionPool | null = null;

/** Global pg.Pool (PostgreSQL path only) — typed loosely to avoid a hard pg dep at import time */
let globalPgPool: { end: () => Promise<void> } | null = null;

/** Global provider instance to ensure single initialization */
let globalProvider: DatabaseProviderBase | null = null;

/** Promise to track ongoing initialization */
let initializationPromise: Promise<DatabaseProviderBase> | null = null;

/**
 * Initialize a SQLServerDataProvider with the given configuration
 * 
 * Creates and initializes a mssql ConnectionPool for SQL Server, then sets up
 * the MemberJunction SQLServerDataProvider. The connection is stored globally
 * for proper cleanup. Auto-detects Azure SQL databases for encryption settings.
 * 
 * @param config - MemberJunction configuration with database connection details
 * @returns Promise resolving to initialized SQLServerDataProvider instance
 * @throws Error if database connection fails
 * 
 * @example
 * ```typescript
 * const config = loadMJConfig();
 * const provider = await initializeProvider(config);
 * // Provider is ready for use
 * ```
 */
export async function InitializeProvider(config: MJConfig): Promise<DatabaseProviderBase> {
  // Return existing provider if already initialized
  if (globalProvider) {
    return globalProvider;
  }

  // Return ongoing initialization if in progress
  if (initializationPromise) {
    return initializationPromise;
  }

  const platform = (config.dbPlatform ?? 'sqlserver').toLowerCase();

  initializationPromise = platform === 'postgresql'
    ? initializePostgresProvider(config)
    : initializeSqlServerProvider(config);

  return initializationPromise;
}

/** @deprecated Use {@link InitializeProvider}. */
export async function initializeProvider(config: MJConfig): Promise<DatabaseProviderBase> {
  return InitializeProvider(config);
}

/**
 * Returns true when a database hostname targets Azure SQL (`database.windows.net` or a subdomain),
 * rejecting untrusted substring matches like `evil.database.windows.net.attacker.com`.
 */
export function IsAzureSqlHostName(host: string | undefined): boolean {
  if (!host) {
    return false;
  }
  const trimmed = host.trim().toLowerCase().replace(/^\[/, '');
  const withoutPort = trimmed.replace(/\]?(?::\d+)?$/, '').replace(/\.$/, '');
  return withoutPort === 'database.windows.net' || withoutPort.endsWith('.database.windows.net');
}

/**
 * Builds the `mssql.config` connection configuration used by MetadataSync (`InitializeProvider`).
 * Shared with preflight security guards so TLS (`encrypt`, `trustServerCertificate`) and
 * named-instance (`instanceName`) defaults match MetadataSync identically.
 */
export function BuildMetadataSyncSqlServerPoolConfig(
  config: Pick<
    MJConfig,
    'dbHost' | 'dbPort' | 'dbDatabase' | 'dbUsername' | 'dbPassword' | 'dbRequestTimeout' | 'dbEncrypt' | 'dbTrustServerCertificate' | 'dbInstanceName'
  >
): sql.config {
  return {
    server: config.dbHost,
    port: config.dbPort ? Number(config.dbPort) : 1433,
    database: config.dbDatabase,
    user: config.dbUsername,
    password: config.dbPassword,
    // Honor the configured per-request timeout; without it mssql falls back to its
    // 15s default, which prematurely aborts long-running operations such as
    // `mj app remove` dropping a large schema.
    ...(config.dbRequestTimeout ? { requestTimeout: Number(config.dbRequestTimeout) } : {}),
    options: {
      encrypt:
        config.dbEncrypt === 'Y' ||
        config.dbEncrypt === 'true' ||
        IsAzureSqlHostName(config.dbHost),
      trustServerCertificate: config.dbTrustServerCertificate === 'Y' || config.dbTrustServerCertificate === 'true',
      instanceName: config.dbInstanceName,
      enableArithAbort: true,
    },
  };
}

async function initializeSqlServerProvider(config: MJConfig): Promise<DatabaseProviderBase> {
  const poolConfig = BuildMetadataSyncSqlServerPoolConfig(config);

  const pool = new sql.ConnectionPool(poolConfig);
  await pool.connect();
  globalPool = pool;

  const providerConfig = new SQLServerProviderConfigData(
    pool,
    config.mjCoreSchema || '__mj'
  );
  providerConfig.RLSEnforcementRolloutConfig = config.RLSEnforcementRolloutConfig;

  // CLI-style process ⇒ 'task' entry-point default: no engine pre-warm, engines lazy-load
  // on first touch. MJ_STARTUP_MODE or mj.config.cjs startup.mode can override.
  const startupMode = ResolveStartupMode({ configValue: config.startup?.mode, defaultMode: 'task' });
  const sqlProvider = await setupSQLServerClient(providerConfig, { mode: startupMode.mode });
  globalProvider = sqlProvider as unknown as DatabaseProviderBase;
  return globalProvider;
}

async function initializePostgresProvider(config: MJConfig): Promise<DatabaseProviderBase> {
  // Dynamic imports so SQL-Server-only environments never resolve pg/PG provider
  const pg = (await import('pg')).default;
  const { PostgreSQLDataProvider, PostgreSQLProviderConfigData, MJPostgresTypes, BuildPgSslConfig, BuildPgPasswordSource, ResolvePgAuthMode } =
    await import('@memberjunction/postgresql-dataprovider');

  const coreSchema = config.mjCoreSchema || '__mj';
  const port = config.dbPort ? Number(config.dbPort) : 5432;
  // The shared PG_SSL_* / PG_AUTH_MODE rules every MJ PostgreSQL client follows.
  const ssl = BuildPgSslConfig(config.dbHost);
  const passwordSource = BuildPgPasswordSource(ResolvePgAuthMode(), {
    Host: config.dbHost,
    Port: port,
    User: config.dbUsername,
    Database: config.dbDatabase,
  }, ssl);
  const pgPool = new pg.Pool({
    host: config.dbHost,
    port,
    user: config.dbUsername,
    password: passwordSource ?? config.dbPassword,
    database: config.dbDatabase,
    ssl,
    max: 10,
    min: 1,
    // NUMERIC/BIGINT → JS numbers, same parsers the provider's own pool uses
    types: MJPostgresTypes,
    // Mirror the SQL Server path: honor the configured per-request timeout as the
    // PG per-statement timeout when set (pg defaults to no statement timeout).
    ...(config.dbRequestTimeout ? { statement_timeout: Number(config.dbRequestTimeout) } : {}),
  });
  // Node exits on an unhandled pool 'error' event, which pg emits when the server drops an idle connection.
  pgPool.on('error', (err) => console.error('[PostgreSQL pool] Idle connection error (connection evicted):', err.message));

  const testClient = await pgPool.connect();
  await testClient.query('SELECT 1');
  testClient.release();
  globalPgPool = pgPool;

  const pgConfigData = new PostgreSQLProviderConfigData(
    {
      Host: config.dbHost,
      Port: config.dbPort ? Number(config.dbPort) : 5432,
      Database: config.dbDatabase,
      User: config.dbUsername,
      Password: config.dbPassword,
      ...(passwordSource ? { PasswordSource: passwordSource } : {}),
      SSL: ssl,
      MaxConnections: 10,
      MinConnections: 1,
    },
    coreSchema,
    1, // must be > 0 to trigger initial metadata load (AllowRefresh gate in PostgreSQLDataProvider)
  );
  pgConfigData.RLSEnforcementRolloutConfig = config.RLSEnforcementRolloutConfig;

  // The provider runs on the pool above (which already carries the statement timeout), rather than
  // opening a second pool of its own.
  const provider = new PostgreSQLDataProvider();
  if (!(await provider.ConfigWithSharedPool(pgConfigData, pgPool))) {
    throw new Error('PostgreSQL provider configuration failed; see the error logged above.');
  }
  SetProvider(provider);
  globalProvider = provider;

  await UserCache.Instance.Refresh(provider);

  // Run MJ startup with the same 'task' entry-point default as the SQL Server path
  // (where setupSQLServerClient runs this internally). Previously the PG path skipped
  // Startup() entirely — adding it initializes LocalCacheManager and makes an
  // MJ_STARTUP_MODE=full opt-up actually pre-warm engines on PG too.
  const startupMode = ResolveStartupMode({ configValue: config.startup?.mode, defaultMode: 'task' });
  const startupUser = GetServerPrincipal() ?? undefined;
  await StartupManager.Instance.Startup(false, startupUser, provider, { mode: startupMode.mode });

  return provider;
}

/**
 * Clean up the global database connection
 * 
 * Closes the mssql ConnectionPool if it exists and is connected.
 * Should be called when the CLI command completes to ensure proper cleanup.
 * 
 * @returns Promise that resolves when cleanup is complete
 * 
 * @example
 * ```typescript
 * try {
 *   // Do work with database
 * } finally {
 *   await cleanupProvider();
 * }
 * ```
 */
export async function CleanupProvider(): Promise<void> {
  const provider = globalProvider as (DatabaseProviderBase & { Dispose?: () => Promise<void> }) | null;
  if (provider && typeof provider.Dispose === 'function') {
    await Promise.race([
      provider.Dispose(),
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 4000);
        t.unref();
      }),
    ]).catch(() => {
      /* swallow — best-effort cleanup */
    });
  }
  if (globalPool && globalPool.connected) {
    // mssql pool.close() can hang indefinitely when a query is still in flight
    // against the closing pool (e.g. a late async metadata load racing teardown).
    // Race it against a short timeout so callers never block on teardown — the
    // CLI force-exits afterward, which reaps any lingering socket.
    await Promise.race([
      globalPool.close(),
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 4000);
        t.unref();
      }),
    ]).catch(() => {
      /* swallow — best-effort cleanup */
    });
    globalPool = null;
  }
  if (globalPgPool) {
    // pg.Pool.end() waits indefinitely if a checked-out client is never released.
    // Race against the same bounded timeout as SQL Server so teardown cannot wedge.
    await Promise.race([
      globalPgPool.end(),
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 4000);
        t.unref();
      }),
    ]).catch(() => {
      /* swallow — best-effort cleanup */
    });
    globalPgPool = null;
  }
  globalProvider = null;
  initializationPromise = null;
}

/** @deprecated Use {@link CleanupProvider}. */
export async function cleanupProvider(): Promise<void> {
  return CleanupProvider();
}

/**
 * Get the system user from the UserCache
 * 
 * Retrieves the "System" user from MemberJunction's UserCache. This user is
 * typically used for CLI operations where no specific user context exists.
 * The System user must have the Developer role to perform metadata sync operations.
 * 
 * @returns The System UserInfo object
 * @throws Error if System user is not found in the cache or doesn't have Developer role
 * 
 * @example
 * ```typescript
 * const systemUser = getSystemUser();
 * const syncEngine = new SyncEngine(systemUser);
 * ```
 */
export function GetSystemUser(): UserInfo {
  const sysUser = UserCache.Instance.UserByName("System", false);
  if (!sysUser) {
    throw new Error("System user not found in cache. Ensure the system user exists in the database.");    
  }
  
  // Check if the System user has the Developer role
  const hasDeveloperRole = sysUser.UserRoles && sysUser.UserRoles.some(
    userRole => userRole.Role.trim().toLowerCase() === 'developer'
  );
  
  if (!hasDeveloperRole) {
    throw new Error(
      "System user does not have the 'Developer' role. " +
      "The Developer role is required for metadata sync operations. " +
      "Please ensure the System user is assigned the Developer role in the database:\n" +
      "* Add a record to the __mj.UserRole table linking the System user to the Developer role"
    );
  }
  
  return sysUser;
}

/** @deprecated Use {@link GetSystemUser}. */
export function getSystemUser(): UserInfo {
  return GetSystemUser();
}

/**
 * Get the current data provider instance
 * 
 * Returns the global SQLServerDataProvider instance that was initialized by
 * initializeProvider. This allows access to data provider features like SQL logging.
 * 
 * @returns The global SQLServerDataProvider instance or null if not initialized
 * 
 * @example
 * ```typescript
 * const provider = getDataProvider();
 * if (provider?.CreateSqlLogger) {
 *   const logger = await provider.CreateSqlLogger('/path/to/log.sql');
 * }
 * ```
 */
export function GetDataProvider(): DatabaseProviderBase | null {
  return globalProvider;
}

/** @deprecated Use {@link GetDataProvider}. */
export function getDataProvider(): DatabaseProviderBase | null {
  return GetDataProvider();
}

/**
 * Find entity directories at the immediate level only
 *
 * Searches for directories containing .mj-sync.json files, which indicate
 * entity data directories. Only searches immediate subdirectories, not recursive.
 * If a specific directory is provided, only checks that directory.
 *
 * @param dir - Base directory to search from
 * @param specificDir - Optional specific subdirectory name to check
 * @param directoryOrder - Optional array specifying the order directories should be processed
 * @param ignoreDirectories - Optional array of directory patterns to ignore
 * @param includeFilter - Optional array of directory patterns to include (whitelist)
 * @param excludeFilter - Optional array of directory patterns to exclude (blacklist)
 * @returns Array of absolute directory paths containing .mj-sync.json files, ordered according to directoryOrder
 *
 * @example
 * ```typescript
 * // Find all entity directories
 * const dirs = findEntityDirectories(process.cwd());
 *
 * // Check specific directory
 * const dirs = findEntityDirectories(process.cwd(), 'ai-prompts');
 *
 * // Find directories with custom ordering
 * const dirs = findEntityDirectories(process.cwd(), undefined, ['prompts', 'agent-types']);
 *
 * // Filter with include patterns
 * const dirs = findEntityDirectories(process.cwd(), undefined, undefined, undefined, ['prompts', 'agent-*']);
 *
 * // Filter with exclude patterns
 * const dirs = findEntityDirectories(process.cwd(), undefined, undefined, undefined, undefined, ['*-test', 'temp']);
 * ```
 */
export function FindEntityDirectories(
  dir: string,
  specificDir?: string,
  directoryOrder?: string[],
  ignoreDirectories?: string[],
  includeFilter?: string[],
  excludeFilter?: string[]
): string[] {
  const results: string[] = [];
  
  // If specific directory is provided, check if it's an entity directory or root config directory
  if (specificDir) {
    const targetDir = path.isAbsolute(specificDir) ? specificDir : path.join(dir, specificDir);
    if (fs.existsSync(targetDir)) {
      const syncConfigPath = path.join(targetDir, '.mj-sync.json');
      const hasSyncConfig = fs.existsSync(syncConfigPath);
      
      if (hasSyncConfig) {
        try {
          const config = JSON.parse(fs.readFileSync(syncConfigPath, 'utf8'));
          
          // If this config has an entity field, it's an entity directory
          if (config.entity) {
            results.push(targetDir);
            return results;
          }
          
          // If this config has directoryOrder but no entity, treat it as a root config
          // and look for entity directories in its subdirectories
          if (config.directoryOrder) {
            // Merge ignore directories from parent with current config
            const mergedIgnoreDirectories = [
              ...(ignoreDirectories || []),
              ...(config.ignoreDirectories || [])
            ];
            return FindEntityDirectories(
              targetDir,
              undefined,
              config.directoryOrder,
              mergedIgnoreDirectories,
              includeFilter,
              excludeFilter
            );
          }
        } catch (error) {
          // If we can't parse the config, treat it as a regular directory
        }
      }
      
      // Fallback: look for entity subdirectories in the target directory
      return FindEntityDirectories(targetDir, undefined, directoryOrder, ignoreDirectories, includeFilter, excludeFilter);
    }
    return results;
  }
  
  // Otherwise, find all immediate subdirectories with .mj-sync.json
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const foundDirectories: string[] = [];
  
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.name.startsWith('.')) {
      // Check if this directory should be ignored
      if (IsIgnoredDirectoryName(entry.name, ignoreDirectories)) {
        continue;
      }
      
      const subDir = path.join(dir, entry.name);
      const hasSyncConfig = fs.existsSync(path.join(subDir, '.mj-sync.json'));
      
      if (hasSyncConfig) {
        foundDirectories.push(subDir);
      }
    }
  }
  
  // If directoryOrder is specified, sort directories according to it
  if (directoryOrder && directoryOrder.length > 0) {
    const orderedDirs: string[] = [];
    const unorderedDirs: string[] = [];
    
    // First, add directories in the specified order
    for (const dirName of directoryOrder) {
      const matchingDir = foundDirectories.find(fullPath => 
        path.basename(fullPath) === dirName
      );
      if (matchingDir) {
        orderedDirs.push(matchingDir);
      }
    }
    
    // Then, add any remaining directories in alphabetical order
    for (const foundDir of foundDirectories) {
      const dirName = path.basename(foundDir);
      if (!directoryOrder.includes(dirName)) {
        unorderedDirs.push(foundDir);
      }
    }
    
    // Sort unordered directories alphabetically
    unorderedDirs.sort((a, b) => path.basename(a).localeCompare(path.basename(b)));

    const allDirs = [...orderedDirs, ...unorderedDirs];
    return applyDirectoryFilters(allDirs, includeFilter, excludeFilter);
  }

  // No ordering specified, return in alphabetical order (existing behavior)
  const sortedDirs = foundDirectories.sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
  return applyDirectoryFilters(sortedDirs, includeFilter, excludeFilter);
}

/** @deprecated Use {@link FindEntityDirectories}. */
export function findEntityDirectories(
  dir: string,
  specificDir?: string,
  directoryOrder?: string[],
  ignoreDirectories?: string[],
  includeFilter?: string[],
  excludeFilter?: string[]
): string[] {
  return FindEntityDirectories(dir, specificDir, directoryOrder, ignoreDirectories, includeFilter, excludeFilter);
}

/**
 * Apply include/exclude filters to a list of directories
 *
 * @param directories - Array of directory paths to filter
 * @param includeFilter - Optional array of patterns to include (whitelist)
 * @param excludeFilter - Optional array of patterns to exclude (blacklist)
 * @returns Filtered array of directory paths
 */
function applyDirectoryFilters(
  directories: string[],
  includeFilter?: string[],
  excludeFilter?: string[]
): string[] {
  let filteredDirs = directories;

  // Apply include filter (whitelist)
  if (includeFilter && includeFilter.length > 0) {
    filteredDirs = directories.filter(dir => {
      const dirName = path.basename(dir);
      return includeFilter.some(pattern =>
        minimatch(dirName, pattern, { nocase: true })
      );
    });
  }

  // Apply exclude filter (blacklist)
  if (excludeFilter && excludeFilter.length > 0) {
    filteredDirs = filteredDirs.filter(dir => {
      const dirName = path.basename(dir);
      return !excludeFilter.some(pattern =>
        minimatch(dirName, pattern, { nocase: true })
      );
    });
  }

  return filteredDirs;
}