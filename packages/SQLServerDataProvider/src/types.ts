/**
 * @fileoverview Type definitions for SQL Server Data Provider
 * 
 * This module contains all the types, interfaces, and configuration classes
 * used by the SQL Server Data Provider.
 * 
 * @module @memberjunction/sqlserver-dataprovider/types
 */

import { ProviderConfigDataBase, UserInfo, DiagnosticContext, RLSSessionStamp, type RLSEnforcementRolloutConfig } from '@memberjunction/core';
import type { SameBatchRLSStampResult } from '@memberjunction/generic-database-provider';
import sql from 'mssql';

/**
 * Configuration options for SQL execution with logging support
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ExecuteSQLOptions {
  /** Optional description for this SQL operation */
  description?: string;
  /** If true, this statement will not be logged to any logging session */
  ignoreLogging?: boolean;
  /** Whether this is a data mutation operation (INSERT/UPDATE/DELETE) */
  isMutation?: boolean;
  /** Optional explicit per-statement user-audit stamping override (see core ExecuteSQLOptions). */
  stampUserAudit?: boolean;
  /** Simple SQL fallback for loggers with logRecordChangeMetadata=false (only for Save/Delete operations) */
  simpleSQLFallback?: string;
  /**
   * The statement with its parameter values written in as literals. Set for saves and deletes,
   * which run with typed parameters: logged in place of the query, and shown in error messages.
   */
  literalSQL?: string;
  /**
   * Optional connection source to use instead of the default pool.
   * Used by IS-A chain orchestration to execute SPs on a shared transaction.
   * Should be a sql.Transaction or sql.ConnectionPool instance.
   */
  connectionSource?: sql.ConnectionPool | sql.Transaction;
  /**
   * Run on the pool even while an ambient transaction is open. For reads that are not part of any
   * caller's unit of work — the metadata dataset a background refresh loads — so they never land on
   * the transaction's connection beside its COMMIT. A pool read sees committed data only (#4514).
   */
  ignoreAmbientTransaction?: boolean;
  /**
   * The longest the statement may run, in milliseconds. When it is exceeded the request is
   * cancelled on the server and the call rejects with `Query timeout exceeded`. Ignored inside a
   * transaction.
   */
  timeoutMs?: number;
}

/**
 * Context for SQL execution containing all necessary resources
 */
export interface SQLExecutionContext {
  /** The connection pool to use for queries */
  pool: sql.ConnectionPool;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** Optional transaction if one is active */
  transaction?: sql.Transaction | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** Function to log SQL statements */
  logSqlStatement?: (  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    query: string,
    parameters?: any,
    description?: string,
    ignoreLogging?: boolean,
    isMutation?: boolean,
    simpleSQLFallback?: string,
    contextUser?: UserInfo
  ) => Promise<void>;
  /** Function to clear transaction reference on EREQINPROG */
  clearTransaction?: () => void;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** When true, stamps `mj.*` SESSION_CONTEXT keys in the same batch before executing SQL. */
  EnableRLSSessionStamping?: boolean;
  /** Resolves the normalized RLS session stamp for the current SQL execution. */
  ResolveRLSSessionStamp?: (contextUser?: UserInfo | null, callerLabel?: string) => RLSSessionStamp;
  /** Generic same-batch RLS stamping template bound from `GenericDatabaseProvider`. */
  PrepareSameBatchRLSStamp?: (
    sql: string,
    contextUser: UserInfo | null | undefined,
    options?: object & { description?: string; isMutation?: boolean; stampUserAudit?: boolean },
    inTransaction?: boolean
  ) => SameBatchRLSStampResult;
}

/**
 * Options for internal SQL execution
 */
export interface InternalSQLOptions {
  /** Optional description for this SQL operation */
  description?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** If true, this statement will not be logged */
  ignoreLogging?: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** Whether this is a data mutation operation */
  isMutation?: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** Optional explicit per-statement user-audit stamping override (mirrors ExecuteSQLOptions). */
  stampUserAudit?: boolean;  // case-violation-ok-legacy-back-compat: matches the lower-case members of this options shape and of ExecuteSQLOptions, which it mirrors
  /** Simple SQL fallback for loggers */
  simpleSQLFallback?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** The statement with its parameter values written in; logged and shown in errors instead of the query */
  literalSQL?: string;  // case-violation-ok-legacy-back-compat: sits beside simpleSQLFallback in the same lower-case options shape
  /** User context for logging */
  contextUser?: UserInfo;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** The longest the statement may run, in milliseconds, before it is cancelled on the server */
  timeoutMs?: number;  // case-violation-ok-legacy-back-compat: matches the lower-case members of this options shape and of ExecuteSQLOptions, which it mirrors
  /** Captured diagnostic context preserved across transaction queues */
  diagnosticContext?: DiagnosticContext;  // case-violation-ok-legacy-back-compat: matches the lower-case members of this options shape
}

/**
 * Configuration data specific to SQL Server provider
 */
export class SQLServerProviderConfigData extends ProviderConfigDataBase<SQLServerProviderConfigOptions> {
  /**
   * Gets the SQL Server connection pool configuration
   */
  get ConnectionPool(): sql.ConnectionPool {
    return this.Data.ConnectionPool;
  }
  
  /**
   * Gets the interval in seconds for checking metadata refresh
   */
  get CheckRefreshIntervalSeconds(): number {
    return this.Data.CheckRefreshIntervalSeconds;
  }

  /**
   * Optional database-level RLS rollout configuration applied immediately after provider metadata
   * loads and BEFORE `StartupManager.Startup` runs (matching the PostgreSQL startup order).
   */
  public RLSEnforcementRolloutConfig?: RLSEnforcementRolloutConfig;

  constructor(
    connectionPool: sql.ConnectionPool,
    MJCoreSchemaName?: string,
    checkRefreshIntervalSeconds: number = 0 /*default to disabling auto refresh */,
    includeSchemas?: string[],
    excludeSchemas?: string[],
    ignoreExistingMetadata: boolean = true
  ) {
    super(
      {
        ConnectionPool: connectionPool,
        CheckRefreshIntervalSeconds: checkRefreshIntervalSeconds,
      },
      MJCoreSchemaName,
      includeSchemas,
      excludeSchemas,
      ignoreExistingMetadata
    );
  }
}

export interface SQLServerProviderConfigOptions {
  ConnectionPool: sql.ConnectionPool;
  CheckRefreshIntervalSeconds: number;
}