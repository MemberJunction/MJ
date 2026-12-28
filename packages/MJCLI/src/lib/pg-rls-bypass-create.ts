/**
 * Wraps `mj migrate` on PostgreSQL with a temporary `CREATE ON SCHEMA` grant to `mj_rls_bypass`
 * using two short-lived connections (one to acquire before migrating, one to revoke in `finally`),
 * avoiding holding an idle connection across long migration runs.
 */
import {
  AcquirePostgreSQLRlsBypassSchemaCreate,
  ReleasePostgreSQLRlsBypassSchemaCreate,
  RunWithTemporaryGrantSignalCleanup,
  type PostgreSQLSchemaQueryExecutor,
  type ProcessSignalHooks,
} from '@memberjunction/open-app-engine';
import { OpenConnection, type DbConnectionParams, type QueryRunner } from '../baseline/connection.js';
import type { MJConfig } from '../config.js';

export interface MigrationRlsBypassCreateOptions {
  OnWarn?: (message: string) => void;
  OpenConnectionFn?: (params: DbConnectionParams) => Promise<QueryRunner>;
  SignalHooks?: ProcessSignalHooks;
}

function buildPgParams(config: MJConfig): DbConnectionParams {
  return {
    Dialect: 'postgres',
    Host: config.dbHost,
    port: config.dbPort,
    Database: config.dbDatabase,
    User: config.codeGenLogin,
    Password: config.codeGenPassword,
  };
}

async function withShortLivedExecutor<T>(
  openFn: (params: DbConnectionParams) => Promise<QueryRunner>,
  params: DbConnectionParams,
  fn: (executor: PostgreSQLSchemaQueryExecutor) => Promise<T>
): Promise<T> {
  const conn = await openFn(params);
  try {
    const executor: PostgreSQLSchemaQueryExecutor = {
      ExecuteSQL: (sql: string) => conn.query<Record<string, unknown>>(sql),
    };
    return await fn(executor);
  } finally {
    await conn.close();
  }
}

/**
 * On PostgreSQL, grants temporary `CREATE ON SCHEMA` to `mj_rls_bypass` (when present and the
 * migration login is a member without pre-existing `CREATE`) before `run()` and revokes it in
 * `finally`. On SQL Server, invokes `run()` directly with no extra connections.
 */
export async function RunWithPostgreSQLMigrationRlsBypassCreate<T>(
  config: MJConfig,
  schemaName: string,
  run: () => Promise<T>,
  options: MigrationRlsBypassCreateOptions = {}
): Promise<T> {
  if (config.dbPlatform !== 'postgresql') {
    return await run();
  }

  const openFn = options.OpenConnectionFn ?? OpenConnection;
  const params = buildPgParams(config);

  let granted = false;
  let canonicalSchema = schemaName;

  try {
    const acquired = await withShortLivedExecutor(openFn, params, (executor) =>
      AcquirePostgreSQLRlsBypassSchemaCreate(schemaName, executor, { CreateSchemaIfMissing: true })
    );
    granted = acquired.Granted;
    canonicalSchema = acquired.CanonicalSchema;
    if (acquired.Warning) {
      options.OnWarn?.(acquired.Warning);
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    options.OnWarn?.(`Could not prepare temporary mj_rls_bypass CREATE grant on schema '${schemaName}': ${message}`);
  }

  if (!granted) {
    return await run();
  }

  let releasePromise: Promise<void> | undefined;
  const releaseOnce = (): Promise<void> => {
    if (!releasePromise) {
      releasePromise = (async () => {
        try {
          const released = await withShortLivedExecutor(openFn, params, (executor) =>
            ReleasePostgreSQLRlsBypassSchemaCreate(canonicalSchema, executor)
          );
          if (released.Warning) {
            options.OnWarn?.(released.Warning);
          }
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          options.OnWarn?.(`Could not revoke temporary mj_rls_bypass CREATE grant on schema '${canonicalSchema}': ${message}`);
        }
      })();
    }
    return releasePromise;
  };

  return await RunWithTemporaryGrantSignalCleanup(run, releaseOnce, options.SignalHooks);
}
