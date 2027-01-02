/**
 * @fileoverview SQL Server Data Provider for MemberJunction
 * 
 * This module provides a comprehensive SQL Server implementation of the MemberJunction data provider interfaces.
 * It handles all database operations including CRUD operations, metadata management, view execution, and 
 * advanced features like SQL logging, transaction management, and record change tracking.
 * 
 * @module @memberjunction/sqlserver-dataprovider
 * @author MemberJunction Team
 * @version 2.0
 * @since 1.0
 */

/**************************************************************************************************************
 * The SQLServerDataProvider provides a data provider for the entities framework that uses SQL Server directly
 * In practice - this FILE will NOT exist in the entities library, we need to move to its own separate project
 * so it is only included by the consumer of the entities library if they want to use it.
 **************************************************************************************************************/

import {
  BaseEntity,
  LocalCacheManager,
  IEntityDataProvider,
  IMetadataProvider,
  IRunViewProvider,
  EntityInfo,
  EntityFieldInfo,
  GetAlwaysHiddenSnapshotFields,
  RunViewParams,
  EntityFieldTSType,
  ProviderType,
  UserInfo,
  PostCommitToken,
  RecordChange,
  IFileSystemProvider,
  TransactionGroupBase,
  TransactionItem,
  EntityPermissionType,
  EntitySaveOptions,
  LogError,
  EntityRecordNameInput,
  EntityRecordNameResult,
  RecordDependency,
  EntityDependency,
  GetRecordDependenciesOptions,
  LogStatus,
  LogStatusEx,
  CompositeKey,
  BaseEntityResult,
  Metadata,
  FieldChange,
  SaveSQLResult,
  DeleteSQLResult,
  RunViewWithCacheCheckParams,
  RunViewsWithCacheCheckResponse,
  RunViewWithCacheCheckResult,
  RunQueryWithCacheCheckParams,
  SaveContext,
  RestoreContext,
  CloneContext,
  SyncContext,
  RecordChangeSource,
  RecordChangePayload,
  EntityDeleteOptions,
  GetDiagnosticContext,
  EMPTY_RLS_SESSION_STAMP,
  GetInternalRLSSessionStampSkipMode,
  MarkInternalRLSSessionStampSkip,
  RLSSessionStamp,
  WellKnownUserSource,
  type RowFilterParameterBinder,
  type RLSStampAttachment,
  type RLSStampScope,
  type RLSStampSQLParts,
  type RLSStatementClassification,
  type DeclaredQueryRelation,
} from '@memberjunction/core';
import { NodeFileSystemProvider } from './NodeFileSystemProvider';
import {
  ApplySQLServerSessionStamp,
  ApplySQLServerSessionStampForSkipMode,
  BindSQLServerSessionStampParameters,
  BuildSQLServerSessionStampPrefix,
  BuildSQLServerUserAuditStampPrefix,
  IsSQLServerBatchFirstDDL,
  IsSQLServerTransactionControlSQL,
  MAX_SQLSERVER_SESSION_CONTEXT_CHARS,
} from './rlsSessionStamping';

import { EntityAIActionParams } from '@memberjunction/aiengine';
import { QueueManager } from '@memberjunction/queue';
import {
  GenericDatabaseProvider,
  ExecuteSQLBatchOptions,
  SaveCoercedValue,
  SaveCallBinding,
  SaveSQLFragment,
  SaveReturnContext,
  IsTypedQueryParameterList,
  IsNamedQueryParameterList,
  NamedQueryParameter,
  TypedQueryParameter,
  DescribeStatementFailure,
  SummarizeSqlParameters,
  FormatSqlParameterTypesForError,
  RowFilterParameterCollector,
  type RowFilterBoundParameter,
  RecordChangeSnapshotColumnKindOf,
  ExtractRLSRuleHashFromSQL,
  ParseDeclaredRelationReferenceRows,
} from '@memberjunction/generic-database-provider';
import type {
  DatabasePoolStats,
  DeclaredRelationReference,
  DeclaredRelationReferenceRow,
  DescribeStatementResult,
  RLSIntrospectionQueryRunner,
  RLSLiveEnforcementState,
  RLSLiveIntrospectionOptions,
} from '@memberjunction/generic-database-provider';
import { BindTypedParameters, MssqlTypeFor } from './typedParameters';
import { MapSQLServerDescribeRows, SQLSERVER_DESCRIBE_SQL, type SQLServerDescribeRow } from './statementDescription';
import { MJQueryEntityExtended } from '@memberjunction/core-entities';

import sql from 'mssql';
import { BehaviorSubject, Observable, Subject, concatMap, from, catchError, of } from 'rxjs';

import { SQLServerTransactionGroup } from './SQLServerTransactionGroup';
import {
  EXECUTED_VARIABLE_SUFFIX,
  IsKeptAsInlineLiteral,
  IsSaveParameterList,
  RenderSaveSQL,
  SaveParameterCollector,
  SQLServerSaveParameter,
} from './saveParameters';
import {
  ExecuteSQLOptions,
  SQLServerProviderConfigData,
  SQLExecutionContext,
  InternalSQLOptions
} from './types.js';

import { DuplicateRecordDetector } from '@memberjunction/ai-vector-dupe';
import type { IColocatedVectorHost } from '@memberjunction/ai-vectordb';
import type { DatabasePlatform } from '@memberjunction/sql-dialect';

import { EscapeSQLString, GetGlobalObjectStore, IsByteArray, IsValidUUID, TryBase64ToBytes, UUIDsEqual } from '@memberjunction/global';
import { SQLServerDialect, SQLDialect } from '@memberjunction/sql-dialect';
import { RewriteEffectivePrincipalsViewToMSTVF, SQLSERVER_MSTVF_NAME, SQLSERVER_SESSION_USER_ID_EXPR } from './rlsEnforcementDriver.js';
import { ExecuteWithDeadlockRetry } from './deadlockRetry';
import { BuildSQLServerDeclaredRelationReferencesSQL } from './declaredRelationReferenceSQL';
import { BuildSQLServerRLSCatalogStampSQL, BuildSQLServerRLSViewGraphSQL } from './rlsViewGraphSQL';

interface SQLServerRLSMstvfCapability {
  readonly canBypassOrOwner: boolean;
  readonly hasSelect: boolean;
}

const NO_MSTVF_CAPABILITY: SQLServerRLSMstvfCapability = Object.freeze({
  canBypassOrOwner: false,
  hasSelect: false,
});

/**
 * Escape every regex metacharacter in `literal` so it can be interpolated into a
 * `RegExp` and match itself. Exported for tests: the only callers sit inside
 * batch-execution methods that need a live mssql connection, so this is the
 * seam where the behaviour can actually be asserted. See issue #3171.
 */
export function EscapeRegExpLiteral(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** @deprecated Use {@link EscapeRegExpLiteral}. */
export function escapeRegExpLiteral(literal: string): string {
  return EscapeRegExpLiteral(literal);
}
/**
 * The lowest error number SQL Server gives a message raised by T-SQL code (`THROW` requires
 * 50000 or more; `RAISERROR` with message text uses 50000). System errors are below it.
 */
const FIRST_USER_DEFINED_ERROR_NUMBER = 50000;

/**
 * Whether an error was raised on purpose by T-SQL code — a trigger or procedure `THROW` /
 * `RAISERROR` — rather than by the engine (constraint, conversion, deadlock, connection).
 * Its message is text a developer wrote for whoever's change was refused, so it is passed on as
 * written; see {@link executeSQLCore}.
 */
export function IsRaisedByDatabaseCode(error: { number?: number } | null | undefined): boolean {
  const n = error?.number;
  return typeof n === 'number' && n >= FIRST_USER_DEFINED_ERROR_NUMBER;
}

/**
 * Checks whether an error indicates a stale/dead database connection that
 * could be resolved by retrying with a fresh connection from the pool.
 * Common in Azure environments where load balancers or SQL connection
 * governance drop idle TCP connections.
 */
function isStaleConnectionError(error: { message?: string; code?: string }): boolean {
  const message = error.message ?? '';
  const code = error.code ?? '';
  return (
    // tedious connection state errors (e.g. "Requests can only be made in the LoggedIn state, not the Final state")
    message.includes('not the Final state') ||
    message.includes('not the SentClientRequest state') ||
    // General connection-dropped errors
    message.includes('Connection lost') ||
    message.includes('Connection closed') ||
    message.includes('socket hang up') ||
    code === 'ESOCKET' ||
    code === 'ECONNRESET'
  );
}

/**
 * Builds a sql.Request and binds `parameters`:
 * - a SaveParameter list, a TypedQueryParameter list or a NamedQueryParameter list binds each by name;
 * - a plain object binds each key by name (`{ name: v }` for `@name`);
 * - a plain array is the LEGACY positional form: `@p0..@pN`, with every `?` in the statement rewritten,
 *   including one inside a string literal, quoted identifier or comment. Prefer a named form.
 */
function buildRequest(
  connectionSource: sql.ConnectionPool | sql.Transaction,
  query: string,
  parameters: any
): { request: sql.Request; processedQuery: string } {
  // Note: The branch looks redundant but is required for TypeScript type narrowing.
  // The sql.Request constructor has overloads for ConnectionPool and Transaction,
  // but TypeScript can't resolve the overload with a union type parameter.
  let request: sql.Request;
  if (connectionSource instanceof sql.Transaction) {
    request = new sql.Request(connectionSource);
  } else {
    request = new sql.Request(connectionSource);
  }

  if (IsSaveParameterList(parameters)) {
    // A save or delete statement (saveParameters.ts): named inputs typed from the columns.
    for (const p of parameters) {
      request.input(p.Name, p.Type, p.Value);
    }
    return { request, processedQuery: query };
  }
  if (IsTypedQueryParameterList(parameters)) {
    // Named inputs declared with the types of the columns they are compared with (typedParameters.ts).
    BindTypedParameters(request, parameters);
    return { request, processedQuery: query };
  }
  if (IsNamedQueryParameterList(parameters)) {
    // Named inputs whose type the driver infers; the statement already references them by name.
    const boundByName = new Map<string, unknown>();
    for (const p of parameters) {
      if (boundByName.has(p.Name)) {
        if (!Object.is(boundByName.get(p.Name), p.Value)) {
          throw new Error(`Duplicate query parameter '@${p.Name}' bound with conflicting values.`);
        }
        continue;
      }
      boundByName.set(p.Name, p.Value);
      request.input(p.Name, p.Value);
    }
    return { request, processedQuery: query };
  }
  if (Array.isArray(parameters) && parameters.length > 0 && parameters.every(p => p instanceof TypedQueryParameter || p instanceof NamedQueryParameter)) {
    const boundByName = new Map<string, unknown>();
    for (const p of parameters) {
      if (boundByName.has(p.Name)) {
        if (!Object.is(boundByName.get(p.Name), p.Value)) {
          throw new Error(`Duplicate query parameter '@${p.Name}' bound with conflicting values.`);
        }
        continue;
      }
      boundByName.set(p.Name, p.Value);
      if (p instanceof TypedQueryParameter) {
        BindTypedParameters(request, [p]);
      } else {
        request.input(p.Name, p.Value);
      }
    }
    return { request, processedQuery: query };
  }

  let processedQuery = query;
  if (parameters) {
    if (Array.isArray(parameters)) {
      // LEGACY positional form: values bind as @p0..@pN and EVERY `?` in the text is rewritten to the
      // next @pN, a `?` inside a string literal, quoted identifier or comment included. Kept for
      // existing callers; MJ's own SQL passes named parameters (an object, NamedQueryParameter or
      // TypedQueryParameter lists), which leave the text alone.
      parameters.forEach((value, index) => {
        request.input(`p${index}`, value);
      });
      let paramIndex = 0;
      processedQuery = query.replace(/\?/g, () => `@p${paramIndex++}`);
    } else if (typeof parameters === 'object') {
      for (const [key, value] of Object.entries(parameters)) {
        request.input(key, value);
      }
    }
  }

  return { request, processedQuery };
}

/** What one statement run by {@link executeSQLCore} resolves to. */
type SQLCoreResult = Awaited<ReturnType<typeof executeSQLCore>>;

/** A statement request that can be cancelled while it runs; an `mssql` Request has this shape. */
export interface CancellableRequest<T> {
  query(sqlText: string): Promise<T>;  // case-violation-ok-legacy-back-compat: mirrors the mssql driver's Request, which an mssql Request must satisfy as-is
  cancel(): void;  // case-violation-ok-legacy-back-compat: mirrors the mssql driver's Request, which an mssql Request must satisfy as-is
}

/**
 * Runs `sqlText` on `request` and, if it has not finished within `timeoutMs`, cancels it on the
 * server and rejects with `Query timeout exceeded`. Cancelling, rather than only giving up
 * waiting, frees the connection and stops the work.
 */
export async function QueryWithTimeout<T>(request: CancellableRequest<T>, sqlText: string, timeoutMs: number): Promise<T> {
  const running = request.query(sqlText);
  // The cancelled query rejects after the race has settled; that rejection is expected.
  running.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      running,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          // Settle first, so the caller sees the timeout rather than the driver's cancellation error.
          reject(new Error('Query timeout exceeded'));
          request.cancel();
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

/**
 * Executes an explicit `EMPTY_RLS_SESSION_STAMP` wipe against a pinned single-connection pool
 * proxy after a stamped pooled query fails mid-batch. Ensures the pooled SQL Server connection
 * never returns to the pool carrying the failed caller's `SESSION_CONTEXT`.
 */
async function clearPooledConnectionRLSSessionContext(
  singleConnPool: sql.ConnectionPool,
  buildRequestFn: (conn: sql.ConnectionPool, sqlText: string) => sql.Request
): Promise<void> {
  const clearReq = buildRequestFn(singleConnPool, '');
  const { PrefixSQL, Parameters } = BuildSQLServerSessionStampPrefix(EMPTY_RLS_SESSION_STAMP);
  BindSQLServerSessionStampParameters(clearReq, Parameters);
  await clearReq.query(PrefixSQL);
}

interface PoolAcquiredConnection {
  closed?: boolean;
  hasError?: boolean;
}

interface PoolWithAcquireRelease {
  connected?: boolean;
  config?: unknown;
  acquire(
    requester: object,
    cb: (err: unknown, connection: PoolAcquiredConnection | undefined, config?: unknown) => void
  ): void;
  release(connection: PoolAcquiredConnection): void;
}

function hasPoolAcquireRelease(pool: unknown): pool is sql.ConnectionPool & PoolWithAcquireRelease {
  return (
    pool !== null &&
    typeof pool === 'object' &&
    typeof (pool as Partial<PoolWithAcquireRelease>).acquire === 'function' &&
    typeof (pool as Partial<PoolWithAcquireRelease>).release === 'function'
  );
}

function acquirePoolConnection(pool: PoolWithAcquireRelease): Promise<PoolAcquiredConnection> {
  return new Promise<PoolAcquiredConnection>((resolve, reject) => {
    const requester = {};
    pool.acquire(requester, (err, connection) => {
      if (err) {
        reject(err);
        return;
      }
      if (!connection) {
        reject(new Error('SQL Server pool.acquire returned no connection.'));
        return;
      }
      resolve(connection);
    });
  });
}

function createSingleConnectionPoolProxy(
  pool: sql.ConnectionPool & PoolWithAcquireRelease,
  connection: PoolAcquiredConnection
): sql.ConnectionPool {
  const proxy = Object.create(pool) as sql.ConnectionPool & {
    acquire: PoolWithAcquireRelease['acquire'];
    release: PoolWithAcquireRelease['release'];
  };
  proxy.acquire = (_requester, cb) => {
    cb(null, connection, pool.config);
  };
  // Held until executeSingleSqlAttempt's finally block after any catch-path SESSION_CONTEXT cleanup.
  proxy.release = () => {
    /* intentionally deferred to executeSingleSqlAttempt finally */
  };
  return proxy;
}

function safeReleasePoolConnection(pool: PoolWithAcquireRelease, connection: PoolAcquiredConnection): void {
  try {
    pool.release(connection);
  } catch {
    // Ignore secondary pool release errors when unwinding.
  }
}

/**
 * Runs a single SQL request attempt against `connectionSource` (creating a fresh `sql.Request`,
 * pinning pooled connections when RLS/audit hygiene requires it, applying RLS session stamping
 * if enabled, wiping/evicting failed pinned connections, and optionally logging the SQL statement).
 */
async function executeSingleSqlAttempt(
  connectionSource: sql.ConnectionPool | sql.Transaction,
  query: string,
  parameters: any,
  context: SQLExecutionContext,
  options: InternalSQLOptions | undefined,
  isTransaction: boolean,
  shouldLogStatement: boolean
): Promise<sql.IResult<any>> {
  // Check if the pool is connected before attempting to acquire/execute
  if (!isTransaction && connectionSource === context.pool && !context.pool.connected) {
    const errorMessage = 'Connection pool is closed. Cannot execute SQL query.';
    const error = new Error(errorMessage);
    (error as Error & { code?: string }).code = 'POOL_CLOSED';
    throw error;
  }

  const poolSupportsAcquire = !isTransaction && hasPoolAcquireRelease(context.pool);
  const needsConnectionHygienePin =
    poolSupportsAcquire && (context.EnableRLSSessionStamping || Boolean(context.PrepareSameBatchRLSStamp));
  let attemptConnectionSource = connectionSource;
  let heldPoolConn: PoolAcquiredConnection | null = null;
  let wasStamped = false;
  let activeRequest: sql.Request | null = null;
  let queryInFlight = false;
  let queryPromise: Promise<sql.IResult<any>> | null = null;

  try {
    if (needsConnectionHygienePin && poolSupportsAcquire) {
      heldPoolConn = await acquirePoolConnection(context.pool as sql.ConnectionPool & PoolWithAcquireRelease);
      attemptConnectionSource = createSingleConnectionPoolProxy(
        context.pool as sql.ConnectionPool & PoolWithAcquireRelease,
        heldPoolConn
      );
    }

    const { request, processedQuery } = buildRequest(attemptConnectionSource, query, parameters);
    activeRequest = request;
    let finalQuery = processedQuery;
    if (context.PrepareSameBatchRLSStamp) {
      const prepared = context.PrepareSameBatchRLSStamp(processedQuery, options?.contextUser, options, isTransaction);
      if (prepared.Stamped) {
        BindSQLServerSessionStampParameters(request, prepared.Parameters);
        finalQuery = prepared.SQL;
        wasStamped = true;
      }
    } else if (context.EnableRLSSessionStamping) {
      const skipMode = GetInternalRLSSessionStampSkipMode(options);
      finalQuery = skipMode !== null
        ? ApplySQLServerSessionStampForSkipMode(request, processedQuery, skipMode)
        : ApplySQLServerSessionStamp(
            request,
            processedQuery,
            context.ResolveRLSSessionStamp
              ? context.ResolveRLSSessionStamp(options?.contextUser, options?.description)
              : EMPTY_RLS_SESSION_STAMP
          );
      wasStamped = finalQuery !== processedQuery;
    }
    const rawQueryPromise = options?.timeoutMs
      ? QueryWithTimeout<SQLCoreResult>(request, finalQuery, options.timeoutMs)
      : request.query(finalQuery);
    queryInFlight = true;
    queryPromise = rawQueryPromise.finally(() => {
      queryInFlight = false;
    });

    if (shouldLogStatement && options && !options.ignoreLogging && context.logSqlStatement) {
      const literalSQL = options.literalSQL;
      const logPromise = Promise.resolve().then(() =>
        context.logSqlStatement!(
          literalSQL ?? query,
          literalSQL ? undefined : parameters,
          options.description,
          options.ignoreLogging,
          options.isMutation,
          options.simpleSQLFallback,
          options.contextUser
        )
      );
      const [queryOutcome, logOutcome] = await Promise.allSettled([queryPromise, logPromise]);
      if (queryOutcome.status === 'rejected') {
        throw queryOutcome.reason;
      }
      if (logOutcome.status === 'rejected') {
        throw logOutcome.reason;
      }
      return queryOutcome.value;
    }

    return await queryPromise;
  } catch (error: unknown) {
    if (queryInFlight) {
      queryPromise?.catch(() => undefined);
      try {
        activeRequest?.cancel();
      } catch {
        // Ignore cancel errors while unwinding.
      }
    }
    if (!isTransaction && heldPoolConn) {
      const errObj = error as { message?: string; code?: string };
      const timedOutOrCancelled =
        errObj?.message === 'Query timeout exceeded' || errObj?.code === 'ECANCEL';
      if (queryInFlight || timedOutOrCancelled || isStaleConnectionError(errObj) || heldPoolConn.closed || heldPoolConn.hasError) {
        heldPoolConn.hasError = true;
      } else if (wasStamped) {
        try {
          await clearPooledConnectionRLSSessionContext(
            attemptConnectionSource as sql.ConnectionPool,
            (conn) => new sql.Request(conn)
          );
        } catch {
          heldPoolConn.hasError = true;
        }
      }
    }
    throw error;
  } finally {
    if (heldPoolConn && hasPoolAcquireRelease(context.pool)) {
      safeReleasePoolConnection(context.pool, heldPoolConn);
    }
  }
}

/**
 * Executes a SQL statement with transient retry policies for auto-commit queries ONLY:
 * - Stale/dropped pool connections retry once immediately so the pool can hand out a fresh connection.
 * - SQL Server deadlocks (`Error 1205`) retry with bounded exponential backoff + jitter.
 *
 * Explicit transactions (`isTransaction === true`) NEVER retry here: SQL Server rolls back the entire
 * transaction on deadlock 1205 or drops connection state on stale errors, so retrying a single inner
 * statement would violate transaction atomicity.
 */
async function executeSqlWithTransientRetries(
  connectionSource: sql.ConnectionPool | sql.Transaction,
  query: string,
  parameters: any,
  context: SQLExecutionContext,
  options: InternalSQLOptions | undefined,
  isTransaction: boolean
): Promise<sql.IResult<any>> {
  if (isTransaction) {
    return executeSingleSqlAttempt(connectionSource, query, parameters, context, options, true, true);
  }

  let hasLoggedStatement = false;
  return ExecuteWithDeadlockRetry(
    async () => {
      let retriedStaleConnection = false;
      while (true) {
        const shouldLog = !hasLoggedStatement;
        hasLoggedStatement = true;
        try {
          return await executeSingleSqlAttempt(connectionSource, query, parameters, context, options, false, shouldLog);
        } catch (error: unknown) {
          if (!retriedStaleConnection && isStaleConnectionError(error as { message?: string; code?: string })) {
            retriedStaleConnection = true;
            const msg = error instanceof Error ? error.message : String(error);
            console.warn(
              `[SQLServerDataProvider] Stale connection detected, retrying query once. ` +
              `Original error: ${msg}`
            );
            continue;
          }
          throw error;
        }
      }
    },
    { OperationLabel: options?.description }
  );
}

/**
 * Core SQL execution function - handles the actual database query execution.
 * This is outside the class to allow both static and instance methods to use it
 * without creating circular dependencies or forcing everything to be static.
 *
 * Includes automatic retry logic for auto-commit (non-transactional) queries:
 * - Stale connection errors (Azure idle TCP drops): retries once immediately.
 * - SQL Server deadlocks (Error 1205): bounded exponential backoff with jitter.
 * Explicit transactions are never retried internally so transaction atomicity is preserved.
 */
async function executeSQLCore(
  query: string,
  parameters: any,
  context: SQLExecutionContext,
  options?: InternalSQLOptions
): Promise<sql.IResult<any>> {
  // Determine which connection source to use
  const isTransaction = !!context.transaction;
  // Use the transaction if provided (never fall back to pool when a transaction is expected)
  const connectionSource: sql.ConnectionPool | sql.Transaction = isTransaction
    ? context.transaction!
    : context.pool;

  const startTs = Date.now();
  const startHr = typeof performance !== 'undefined' && performance.now ? performance.now() : startTs;
  const diagCtx = options?.diagnosticContext ?? GetDiagnosticContext();

  try {
    const result = await executeSqlWithTransientRetries(
      connectionSource,
      query,
      parameters,
      context,
      options,
      isTransaction
    );

    if (!options?.ignoreLogging && GenericDatabaseProvider.HasSqlObservers()) {
      const endHr = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
      const durationMs = Math.round((endHr - startHr) * 100) / 100;
      const rowCount =
        Array.isArray(result?.rowsAffected) && result.rowsAffected.length > 0
          ? result.rowsAffected.reduce((a: number, b: number) => a + b, 0)
          : Array.isArray(result?.recordset)
            ? result.recordset.length
            : 0;
      GenericDatabaseProvider.NotifySqlObservers({
        ts: startTs,
        durationMs,
        sql: query,
        description: options?.description,
        isMutation: !!options?.isMutation,
        rowCount,
        parameterSummaries: SummarizeSqlParameters(parameters, !options?.isMutation),
        sessionId: diagCtx?.sessionId,
        traceId: diagCtx?.traceId,
        spanId: diagCtx?.spanId,
        ignoreLogging: options?.ignoreLogging,
      });
    }

    return result;
  } catch (error: any) {
    if (!options?.ignoreLogging && GenericDatabaseProvider.HasSqlObservers()) {
      const endHr = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
      const durationMs = Math.round((endHr - startHr) * 100) / 100;
      GenericDatabaseProvider.NotifySqlObservers({
        ts: startTs,
        durationMs,
        sql: query,
        description: options?.description,
        isMutation: !!options?.isMutation,
        parameterSummaries: SummarizeSqlParameters(parameters, false),
        error: {
          name: error?.name ? String(error.name) : 'Error',
          message: error?.message ? String(error.message) : String(error),
          code: error?.code ? String(error.code) : undefined,
        },
        sessionId: diagCtx?.sessionId,
        traceId: diagCtx?.traceId,
        spanId: diagCtx?.spanId,
        ignoreLogging: options?.ignoreLogging,
      });
    }

    // Build detailed error message with query and parameter types/lengths (never raw parameter values).
    // mssql RequestError has a precedingErrors array with the actual root-cause
    // SQL Server messages (e.g. "object already exists") that precede the
    // generic "Could not create constraint" wrapper. Always include them.
    const precedingMsgs: string =
      Array.isArray(error?.precedingErrors) && error.precedingErrors.length > 0
        ? `\n    Preceding errors: ${(error.precedingErrors as Array<{ message?: string }>)
            .map((e) => e?.message ?? String(e))
            .join(' | ')}`
        : '';
    const literalSQL = options?.literalSQL;
    const errorMessage = `Error executing SQL
    Error: ${error?.message ? error.message : error}${precedingMsgs}
    Query: ${literalSQL ?? query}
    Parameters: ${literalSQL || !parameters ? 'None' : FormatSqlParameterTypesForError(parameters)}`;

    // An error the database code raised on purpose (THROW / RAISERROR from a trigger or
    // procedure) is a business refusal written for the person whose change was refused.
    // Its text reaches them unchanged; the statement that hit it stays on the error as
    // `SQLDetail` for a caller that wants it, instead of in the message a save result shows.
    if (IsRaisedByDatabaseCode(error)) {
      error.SQLDetail = errorMessage;
      throw error;
    }

    // Preserve the original error type (ConnectionError vs RequestError) so callers
    // can structurally distinguish infrastructure failures from query-level errors.
    // Attach the detailed message while keeping the error's class identity and code.
    error.message = errorMessage;
    throw error;
  }
}


/**
 * SQL Server's save binding: the statement pieces as they run (constant variable suffix, a
 * parameter per value) plus what renders them back to the literal form.
 */
type SQLServerSaveBinding = Extract<SaveCallBinding, { kind: 'mssql-declare-exec' }> & {
  /** The inputs `setSQL` references, in `@p$<n>` order. */
  parameters: readonly SQLServerSaveParameter[];
  /** The per-record variable suffix (GenericDatabaseProvider.allocateSaveCallSuffix) the literal form uses. */
  recordSuffix: string;
};


/**
 * SQL Server implementation of the MemberJunction data provider interfaces.
 * 
 * This class provides comprehensive database functionality including:
 * - CRUD operations for entities
 * - Metadata management and caching
 * - View and query execution
 * - Transaction support
 * - SQL logging capabilities
 * - Record change tracking
 * - AI integration hooks
 * 
 * @example
 * ```typescript
 * const config = new SQLServerProviderConfigData(dataSource);
 * const provider = new SQLServerDataProvider(config);
 * await provider.Config();
 * ```
 */
/**
 * One item in the instance SQL queue: a query bound to a handle, or an action (commit, rollback,
 * abandon) on one. Discriminated so the processor never has to guess which fields are present.
 */
type SQLQueueQuery = {
  kind: 'query';
  query: string;
  parameters: any;
  context: SQLExecutionContext;
  options?: InternalSQLOptions;
  /** Bound to the ambient handle when enqueued — see the queue's doc on SQLServerDataProvider. */
  ambient: boolean;
  resolve: (value: sql.IResult<any>) => void;
  reject: (error: unknown) => void;
};
type SQLQueueAction = {
  kind: 'action';
  description: string;
  handle: sql.Transaction;
  run: () => Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
};
type SQLQueueItem = SQLQueueQuery | SQLQueueAction;

interface InternalMSSQLTransaction extends sql.Transaction {
  _activeRequest?: sql.Request | null;
  /** True once the server ended the transaction; the driver then leaves `_activeRequest` set. */
  _aborted?: boolean;
}

export class SQLServerDataProvider
  extends GenericDatabaseProvider
  implements IEntityDataProvider, IMetadataProvider, IColocatedVectorHost
{
  /**************************************************************************/
  // SQL Dialect Implementations (override abstract methods from DatabaseProviderBase)
  /**************************************************************************/

  /**
   * Returns the SQL Server dialect instance so that platform-specific tokens
   * (batch separator, quoted identifiers, etc.) are sourced from
   * `@memberjunction/sql-dialect` rather than hardcoded strings.
   */
  private static readonly _dialectInstance = new SQLServerDialect();

  protected getDialect(): SQLDialect {
    return SQLServerDataProvider._dialectInstance;
  }

  public override QuoteIdentifier(name: string): string {
    // Double embedded closing brackets so a name containing `]` cannot terminate the
    // quoting early (mirrors the PostgreSQL dialect's doubling of embedded `"`).
    return `[${name.replace(/]/g, ']]')}]`;
  }

  public override QuoteSchemaAndView(schemaName: string, objectName: string): string {
    return `${this.QuoteIdentifier(schemaName)}.${this.QuoteIdentifier(objectName)}`;
  }

  private static readonly _sqlServerUUIDPattern: RegExp =
      /^\s*(newid|newsequentialid)\s*\(\s*\)\s*$/i;

  private static readonly _sqlServerDefaultPattern: RegExp =
      /^\s*(getdate|getutcdate|sysdatetime|sysdatetimeoffset|sysutcdatetime|current_timestamp)\s*\(\s*\)\s*$/i;

  protected override get UUIDFunctionPattern(): RegExp {
    return SQLServerDataProvider._sqlServerUUIDPattern;
  }

  protected override get DBDefaultFunctionPattern(): RegExp {
    return SQLServerDataProvider._sqlServerDefaultPattern;
  }

  /** SQL Server error numbers for a duplicate key: 2627 = PRIMARY KEY / UNIQUE constraint, 2601 = unique index. */
  private static readonly DUPLICATE_KEY_ERROR_NUMBERS: ReadonlySet<number> = new Set([2627, 2601]);

  /**
   * mssql's RequestError keeps SQL Server's error `number` after executeSQLCore rewrites its
   * message. The constraint (2627) or index (2601) name is the first quoted name after
   * "constraint" / "index" in that message.
   */
  protected override UniqueKeyViolationConstraint(error: unknown): string | null {
    const driverError = error as { number?: number; message?: string } | null;
    if (!driverError || !SQLServerDataProvider.DUPLICATE_KEY_ERROR_NUMBERS.has(driverError.number ?? -1)) {
      return null;
    }
    // Read only the server's own text. executeSQLCore appends "\n    Query: <sql>" to the message,
    // and that SQL can hold record values; a server message with no English "constraint '...'"
    // (a localized install) must not make the pattern match inside it.
    const message = driverError.message ?? '';
    const queryEcho = message.indexOf('\n    Query:');
    const serverText = queryEcho >= 0 ? message.slice(0, queryEcho) : message;
    const match = /(?:constraint|index) '([^']+)'/.exec(serverText);
    return match?.[1] ?? '';
  }

  private _pool: sql.ConnectionPool;
  
  // Instance transaction properties. Nesting depth and savepoints live on
  // GenericDatabaseProvider; this handle is the mssql Transaction those
  // savepoints run against.
  private _transaction: sql.Transaction;

  // Removed _transactionRequest - creating new Request objects for each query to avoid concurrency issues
  private _fileSystemProvider: IFileSystemProvider;
  /** Saves currently running SQL. Refresh is suspended while any is in flight (a count, since saves overlap). */
  private _refreshSuspendCount: number = 0;
  /** Refresh() calls waiting for `_refreshSuspendCount` to reach zero. */
  private _refreshResumeWaiters: Array<() => void> = [];
  /** Longest an explicit Refresh() waits for in-flight saves before giving up (returning false). */
  private static readonly REFRESH_WAIT_TIMEOUT_MS = 30_000;
  private _recordDupeDetector: DuplicateRecordDetector;
  private static _needsDatetimeOffsetAdjustment: boolean = false;
  private static _datetimeOffsetTestComplete: boolean = false;
  private static _datetimeOffsetTestPromise: Promise<void> | null = null;
  /** When the last datetimeoffset probe failed (ms since epoch), or null if it hasn't failed since the last success. */
  private static _datetimeOffsetTestFailedAt: number | null = null;
  /** After a failed probe, callers use the safe default for this long before probing again. */
  private static readonly DATETIMEOFFSET_PROBE_RETRY_MS = 30_000;
  private get _needsDatetimeOffsetAdjustment(): boolean {
    return SQLServerDataProvider._needsDatetimeOffsetAdjustment;
  }
  private set _needsDatetimeOffsetAdjustment(value: boolean) {
    SQLServerDataProvider._needsDatetimeOffsetAdjustment = value;
  }
  private get _datetimeOffsetTestComplete(): boolean {
    return SQLServerDataProvider._datetimeOffsetTestComplete;
  }
  private set _datetimeOffsetTestComplete(value: boolean) {
    SQLServerDataProvider._datetimeOffsetTestComplete = value;
    if (!value) {
      SQLServerDataProvider._datetimeOffsetTestPromise = null;
      SQLServerDataProvider._datetimeOffsetTestFailedAt = null;
    }
  }
  /**
   * Per-entity base-view column order — the view's column NAMES in physical (`column_id`) order,
   * keyed by `'<schema>.<baseview>'` lowercased. Populated in {@link Config} (after metadata
   * load) from the per-pool shared cache (see {@link _viewColumnOrderCacheByPool}).
   * {@link getAllEntityColumnsSQL} declares the save-capture `@ResultTable` in this order so it
   * matches the view that the positional `INSERT INTO @ResultTable EXEC ...` is filled from —
   * authoritative for ANY view layout (CodeGen-generated, computed-column-in-the-middle, or
   * hand-maintained). A missing key (or a view column with no matching field) falls back to the
   * metadata-derived non-virtual-then-virtual order.
   */
  private _viewColumnOrderCache: Map<string, string[]> = new Map();

  /**
   * Process-wide view-column-order cache, scoped PER CONNECTION POOL and shared across provider
   * instances. MJServer creates 1–2 fresh, fully-Config()'d provider instances per GraphQL request
   * (read-write + read-only) around the same boot-time pools; without this sharing, the full
   * `sys.columns` scan in {@link loadViewColumnOrderCache} ran once or twice on EVERY request
   * (issue #3102 — ~9.6k scans/day in production vs the ~2 needed).
   *
   * Keyed by normalized database target AND login (`user@server:port[/instance]/database`) when
   * `ConnectionPool.config` exposes them — so pools opened with the same login against the SAME
   * database (per-request RW providers around the boot-time pool) share one `sys.columns` scan and
   * one cross-pool invalidation domain, while pools pointing to DIFFERENT databases, or using a
   * different login (read-only, CodeGen), stay isolated: `sys.columns` only lists objects the login
   * can see, so one login's scan must never stand in for another's. Pools without `config.user`
   * (token/integrated auth) share by target alone. Falls back to `_viewColumnOrderCacheByPool`
   * (`WeakMap`) when a pool object does not expose `config.server` + `config.database` (e.g.
   * lightweight test doubles).
   *
   * The value is the load PROMISE (not the resolved Map) so concurrent per-request Config() calls
   * de-duplicate onto a single in-flight scan. Invalidated on metadata refresh (see
   * {@link Refresh} / {@link InvalidateViewColumnOrderCache}) so view changes from
   * migrations/CodeGen are picked up across all pools targeting that database without a server restart.
   */
  private static _viewColumnOrderCacheByPool = new WeakMap<sql.ConnectionPool, Promise<Map<string, string[]>>>();
  private static readonly _viewColumnOrderCacheByDbKey = new Map<string, Promise<Map<string, string[]>>>();
  private static _resolvedViewColumnOrderByPool = new WeakMap<sql.ConnectionPool, Map<string, string[]>>();
  private static readonly _resolvedViewColumnOrderByDbKey = new Map<string, Map<string, string[]>>();
  private _mstvfCapability: SQLServerRLSMstvfCapability = NO_MSTVF_CAPABILITY;
  private static _mstvfCapabilityCacheByPool = new WeakMap<sql.ConnectionPool, Promise<SQLServerRLSMstvfCapability>>();
  private static readonly _mstvfCapabilityCacheByDbKey = new Map<string, Promise<SQLServerRLSMstvfCapability>>();
  private static _resolvedMstvfCapabilityByPool = new WeakMap<sql.ConnectionPool, SQLServerRLSMstvfCapability>();
  private static readonly _resolvedMstvfCapabilityByDbKey = new Map<string, SQLServerRLSMstvfCapability>();
  private static readonly DEFAULT_SQL_SERVER_PORT = 1433;

  private static viewColumnOrderDbKey(pool: sql.ConnectionPool): string | null {
    const cfg = (
      pool as {
        config?: {
          server?: string;
          port?: number;
          database?: string;
          user?: string;
          options?: { instanceName?: string };
        };
      } | null | undefined
    )?.config;
    if (
      typeof cfg?.server === 'string' &&
      cfg.server.trim().length > 0 &&
      typeof cfg?.database === 'string' &&
      cfg.database.trim().length > 0
    ) {
      const host = cfg.server.trim().toLowerCase();
      const port =
        typeof cfg.port === 'number' && cfg.port > 0
          ? cfg.port
          : SQLServerDataProvider.DEFAULT_SQL_SERVER_PORT;
      const instance =
        typeof cfg.options?.instanceName === 'string' && cfg.options.instanceName.trim().length > 0
          ? `/${cfg.options.instanceName.trim().toLowerCase()}`
          : '';
      const db = cfg.database.trim().toLowerCase();
      // The login is part of the identity: sys.columns only lists objects the login can see, so a
      // scan made through the read-only or CodeGen login must never be served to the read-write
      // pool (or vice versa) — a view missing from the map falls back to metadata order, the very
      // misrouting this cache exists to prevent (#3102). Pools sharing server, database AND login
      // still share one scan.
      const user = typeof cfg.user === 'string' && cfg.user.trim().length > 0 ? cfg.user.trim().toLowerCase() : '';
      return `mssql://${user}@${host}:${port}${instance}/${db}`;
    }
    return null;
  }

  // Instance SQL execution queue for serializing transaction queries
  // Non-transactional queries bypass this queue for maximum parallelism
  /**
   * How long commit/rollback wait for a request that bypassed the instance SQL queue. After that,
   * commit fails loudly and rollback cancels the request. Instance-level so a test can shorten it;
   * production leaves the default.
   */
  protected _activeRequestWaitMs = 2000;

  /**
   * How long a rollback waits for a request it cancelled. The driver closes the connection itself when
   * the server does not confirm a cancel within 5 seconds, so this is a little longer than that.
   */
  protected _cancelledRequestWaitMs = 6000;

  /**
   * The instance SQL queue: a strictly serial `concatMap` over everything that touches the ambient
   * transaction handle. Queries are one kind of item; commit and rollback are the other (`action`),
   * routed THROUGH the queue rather than around it (#4454). Because the queue is serial, every query
   * enqueued before the commit has finished when it runs, and anything enqueued after it runs after —
   * the ordering is the queue's own, with no drain loop and no polling of mssql internals.
   *
   * `ambient` marks a query that was bound to the ambient handle when it was enqueued. If that handle
   * has ended by the time the query is dequeued (a caller fired it without awaiting and then
   * committed), it is rejected with a message that names the cause instead of reaching mssql as
   * ENOTBEGUN on a finished handle. A query on an explicit handle a caller passed in — an IS-A chain
   * sharing its own transaction — is never subject to that check.
   */
  private _sqlQueue$: Subject<SQLQueueItem> | null = null;
  /**
   * Handles whose commit or rollback has run — or whose commit FAILED, which dooms them just the same.
   * The ambient check in runQueueItem consults this as well as `_transaction`, because a failed
   * commit keeps `_transaction` set for AbandonPhysicalTransaction while the next queued item is
   * already being dequeued; without the marker that item would run on the doomed handle.
   */
  private readonly _endedHandles = new WeakSet<sql.Transaction>();
  
  // Subscription for the queue processor
  private _queueSubscription: any;
  
  // Transaction state management — lazy-allocated so read-only per-request providers
  // avoid allocating RxJS Subject/BehaviorSubject instances when no transaction is opened.
  private _isTransactionActive = false;
  private _transactionState$: BehaviorSubject<boolean> | null = null;

  private ensureSqlQueue(): Subject<SQLQueueItem> {
    if (!this._sqlQueue$) {
      this._sqlQueue$ = new Subject<SQLQueueItem>();
    }
    return this._sqlQueue$;
  }

  private ensureTransactionStateSubject(): BehaviorSubject<boolean> {
    if (!this._transactionState$) {
      this._transactionState$ = new BehaviorSubject<boolean>(this._isTransactionActive);
    }
    return this._transactionState$;
  }

  private setTransactionActiveState(active: boolean): void {
    this._isTransactionActive = active;
    if (this._transactionState$) {
      this._transactionState$.next(active);
    }
  }


  /**
   * Observable that emits the current transaction state (true when active, false when not)
   * External code can subscribe to this to know when transactions start and end
   * 
   * @example
   * provider.transactionState$.subscribe(isActive => {
   *   console.log('Transaction active:', isActive);
   * });
   */
  public get TransactionState$(): Observable<boolean> {
    return this.ensureTransactionStateSubject().asObservable();
  }

  /** @deprecated Use {@link TransactionState$}. */
  public get transactionState$(): Observable<boolean> {
    return this.TransactionState$;
  }
  
  /**
   * Checks if we're currently in a transaction (at any depth)
   */
  public get InTransaction(): boolean {
    return this.TransactionDepth > 0;
  }
  
  /**
   * Checks if we're currently in a nested transaction (depth > 1)
   */
  public get InNestedTransaction(): boolean {
    return this.TransactionDepth > 1;
  }

  /** @deprecated Use {@link InTransaction}. */
  public get inTransaction(): boolean {
    return this.InTransaction;
  }

  /** @deprecated Use {@link InNestedTransaction}. */
  public get inNestedTransaction(): boolean {
    return this.InNestedTransaction;
  }
  
  /**
   * Gets whether a transaction is currently active
   */
  public get IsTransactionActive(): boolean {
    // Always return instance-level state
    // Request-specific state should be accessed via getTransactionContext
    return this._isTransactionActive;
  }

  /** @deprecated Use {@link IsTransactionActive}. */
  public get isTransactionActive(): boolean {
    return this.IsTransactionActive;
  }

  /**
   * Gets the current configuration data for this provider instance
   */
  public get ConfigData(): SQLServerProviderConfigData {
    return <SQLServerProviderConfigData>super.ConfigData;
  }

  /**
   * Share this instance's pool + metadata; own transaction stack.
   * Used by mj sync push parallelism (MJAPI per-request pattern).
   */
  public override async CreateIndependentInstance(): Promise<SQLServerDataProvider> {
    const child = new SQLServerDataProvider();
    const parent = this.ConfigData;
    const cfg = new SQLServerProviderConfigData(
      this._pool,
      parent.MJCoreSchemaName,
      0,
      parent.IncludeSchemas,
      parent.ExcludeSchemas,
      false,
    );
    cfg.ConcurrencyCheck = this.ConcurrencyCheck;
    cfg.DeltaUpdates = this.DeltaUpdates;
    cfg.LoadQueryMetadata = this.LoadsQueryMetadata;
    child.CopyRLSSessionStampingConfigFrom(this);
    await child.Config(cfg, this);
    return child;
  }

  /**
   * Configures the SQL Server data provider with connection settings and initializes the connection pool
   * 
   * @param configData - Configuration data including connection string and options
   * @returns Promise<boolean> - True if configuration succeeded
   */
  /**
   * Returns `true` when global metadata, `LocalCacheManager`, and `pool`'s view-column-order
   * cache are all warm in memory so {@link ConfigureFromGlobalSync} will succeed without I/O.
   */
  public static CanConfigureFromGlobalSync(pool: sql.ConnectionPool | null | undefined): boolean {
    if (!pool || !Metadata.Provider || !LocalCacheManager.Instance.IsInitialized) { // global-provider-ok: fast-path readiness check for global metadata
      return false;
    }
    const dbKey = SQLServerDataProvider.viewColumnOrderDbKey(pool);
    const resolvedCache = dbKey !== null
      ? SQLServerDataProvider._resolvedViewColumnOrderByDbKey.get(dbKey)
      : SQLServerDataProvider._resolvedViewColumnOrderByPool.get(pool);
    return resolvedCache !== undefined;
  }

  /**
   * Synchronously configures a per-request `SQLServerDataProvider` when global metadata and this
   * pool's view-column-order cache are already warm in memory. Returns `false` if any dependency
   * is not yet warm, allowing callers to fall back to async {@link Config}.
   */
  public ConfigureFromGlobalSync(configData: SQLServerProviderConfigData): boolean {
    const pool = configData.ConnectionPool;
    if (!pool) {
      return false;
    }
    const dbKey = SQLServerDataProvider.viewColumnOrderDbKey(pool);
    const resolvedCache = dbKey !== null
      ? SQLServerDataProvider._resolvedViewColumnOrderByDbKey.get(dbKey)
      : SQLServerDataProvider._resolvedViewColumnOrderByPool.get(pool);
    if (!resolvedCache) {
      return false;
    }
    this._pool = pool;
    this.BindVerificationPool(pool);
    if (!this.ConfigureFromGlobalMetadataSync(configData)) {
      return false;
    }
    this._viewColumnOrderCache = resolvedCache;
    const mstvfDbKey = dbKey !== null ? `${dbKey}#${(configData.MJCoreSchemaName || '__mj').trim().toLowerCase()}` : null;
    const resolvedMstvf = mstvfDbKey !== null
      ? SQLServerDataProvider._resolvedMstvfCapabilityByDbKey.get(mstvfDbKey)
      : SQLServerDataProvider._resolvedMstvfCapabilityByPool.get(pool);
    // Inherit native RLS session-stamping configuration from the process-wide global provider so
    // per-request GraphQL providers never silently run unstamped on the same shared pool.
    const globalProvider = Metadata.Provider; // global-provider-ok: ConfigureFromGlobalSync clones global provider configuration without extra I/O
    if (globalProvider instanceof GenericDatabaseProvider) {
      this.CopyRLSSessionStampingConfigFrom(globalProvider);
      this.ReusePoolVerificationFrom(globalProvider);
    }
    this._mstvfCapability = resolvedMstvf ?? (globalProvider instanceof SQLServerDataProvider ? globalProvider._mstvfCapability : NO_MSTVF_CAPABILITY);
    return true;
  }

  public override get RLSStampAttachment(): RLSStampAttachment {
    return 'same-batch';
  }

  public override get MaxRLSSessionValueLength(): number | null {
    return MAX_SQLSERVER_SESSION_CONTEXT_CHARS;
  }

  public override ClassifyStatementForRLSStamp(sqlText: string): RLSStatementClassification {
    if (IsSQLServerTransactionControlSQL(sqlText)) {
      return 'tx-control';
    }
    if (IsSQLServerBatchFirstDDL(sqlText)) {
      return 'non-wrappable-ddl';
    }
    return 'normal';
  }

  public override BuildRLSSessionStampSQL(stamp: RLSSessionStamp, _scope: RLSStampScope): RLSStampSQLParts {
    return BuildSQLServerSessionStampPrefix(stamp);
  }

  public override BuildUserAuditSessionStampSQL(userId: string | null, scope: RLSStampScope): RLSStampSQLParts {
    return BuildSQLServerUserAuditStampPrefix(userId, scope === 'statement');
  }

  /**
   * Canonical SQL Server live RLS catalog & login-exemption introspection routine shared by
   * `SQLServerDataProvider.IntrospectLiveRLSEnforcementState`, CodeGen reconciliation, and CLI
   * preflight guards (single source of truth for SQL Server catalog queries).
   */
  public static async IntrospectLiveRLSEnforcementStateWithRunner(
    queryRunner: RLSIntrospectionQueryRunner,
    bypassRoleName: string = 'mj_rls_bypass',
    coreSchemaName: string = '__mj',
    options?: RLSLiveIntrospectionOptions
  ): Promise<RLSLiveEnforcementState> {
    const escapedRole = bypassRoleName.replace(/'/g, "''");
    const escapedSchema = coreSchemaName.replace(/'/g, "''");
    const policyHashes = new Map<string, string | null>();
    const viewHashes = new Map<string, string | null>();
    const indexSigs = new Set<string>();
    const integrityViolations = new Map<string, string[]>();

    const addIntegrityViolation = (tableKey: string, message: string): void => {
      let list = integrityViolations.get(tableKey);
      if (!list) {
        list = [];
        integrityViolations.set(tableKey, list);
      }
      if (!list.includes(message)) {
        list.push(message);
      }
    };

    const loginRows = await queryRunner<{
      current_user_name?: string;
      is_exempt?: number;
      is_db_owner?: number;
      is_sysadmin?: number;
      has_db_view_def?: number;
      can_view_def?: number;
      active_policy_count?: number;
    }>(
      `SELECT
          USER_NAME() AS current_user_name,
          CASE WHEN IS_MEMBER(N'${escapedRole}') = 1 THEN 1 ELSE 0 END AS is_exempt,
          CASE WHEN IS_MEMBER(N'db_owner') = 1 THEN 1 ELSE 0 END AS is_db_owner,
          CASE WHEN ISNULL(IS_SRVROLEMEMBER(N'sysadmin'), 0) = 1 THEN 1 ELSE 0 END AS is_sysadmin,
          ISNULL(HAS_PERMS_BY_NAME(DB_NAME(), N'DATABASE', N'VIEW DEFINITION'), 0) AS has_db_view_def,
          CASE
            WHEN IS_MEMBER(N'db_owner') = 1
              OR ISNULL(IS_SRVROLEMEMBER(N'sysadmin'), 0) = 1
              OR ISNULL(HAS_PERMS_BY_NAME(DB_NAME(), N'DATABASE', N'VIEW DEFINITION'), 0) = 1
              THEN 1
            ELSE ISNULL(HAS_PERMS_BY_NAME(N'${escapedSchema}', N'SCHEMA', N'VIEW DEFINITION'), 0)
          END AS can_view_def,
          (SELECT COUNT(*) FROM sys.security_policies WHERE name LIKE N'sp_rls_%' AND is_enabled = 1) AS active_policy_count`
    );
    const loginName = loginRows?.[0]?.current_user_name ?? 'unknown';
    const loginExempt = Number(loginRows?.[0]?.is_exempt ?? 0) === 1;
    const isDbOwner = Number(loginRows?.[0]?.is_db_owner ?? 0) === 1 || loginName.toLowerCase() === 'dbo';
    const isSysadmin = Number(loginRows?.[0]?.is_sysadmin ?? 0) === 1;
    const hasDatabaseViewDef = Number(loginRows?.[0]?.has_db_view_def ?? 0) === 1;
    const hasElevatedDDLPrivilege = isDbOwner || isSysadmin;
    const elevatedDDLPrivilegeReason = hasElevatedDDLPrivilege
      ? isSysadmin && isDbOwner
        ? "SQL Server 'sysadmin' server role and 'db_owner'/'dbo' database ownership"
        : isSysadmin
          ? "SQL Server 'sysadmin' server role"
          : "SQL Server 'db_owner'/'dbo' database ownership"
      : undefined;
    const canViewDef = hasElevatedDDLPrivilege || hasDatabaseViewDef || Number(loginRows?.[0]?.can_view_def ?? 1) === 1;
    const activePolicyCount = Number(loginRows?.[0]?.active_policy_count ?? 0);
    const unreadableSchemas: string[] = [];
    if (!canViewDef) {
      unreadableSchemas.push(coreSchemaName);
    }
    const extraTargetSchemas = [
      ...new Set(
        (options?.TargetSchemas ?? [])
          .map((s) => s.trim())
          .filter((s) => s.length > 0 && s.toLowerCase() !== coreSchemaName.toLowerCase())
      ),
    ];
    if (extraTargetSchemas.length > 0 && !hasElevatedDDLPrivilege && !hasDatabaseViewDef) {
      const valuesClause = extraTargetSchemas.map((s) => `(N'${s.replace(/'/g, "''")}')`).join(', ');
      const extraVisRows = await queryRunner<{ schema_name?: string; can_view_def?: number }>(
        `SELECT v.schema_name,
                ISNULL(HAS_PERMS_BY_NAME(v.schema_name, N'SCHEMA', N'VIEW DEFINITION'), 0) AS can_view_def
         FROM (VALUES ${valuesClause}) AS v(schema_name)`
      );
      for (const row of extraVisRows ?? []) {
        if (row.schema_name && Number(row.can_view_def ?? 1) !== 1) {
          unreadableSchemas.push(row.schema_name);
        }
      }
    }

    const polRows = await queryRunner<{
      schema_name: string;
      table_name: string;
      policy_name?: string;
      is_enabled?: number | boolean;
      is_schema_bound?: number | boolean;
      fn_definition: string | null;
      stored_digest?: string | null;
      live_digest?: string | null;
    }>(
      `DECLARE @rls_funcs TABLE (
          schema_id INT NOT NULL,
          name NVARCHAR(128) COLLATE DATABASE_DEFAULT NOT NULL,
          definition NVARCHAR(MAX) COLLATE DATABASE_DEFAULT NULL
      );
      INSERT INTO @rls_funcs (schema_id, name, definition)
      SELECT o.schema_id, o.name, m.definition
      FROM sys.objects o
      INNER JOIN sys.sql_modules m ON m.object_id = o.object_id
      WHERE o.name LIKE N'fn[_]rls[_]%';

      ;WITH target_policies AS (
          SELECT DISTINCT
              sp.object_id,
              sp.schema_id,
              sp.name AS policy_name,
              sp.is_enabled,
              sp.is_schema_bound,
              t.object_id AS table_object_id,
              t.name AS table_name,
              s.schema_id AS table_schema_id,
              s.name AS schema_name
          FROM sys.security_policies sp
          INNER JOIN sys.security_predicates pred ON pred.object_id = sp.object_id
          INNER JOIN sys.tables t ON t.object_id = pred.target_object_id
          INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
          WHERE sp.name LIKE N'sp[_]rls[_]%'
      )
      SELECT
          tp.schema_name,
          tp.table_name,
          tp.policy_name,
          tp.is_enabled,
          tp.is_schema_bound,
          COALESCE(
              (SELECT TOP 1 f.definition
               FROM @rls_funcs f
               WHERE f.schema_id = tp.table_schema_id
                 AND f.name = N'fn_rls_' + tp.table_name + N'_read'),
              (SELECT TOP 1 f.definition
               FROM @rls_funcs f
               WHERE f.schema_id = tp.table_schema_id
                 AND f.name IN (
                     N'fn_rls_' + tp.table_name + N'_read',
                     N'fn_rls_' + tp.table_name + N'_create',
                     N'fn_rls_' + tp.table_name + N'_update',
                     N'fn_rls_' + tp.table_name + N'_delete'
                 )
               ORDER BY f.name)
          ) AS fn_definition,
          CAST(ep.value AS NVARCHAR(64)) AS stored_digest,
          LOWER(CONVERT(VARCHAR(64), HASHBYTES('SHA2_256', ISNULL(
              CAST(tp.is_enabled AS NVARCHAR(10)) + N'|' + CAST(tp.is_schema_bound AS NVARCHAR(10)) + N'|' +
              ISNULL((
                  SELECT STRING_AGG(CAST(p2.predicate_type_desc COLLATE DATABASE_DEFAULT + N':' + ISNULL(p2.operation_desc COLLATE DATABASE_DEFAULT, N'') + N':' + p2.predicate_definition COLLATE DATABASE_DEFAULT AS NVARCHAR(MAX)), N'|')
                         WITHIN GROUP (ORDER BY p2.predicate_type_desc COLLATE DATABASE_DEFAULT, p2.operation_desc COLLATE DATABASE_DEFAULT, p2.predicate_definition COLLATE DATABASE_DEFAULT)
                  FROM sys.security_predicates p2
                  WHERE p2.object_id = tp.object_id
              ), N'') + N'|' +
              ISNULL((
                  SELECT STRING_AGG(CAST(f2.name COLLATE DATABASE_DEFAULT + N'=' + ISNULL(f2.definition COLLATE DATABASE_DEFAULT, N'') AS NVARCHAR(MAX)), N'|')
                         WITHIN GROUP (ORDER BY f2.name COLLATE DATABASE_DEFAULT)
                  FROM @rls_funcs f2
                  WHERE f2.schema_id = tp.schema_id
                    AND (
                        f2.name IN (
                            N'fn_rls_' + tp.table_name + N'_read',
                            N'fn_rls_' + tp.table_name + N'_create',
                            N'fn_rls_' + tp.table_name + N'_update',
                            N'fn_rls_' + tp.table_name + N'_delete'
                        )
                        OR (
                            LEFT(f2.name, LEN(N'fn_rls_h_' + tp.table_name + N'_')) = N'fn_rls_h_' + tp.table_name + N'_'
                            AND (
                                SUBSTRING(f2.name, LEN(N'fn_rls_h_' + tp.table_name + N'_') + 1, 5) = N'read_'
                                OR SUBSTRING(f2.name, LEN(N'fn_rls_h_' + tp.table_name + N'_') + 1, 7) IN (N'create_', N'update_', N'delete_')
                            )
                        )
                    )
              ), N''),
              N''
          )), 2)) AS live_digest
      FROM target_policies tp
      LEFT JOIN sys.extended_properties ep
          ON ep.class = 1 AND ep.major_id = tp.table_object_id AND ep.minor_id = 0 AND ep.name = N'MJ_RLS_IntegrityDigest'`
    );
    for (const row of polRows ?? []) {
      const key = `${row.schema_name.toLowerCase()}.${row.table_name.toLowerCase()}`;
      const hash = ExtractRLSRuleHashFromSQL(row.fn_definition);
      if (!policyHashes.has(key) || (policyHashes.get(key) === null && hash !== null)) {
        policyHashes.set(key, hash);
      }
      if (row.is_enabled === 0 || row.is_enabled === false) {
        addIntegrityViolation(key, `Security policy '${row.policy_name ?? 'sp_rls_*'}' on ${key} is disabled (is_enabled = 0)`);
      }
      if (row.is_schema_bound === 0 || row.is_schema_bound === false) {
        addIntegrityViolation(key, `Security policy '${row.policy_name ?? 'sp_rls_*'}' on ${key} does not have SCHEMABINDING enabled`);
      }
      if (row.live_digest !== undefined) {
        const stored = (row.stored_digest ?? '').trim().toLowerCase();
        const live = (row.live_digest ?? '').trim().toLowerCase();
        if (!stored) {
          addIntegrityViolation(key, `Security policy '${row.policy_name ?? 'sp_rls_*'}' on ${key} is missing MJ_RLS_IntegrityDigest`);
        } else if (live && stored !== live) {
          addIntegrityViolation(
            key,
            `Security policy '${row.policy_name ?? 'sp_rls_*'}' on ${key} predicates or TVF definitions drifted from compiled digest`
          );
        }
      }
    }

    // Flag any unexpected non-MJ security policy attached to an MJ-protected table.
    if (policyHashes.size > 0) {
      const foreignRows = await queryRunner<{
        schema_name: string;
        table_name: string;
        policy_name: string;
      }>(
        `SELECT DISTINCT
            s.name AS schema_name,
            t.name AS table_name,
            sp.name AS policy_name
         FROM sys.security_policies sp
         INNER JOIN sys.security_predicates pred ON pred.object_id = sp.object_id
         INNER JOIN sys.tables t ON t.object_id = pred.target_object_id
         INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
         WHERE sp.name NOT LIKE N'sp_rls_%'
           AND EXISTS (
               SELECT 1
               FROM sys.security_policies mj_sp
               INNER JOIN sys.security_predicates mj_pred ON mj_pred.object_id = mj_sp.object_id
               WHERE mj_sp.name LIKE N'sp_rls_%' AND mj_pred.target_object_id = t.object_id
           )`
      );
      for (const row of foreignRows ?? []) {
        const key = `${row.schema_name.toLowerCase()}.${row.table_name.toLowerCase()}`;
        addIntegrityViolation(key, `Unexpected non-MJ security policy '${row.policy_name}' attached to ${key}`);
      }
    }

    const viewRows = await queryRunner<{
      schema_name: string;
      view_name: string;
      view_definition: string | null;
    }>(
      `SELECT
          s.name AS schema_name,
          v.name AS view_name,
          m.definition AS view_definition
       FROM sys.views v
       INNER JOIN sys.schemas s ON s.schema_id = v.schema_id
       LEFT JOIN sys.sql_modules m ON m.object_id = v.object_id
       WHERE EXISTS (
           SELECT 1 FROM sys.views u
           WHERE u.schema_id = v.schema_id
             AND u.name = v.name + N'_Unfiltered'
       )`
    );
    for (const row of viewRows ?? []) {
      const key = `${row.schema_name.toLowerCase()}.${row.view_name.toLowerCase()}`;
      viewHashes.set(key, ExtractRLSRuleHashFromSQL(row.view_definition));
    }

    if (options?.IncludeIndexSignatures) {
      const idxRows = await queryRunner<{
        schema_name: string;
        table_name: string;
        cols: string | null;
      }>(
        `SELECT
            s.name AS schema_name,
            t.name AS table_name,
            STRING_AGG(c.name, ',') WITHIN GROUP (ORDER BY ic.key_ordinal) AS cols
         FROM sys.indexes i
         INNER JOIN sys.tables t ON t.object_id = i.object_id
         INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
         INNER JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0 AND ic.key_ordinal > 0
         INNER JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
         WHERE i.name IS NOT NULL
         GROUP BY s.name, t.name, i.index_id`
      );
      for (const row of idxRows ?? []) {
        if (row.cols) {
          indexSigs.add(`${row.schema_name.toLowerCase()}.${row.table_name.toLowerCase()}:${row.cols.toLowerCase()}`);
        }
      }
    }

    const catalogWarning =
      unreadableSchemas.length > 0
        ? `SQL Server login '${loginName}' lacks VIEW DEFINITION on schema(s) ${unreadableSchemas.map((s) => `[${s}]`).join(', ')}; grant ${unreadableSchemas.map((s) => `\`GRANT VIEW DEFINITION ON SCHEMA::[${s}] TO [${loginName}]\``).join(' and ')} so RLS parity and rule-hash drift checks can inspect sys.security_policies.`
        : undefined;

    const grantBypassHint =
      loginName.toLowerCase() === 'dbo'
        ? `On SQL Server, 'dbo' (including 'sa' and db_owner logins mapped to dbo) is NOT a member of user-defined roles and cannot be added to [${bypassRoleName}]; create a dedicated non-dbo CodeGen/migration database user, grant it DDL/DML permissions, and run ALTER ROLE [${bypassRoleName}] ADD MEMBER [<user>].`
        : `Run ALTER ROLE [${bypassRoleName}] ADD MEMBER [${loginName}].`;

    return {
      LoginName: loginName,
      LoginExempt: loginExempt,
      ActivePolicyCount: Math.max(activePolicyCount, policyHashes.size),
      PolicyHashes: policyHashes,
      ViewHashes: viewHashes,
      ExistingIndexSignatures: indexSigs,
      IntegrityViolationsByTable: integrityViolations,
      GrantBypassHint: grantBypassHint,
      HasElevatedDDLPrivilege: hasElevatedDDLPrivilege,
      ...(elevatedDDLPrivilegeReason ? { ElevatedDDLPrivilegeReason: elevatedDDLPrivilegeReason } : {}),
      ...(catalogWarning ? { CatalogWarning: catalogWarning } : {}),
      ...(unreadableSchemas.length > 0 ? { UnreadableSchemas: unreadableSchemas.map((s) => s.toLowerCase()) } : {}),
    };
  }

  /**
   * What each declared query relation reads directly, from `sys.sql_expression_dependencies`, for
   * the saved-query relation gate (#7624). See {@link BuildSQLServerDeclaredRelationReferencesSQL}
   * for which relations count as readable.
   */
  protected override async LoadDeclaredRelationReferences(
    relations: readonly DeclaredQueryRelation[]
  ): Promise<Map<string, DeclaredRelationReference[]>> {
    const rows = (await this.ExecuteSQL(
      BuildSQLServerDeclaredRelationReferencesSQL(relations),
      undefined,
      MarkInternalRLSSessionStampSkip({ description: 'read what declared query relations read', ignoreLogging: true }, 'clear-only'),
      this.CurrentUser
    )) as DeclaredRelationReferenceRow[] | undefined;
    return ParseDeclaredRelationReferenceRows(rows ?? []);
  }

  protected override async LoadRLSViewGraph(): Promise<import('@memberjunction/generic-database-provider').RLSViewGraphRawData | null> {
    const rows = (await this.ExecuteSQL(
      BuildSQLServerRLSViewGraphSQL(),
      undefined,
      MarkInternalRLSSessionStampSkip({ description: 'load RLS view dependency graph', ignoreLogging: true }, 'clear-only'),
      this.CurrentUser
    )) as Array<{
      CatalogStamp?: string;
      EdgesJson?: string;
      PoliciesJson?: string;
      AnnotationsJson?: string;
      ReadableSchemasJson?: string;
      UnreadablePolicySchemasJson?: string;
    }> | undefined;
    const row = rows?.[0];
    if (!row || !row.CatalogStamp) {
      return null;
    }
    const readableSchemasRaw = row.ReadableSchemasJson
      ? (JSON.parse(row.ReadableSchemasJson) as Array<{ SchemaName?: string }>)
      : [];
    const unreadablePolicySchemasRaw = row.UnreadablePolicySchemasJson
      ? (JSON.parse(row.UnreadablePolicySchemasJson) as Array<{ SchemaName?: string }>)
      : [];
    return {
      Platform: 'sqlserver',
      CatalogStamp: String(row.CatalogStamp),
      Edges: row.EdgesJson ? JSON.parse(row.EdgesJson) : [],
      Policies: row.PoliciesJson ? JSON.parse(row.PoliciesJson) : [],
      Annotations: row.AnnotationsJson ? JSON.parse(row.AnnotationsJson) : [],
      ReadableSchemas: readableSchemasRaw
        .map(s => s.SchemaName)
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0),
      UnreadablePolicySchemas: unreadablePolicySchemasRaw
        .map(s => s.SchemaName)
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0),
    };
  }

  protected override async LoadRLSCatalogStamp(): Promise<string | null> {
    const rows = (await this.ExecuteSQL(
      BuildSQLServerRLSCatalogStampSQL(),
      undefined,
      MarkInternalRLSSessionStampSkip({ description: 'probe RLS view catalog stamp', ignoreLogging: true }, 'clear-only'),
      this.CurrentUser
    )) as Array<{ CatalogStamp?: string }> | undefined;
    return rows?.[0]?.CatalogStamp ? String(rows[0].CatalogStamp) : null;
  }

  public override async IntrospectLiveRLSEnforcementState(
    bypassRoleName: string = 'mj_rls_bypass',
    options?: RLSLiveIntrospectionOptions
  ): Promise<RLSLiveEnforcementState> {
    return SQLServerDataProvider.IntrospectLiveRLSEnforcementStateWithRunner(
      async <T extends Record<string, unknown>>(sql: string): Promise<T[]> => {
        const rows = (await this.ExecuteSQL(
          sql,
          undefined,
          MarkInternalRLSSessionStampSkip({ description: 'RLS live catalog introspection', ignoreLogging: true }, 'clear-only'),
          this.CurrentUser
        )) as T[] | undefined;
        return rows ?? [];
      },
      bypassRoleName,
      this.MJCoreSchemaName,
      options
    );
  }

  public async Config(configData: SQLServerProviderConfigData, providerToUse?: IMetadataProvider): Promise<boolean> {
    try {
      this.BindVerificationPool(configData.ConnectionPool);
      this._pool = configData.ConnectionPool; // Now expects a ConnectionPool instead of DataSource

      // Also runs at module load (end of file); kept here so a host that cleared the store
      // between load and setup is covered.
      registerPoolQueryExecutorIfMissing();

      const configured = await super.Config(configData, providerToUse); // now parent class can do it's config
      if (configured) {
        if (configData.RLSEnforcementRolloutConfig) {
          this.ConfigureRLSEnforcementRollout(configData.RLSEnforcementRolloutConfig);
        } else if (providerToUse instanceof GenericDatabaseProvider) {
          this.CopyRLSSessionStampingConfigFrom(providerToUse);
          this.ReusePoolVerificationFrom(providerToUse);
        } else {
          const globalProvider = Metadata.Provider; // global-provider-ok: secondary provider inherits process-wide RLS session-stamping configuration when configData omits RLSEnforcementRolloutConfig
          if (globalProvider instanceof GenericDatabaseProvider && globalProvider !== this) {
            this.CopyRLSSessionStampingConfigFrom(globalProvider);
            this.ReusePoolVerificationFrom(globalProvider);
          }
        }
      }
      // After metadata is loaded, capture each base view's REAL column order so the save-capture
      // @ResultTable is declared to match it (see _viewColumnOrderCache + getAllEntityColumnsSQL).
      if (configured) {
        await Promise.all([
          this.loadViewColumnOrderCache(),
          this.loadMstvfCapabilityCache(),
        ]);
      }
      return configured;
    } catch (e) {
      LogError(e);
      throw e;
    }
  }

  /**
   * Resolves this instance's view-column-order cache from the per-pool shared cache, scanning
   * `sys.columns` only when this pool has no (valid) entry yet. Used by
   * {@link getAllEntityColumnsSQL} to declare the save-capture `@ResultTable` in the view's actual
   * physical order — the order SQL Server uses when it fills the table via the positional
   * `INSERT INTO @ResultTable EXEC <sp>` (the sp ends in `SELECT * FROM <BaseView>`).
   *
   * Concurrency: the shared entry is the scan PROMISE, so simultaneous per-request Config() calls
   * against the same pool share one in-flight scan. Best-effort: a failed scan leaves this
   * instance's cache empty (getAllEntityColumnsSQL falls back to the metadata-derived order) and
   * removes the shared entry so the next Config() retries instead of pinning the failure.
   */
  private async loadViewColumnOrderCache(): Promise<void> {
    const pool = this._pool;
    const dbKey = SQLServerDataProvider.viewColumnOrderDbKey(pool);
    let scanPromise =
      dbKey !== null
        ? SQLServerDataProvider._viewColumnOrderCacheByDbKey.get(dbKey)
        : SQLServerDataProvider._viewColumnOrderCacheByPool.get(pool);
    if (!scanPromise) {
      scanPromise = this.scanViewColumnOrder();
      if (dbKey !== null) {
        SQLServerDataProvider._viewColumnOrderCacheByDbKey.set(dbKey, scanPromise);
      } else {
        SQLServerDataProvider._viewColumnOrderCacheByPool.set(pool, scanPromise);
      }
    }
    try {
      const resolved = await scanPromise;
      this._viewColumnOrderCache = resolved;
      if (dbKey !== null) {
        if (SQLServerDataProvider._viewColumnOrderCacheByDbKey.get(dbKey) === scanPromise) {
          SQLServerDataProvider._resolvedViewColumnOrderByDbKey.set(dbKey, resolved);
        }
      } else if (SQLServerDataProvider._viewColumnOrderCacheByPool.get(pool) === scanPromise) {
        SQLServerDataProvider._resolvedViewColumnOrderByPool.set(pool, resolved);
      }
    } catch (e) {
      // best-effort: an empty cache makes getAllEntityColumnsSQL fall back to the metadata-derived order.
      // Drop the shared entry (only if it's still OUR failed promise) so a later Config() can retry.
      if (dbKey !== null) {
        if (SQLServerDataProvider._viewColumnOrderCacheByDbKey.get(dbKey) === scanPromise) {
          SQLServerDataProvider._viewColumnOrderCacheByDbKey.delete(dbKey);
        }
      } else if (SQLServerDataProvider._viewColumnOrderCacheByPool.get(pool) === scanPromise) {
        SQLServerDataProvider._viewColumnOrderCacheByPool.delete(pool);
      }
      this._viewColumnOrderCache = new Map();
      LogStatus(`SQLServerDataProvider: view column-order prefetch failed; save-capture will use metadata order. ${e}`);
    }
  }

  /**
   * Runs the actual `sys.columns` scan — every view's column names in `column_id` order, keyed by
   * `'<schema>.<view>'` lowercased. One query for the whole database; called at most once per
   * connection pool per process (plus once per metadata refresh) via the shared per-pool cache.
   */
  private async scanViewColumnOrder(): Promise<Map<string, string[]>> {
    const viewOrderSQL = `SELECT s.name AS SchemaName, o.name AS ViewName, c.name AS ColumnName
                 FROM sys.columns c
                   INNER JOIN sys.objects o ON c.object_id = o.object_id
                   INNER JOIN sys.schemas s ON o.schema_id = s.schema_id
                 WHERE o.type = 'V'
                 ORDER BY s.name, o.name, c.column_id`;
    const rows: Array<{ SchemaName: string; ViewName: string; ColumnName: string }> = await this.ExecuteSQL(
      viewOrderSQL,
      null,
      MarkInternalRLSSessionStampSkip(
        {
          ignoreLogging: true,
          description: 'load view column order for save-capture @ResultTable alignment',
        },
        'clear-only'
      )
    );
    const cache = new Map<string, string[]>();
    for (const r of rows ?? []) {
      const key = `${r.SchemaName}.${r.ViewName}`.toLowerCase();
      let cols = cache.get(key);
      if (!cols) {
        cols = [];
        cache.set(key, cols);
      }
      cols.push(r.ColumnName);
    }
    LogStatusEx({
      message: `SQLServerDataProvider: cached column order for ${cache.size} view(s) (save-capture @ResultTable alignment)`,
      verboseOnly: true,
    });
    return cache;
  }

  /**
   * Invalidates the shared view-column-order cache for a connection pool, so the next Config()
   * against that pool re-reads `sys.columns`. Call after out-of-band DDL that creates or alters
   * views (migrations, direct SQL) when a metadata {@link Refresh} isn't also being performed —
   * Refresh() invalidates automatically.
   */
  public static InvalidateViewColumnOrderCache(pool: sql.ConnectionPool): void {
    SQLServerDataProvider._viewColumnOrderCacheByPool.delete(pool);
    SQLServerDataProvider._resolvedViewColumnOrderByPool.delete(pool);
    SQLServerDataProvider._mstvfCapabilityCacheByPool.delete(pool);
    SQLServerDataProvider._resolvedMstvfCapabilityByPool.delete(pool);
    const dbKey = SQLServerDataProvider.viewColumnOrderDbKey(pool);
    if (dbKey !== null) {
      SQLServerDataProvider._viewColumnOrderCacheByDbKey.delete(dbKey);
      SQLServerDataProvider._resolvedViewColumnOrderByDbKey.delete(dbKey);
      const prefix = `${dbKey}#`;
      for (const k of Array.from(SQLServerDataProvider._mstvfCapabilityCacheByDbKey.keys())) {
        if (k.startsWith(prefix)) {
          SQLServerDataProvider._mstvfCapabilityCacheByDbKey.delete(k);
        }
      }
      for (const k of Array.from(SQLServerDataProvider._resolvedMstvfCapabilityByDbKey.keys())) {
        if (k.startsWith(prefix)) {
          SQLServerDataProvider._resolvedMstvfCapabilityByDbKey.delete(k);
        }
      }
    }
  }

  /**
   * Probes once per pool/login/schema whether `fn_mj_rls_user_effective_principals` exists,
   * whether the current login can `SELECT` from it, and whether it holds `mj_rls_bypass` or
   * `db_owner` (so app-layer RoleRLS filters can collapse `vwUserEffectivePrincipals` into one
   * pre-materialized `@out` table seek). Best-effort: fails closed to `NO_MSTVF_CAPABILITY`.
   */
  private async loadMstvfCapabilityCache(): Promise<void> {
    const pool = this._pool;
    const baseDbKey = SQLServerDataProvider.viewColumnOrderDbKey(pool);
    const coreSchema = this.ConfigData?.MJCoreSchemaName?.trim() || '__mj';
    const mstvfDbKey = baseDbKey !== null ? `${baseDbKey}#${coreSchema.toLowerCase()}` : null;
    let probePromise = mstvfDbKey !== null
      ? SQLServerDataProvider._mstvfCapabilityCacheByDbKey.get(mstvfDbKey)
      : SQLServerDataProvider._mstvfCapabilityCacheByPool.get(pool);
    if (!probePromise) {
      probePromise = this.probeMstvfCapability(coreSchema);
      if (mstvfDbKey !== null) {
        SQLServerDataProvider._mstvfCapabilityCacheByDbKey.set(mstvfDbKey, probePromise);
      } else {
        SQLServerDataProvider._mstvfCapabilityCacheByPool.set(pool, probePromise);
      }
    }
    try {
      const resolved = await probePromise;
      this._mstvfCapability = resolved;
      if (mstvfDbKey !== null) {
        if (SQLServerDataProvider._mstvfCapabilityCacheByDbKey.get(mstvfDbKey) === probePromise) {
          SQLServerDataProvider._resolvedMstvfCapabilityByDbKey.set(mstvfDbKey, resolved);
        }
      } else if (SQLServerDataProvider._mstvfCapabilityCacheByPool.get(pool) === probePromise) {
        SQLServerDataProvider._resolvedMstvfCapabilityByPool.set(pool, resolved);
      }
    } catch {
      if (mstvfDbKey !== null) {
        if (SQLServerDataProvider._mstvfCapabilityCacheByDbKey.get(mstvfDbKey) === probePromise) {
          SQLServerDataProvider._mstvfCapabilityCacheByDbKey.delete(mstvfDbKey);
        }
      } else if (SQLServerDataProvider._mstvfCapabilityCacheByPool.get(pool) === probePromise) {
        SQLServerDataProvider._mstvfCapabilityCacheByPool.delete(pool);
      }
      this._mstvfCapability = NO_MSTVF_CAPABILITY;
    }
  }

  private async probeMstvfCapability(coreSchema: string): Promise<SQLServerRLSMstvfCapability> {
    const qualifiedMSTVF = EscapeSQLString(`${this.QuoteIdentifier(coreSchema)}.${this.QuoteIdentifier(SQLSERVER_MSTVF_NAME)}`);
    const sqlText = `SELECT
        CASE WHEN OBJECT_ID(N'${qualifiedMSTVF}', N'TF') IS NOT NULL
                  AND HAS_PERMS_BY_NAME(N'${qualifiedMSTVF}', N'OBJECT', N'SELECT') = 1
                  AND (IS_MEMBER(N'mj_rls_bypass') = 1 OR IS_MEMBER(N'db_owner') = 1)
             THEN 1 ELSE 0 END AS [CanBypassOrOwner],
        CASE WHEN OBJECT_ID(N'${qualifiedMSTVF}', N'TF') IS NOT NULL
                  AND HAS_PERMS_BY_NAME(N'${qualifiedMSTVF}', N'OBJECT', N'SELECT') = 1
             THEN 1 ELSE 0 END AS [HasSelect]`;
    const rows = (await this.ExecuteSQL(
      sqlText,
      null,
      MarkInternalRLSSessionStampSkip(
        {
          ignoreLogging: true,
          description: 'probe compile-barrier effective-principals MSTVF capability',
        },
        'clear-only'
      )
    )) as Array<{ CanBypassOrOwner?: number | boolean; HasSelect?: number | boolean }> | undefined;
    const row = rows?.[0];
    return Object.freeze({
      canBypassOrOwner: Number(row?.CanBypassOrOwner ?? 0) === 1,
      hasSelect: Number(row?.HasSelect ?? 0) === 1,
    });
  }

  protected override CanBindTypedParameterSQLType(sqlType: string): boolean {
    return MssqlTypeFor(sqlType) !== null;
  }

  protected override RewriteRLSClauseForTargetRelation(
    rlsClause: string,
    entityInfo: EntityInfo,
    targetRelationName: string,
    targetSchemaName?: string,
    user?: UserInfo,
    rlsBinder?: RowFilterParameterBinder | null
  ): string {
    const rewritten = super.RewriteRLSClauseForTargetRelation(
      rlsClause,
      entityInfo,
      targetRelationName,
      targetSchemaName,
      user,
      rlsBinder
    );
    if (!rewritten || !/vwUserEffectivePrincipals/i.test(rewritten) || !user?.ID || !IsValidUUID(user.ID)) {
      return rewritten;
    }
    const defaultSchemaQ = this.QuoteIdentifier(this.ConfigData?.MJCoreSchemaName?.trim() || '__mj');
    if (this._mstvfCapability.canBypassOrOwner) {
      const boundUid = rlsBinder?.Bind('UserID', user.ID);
      const uidArg = boundUid ?? `N'${EscapeSQLString(user.ID)}'`;
      return RewriteEffectivePrincipalsViewToMSTVF(rewritten, defaultSchemaQ, `TRY_CONVERT(UNIQUEIDENTIFIER, ${uidArg})`);
    }
    if (
      this._mstvfCapability.hasSelect &&
      this.EnableRLSSessionStamping &&
      !user.APIKeyActingContext?.ActingPersonID &&
      !(user.IsMagicLinkAnonymous && !user.MagicLinkScope?.ResourceID && !user.AnonymousVisitorID)
    ) {
      return RewriteEffectivePrincipalsViewToMSTVF(rewritten, defaultSchemaQ, SQLSERVER_SESSION_USER_ID_EXPR);
    }
    return rewritten;
  }

  /**
   * Metadata refresh invalidates this pool's shared view-column-order cache before re-running
   * Config, so view changes from migrations/CodeGen (the same events that change metadata) are
   * picked up by the subsequent rescan instead of serving a stale column order until restart.
   */
  public override async Refresh(providerToUse?: IMetadataProvider): Promise<boolean> {
    // An explicit Refresh must really reload: base Refresh() is a silent no-op while a save is in
    // flight, which left callers (CodeGen after a fire-and-forget prompt-run save) on stale metadata.
    if (!(await this.waitForSavesToFinish())) {
      LogError(`SQLServerDataProvider.Refresh: ${this._refreshSuspendCount} save(s) still in flight after ${SQLServerDataProvider.REFRESH_WAIT_TIMEOUT_MS}ms; metadata was NOT refreshed`);
      return false;
    }
    if (this._pool) {
      SQLServerDataProvider.InvalidateViewColumnOrderCache(this._pool);
    }
    return super.Refresh(providerToUse);
  }

  /** Resolves true once no save is in flight, or false after REFRESH_WAIT_TIMEOUT_MS. */
  private waitForSavesToFinish(): Promise<boolean> {
    if (this._refreshSuspendCount === 0) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this._refreshResumeWaiters = this._refreshResumeWaiters.filter((w) => w !== onResume);
        resolve(false);
      }, SQLServerDataProvider.REFRESH_WAIT_TIMEOUT_MS);
      const onResume = (): void => {
        clearTimeout(timer);
        resolve(true);
      };
      this._refreshResumeWaiters.push(onResume);
    });
  }

  /**
   * Initialize the SQL queue processor for this instance
   * This ensures all queries within a transaction execute sequentially
   */
  private initializeQueueProcessor(): void {
    // Each instance gets its own queue processor, but only do this ONCE if we get this method called more than once we don't need to reinit
    // the sub, taht would cause duplicate rprocessing.
    if (!this._queueSubscription) {
      this._queueSubscription = this.ensureSqlQueue().pipe(
        concatMap(item =>
          from(this.runQueueItem(item)).pipe(
            // runQueueItem settles the item's own promise on success; only failure is handled here
            catchError(error => {
              item.reject(error);
              return of(null); // Continue processing queue even on errors
            })
          )
        )
      ).subscribe();
    }
  }

  /** Runs one queue item and settles its promise on success (see the queue's doc). */
  private async runQueueItem(item: SQLQueueItem): Promise<void> {
    if (item.kind === 'action') {
      await item.run();
      item.resolve();
      return;
    }
    const handle = item.context.transaction;
    if (item.ambient && handle && (this._endedHandles.has(handle) || handle !== this._transaction)) {
      throw new Error(
        'The ambient transaction ended before this query ran. A query issued on the transaction must be ' +
        'awaited before the transaction is committed or rolled back; this one was enqueued behind the commit/rollback.'
      );
    }
    item.resolve(await executeSQLCore(item.query, item.parameters, item.context, item.options));
  }

  /**
   * Gets the underlying SQL Server connection pool
   * @returns The mssql ConnectionPool object
   */
  public get DatabaseConnection(): any {
    return this._pool;
  }

  /** Reads the live counts from the mssql connection pool, or `null` before the pool is set. */
  public override GetPoolStats(): DatabasePoolStats | null {
    const pool = this._pool;
    if (!pool) {
      return null;
    }
    return {
      TotalConnections: pool.size,
      ActiveConnections: pool.borrowed,
      IdleConnections: pool.available,
      WaitingRequests: pool.pending,
    };
  }

  /**
   * For the SQLServerDataProvider the unique instance connection string which is used to identify, uniquely, a given connection is the following format:
   * mssql://host:port/instanceName?/database
   * instanceName is only inserted if it is provided in the options
   */
  public get InstanceConnectionString(): string {
    // mssql exposes the pool's connection options as the public `config` property.
    // Do NOT read the private `_config` member — in mssql v11+ it is a method, so
    // every `_config?.x` access silently returned undefined and this getter
    // degenerated to 'mssql://localhost:1433/' for every connection. Anything
    // keyed by this string (e.g. shared Redis result caches) then collided
    // across processes connected to entirely different databases.
    const pool = this._pool as any;
    const config = pool.config;
    const options = {
      type: 'mssql',
      host: config?.server || 'localhost',
      port: config?.port || 1433,
      instanceName: config?.options?.instanceName ? '/' + config.options.instanceName : '',
      database: config?.database || '',
    };
    return options.type + '://' + options.host + ':' + options.port + options.instanceName + '/' + options.database;
  }

  /**
   * Gets whether metadata refresh is currently allowed
   * @internal
   */
  protected get AllowRefresh(): boolean {
    return this._refreshSuspendCount === 0;
  }

  /**
   * Staleness checks and shared-storage snapshot adoption stay enabled while saves are in flight:
   * `GetDatasetStatusByName('MJ_Metadata')` runs on the connection pool (`ignoreAmbientTransaction`),
   * and adopting a peer's snapshot atomically swaps `_localMetadata` without mutating any
   * `EntityInfo` held by an in-flight save. If a full DB reload is still required, `Refresh()`
   * waits for in-flight saves via {@link waitForSavesToFinish}.
   */
  protected override get AllowRefreshCheck(): boolean {
    return true;
  }

  /**
   * Gets the MemberJunction core schema name (defaults to __mj if not configured)
   */
  public get MJCoreSchemaName(): string {
    return this.ConfigData.MJCoreSchemaName;
  }

  public async GetCurrentUser(): Promise<UserInfo> {
    return this.CurrentUser;
  }

  /**
   * Dispose of this provider instance and clean up resources.
   * This should be called when the provider is no longer needed.
   */
  public async Dispose(): Promise<void> {
    // Before the caller closes the pool: a refresh armed by a recent metadata write must not run against it.
    await this.StopBackgroundMetadataRefreshes();
    await this.DisposeAllSqlLoggingSessions();

    // Unsubscribe from the SQL queue
    if (this._queueSubscription) {
      this._queueSubscription.unsubscribe();
      this._queueSubscription = null;
    }

    // Complete the queue subject
    if (this._sqlQueue$) {
      this._sqlQueue$.complete();
    }

    // Note: We don't close the pool here as it might be shared
    // The caller is responsible for closing the pool when appropriate
  }

  /**************************************************************************/
  // IRunQueryProvider — SQL Server Overrides
  /**************************************************************************/

  /**
   * Executes a batched cache status check for multiple queries using their CacheValidationSQL.
   */
  protected async getBatchedQueryCacheStatus(
    items: Array<{ index: number; item: RunQueryWithCacheCheckParams; query: MJQueryEntityExtended }>,
    contextUser?: UserInfo
  ): Promise<Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number; errorMessage?: string }>> {
    const results = new Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number; errorMessage?: string }>();

    if (items.length === 0) {
      return results;
    }

    // Build array of SQL statements for batch execution
    const sqlStatements: string[] = [];
    for (const { query } of items) {
      // CacheValidationSQL returns MaxUpdatedAt and a row count (TotalRows or RowCount)
      sqlStatements.push(query.CacheValidationSQL!);
    }

    try {
      // Execute the batched SQL
      const resultSets = await this.ExecuteSQLBatch(sqlStatements, undefined, undefined, contextUser);

      // Process each result set and map to the corresponding item index
      for (let i = 0; i < items.length; i++) {
        const { index } = items[i];
        const resultSet = resultSets[i];

        // Shared reader: accepts the documented `TotalRows` as well as `RowCount`.
        results.set(index, this.QueryCacheStatusFromRow(resultSet?.[0] as Record<string, unknown> | undefined));
      }
    } catch (e) {
      // If batch fails, mark all items as failed
      const errorMessage = e instanceof Error ? e.message : String(e);
      for (const { index } of items) {
        results.set(index, { success: false, errorMessage });
      }
    }

    return results;
  }

  /**************************************************************************/
  // END ---- IRunQueryProvider
  /**************************************************************************/

  /**************************************************************************/
  // START ---- IRunViewProvider
  /**************************************************************************/

  protected override BuildTopClause(maxRows: number): string {
    return `TOP ${maxRows}`;
  }

  protected override BuildPaginationSQL(maxRows: number, startRow: number): string {
    return `OFFSET ${startRow} ROWS FETCH NEXT ${maxRows} ROWS ONLY`;
  }

  public override BuildParameterPlaceholder(index: number): string {
    return `@p${index}`;
  }

  /**
   * Executes a batched cache status check for multiple views in a single SQL call.
   * Uses multiple result sets to return status for each view efficiently.
   */
  protected async getBatchedServerCacheStatus(
    items: Array<{ index: number; item: RunViewWithCacheCheckParams; entityInfo: EntityInfo; whereSQL: string; queryParameters?: RowFilterBoundParameter[] }>,
    contextUser?: UserInfo
  ): Promise<Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number; errorMessage?: string }>> {
    const results = new Map<number, { success: boolean; maxUpdatedAt?: string; rowCount?: number; errorMessage?: string }>();

    if (items.length === 0) {
      return results;
    }

    // Build array of SQL statements for batch execution (recording per-item resolution errors
    // in `results` without aborting valid sibling items in the batch)
    const sqlStatements: string[] = [];
    const batchParameters: Array<RowFilterBoundParameter[] | undefined> = [];
    let hasAnyParameters = false;
    const validItems: Array<{ index: number }> = [];
    for (const { index, entityInfo, whereSQL, item, queryParameters } of items) {
      // The freshness probe MUST target the same physical view the read targets. For a
      // DataSource:'Materialized' read that's the materialized_vw<CodeName> wrapper (a full SELECT *
      // snapshot of the base view, so it carries __mj_UpdatedAt) — NOT the live base view. Probing the
      // live view would compare the client's snapshot cache against an unrelated source's rowCount/
      // maxUpdatedAt, yielding a meaningless current/stale verdict. (Materialized reads are normally kept
      // out of the client cache by runViewCacheEligible, so this is defense-in-depth for any caller that
      // still supplies a materialized cacheStatus.) Use the status-gated resolveEffectiveBaseView (not the
      // unconditional GetEffectiveBaseView) so a Building/DriftHold/Disabled/never-minted snapshot probes the
      // LIVE base view — mirroring the read path — instead of a held or missing materialized_vw wrapper.
      try {
        const effectiveTarget = await this.resolveEffectiveBaseViewTarget(entityInfo, item.params, contextUser);
        sqlStatements.push(this.BuildCacheStatusSQL(entityInfo, effectiveTarget.viewName, whereSQL, effectiveTarget.schemaName));
        if (queryParameters && queryParameters.length > 0) {
          batchParameters.push(queryParameters);
          hasAnyParameters = true;
        } else {
          batchParameters.push(undefined);
        }
        validItems.push({ index });
      } catch (err) {
        results.set(index, {
          success: false,
          errorMessage: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (sqlStatements.length === 0) {
      return results;
    }

    try {
      // Execute the batched SQL using existing ExecuteSQLBatch method
      const resultSets = await this.ExecuteSQLBatch(
        sqlStatements,
        hasAnyParameters ? batchParameters : undefined,
        undefined,
        contextUser,
      );

      // Process each result set and map to the corresponding item index
      for (let i = 0; i < validItems.length; i++) {
        const { index } = validItems[i];
        const resultSet = resultSets[i];

        if (resultSet && resultSet.length > 0) {
          const row = resultSet[0] as { TotalRows: number; MaxUpdatedAt: Date | string | null };
          results.set(index, {
            success: true,
            rowCount: row.TotalRows,
            maxUpdatedAt: row.MaxUpdatedAt ? new Date(row.MaxUpdatedAt).toISOString() : undefined,
          });
        } else {
          results.set(index, { success: true, rowCount: 0, maxUpdatedAt: undefined });
        }
      }
    } catch (e) {
      // One bad statement fails the WHOLE batch on SQL Server, which used to mark every item
      // failed — so a single problematic entity blinded the sweep for its entire engine. Fall back
      // to the per-item path, which runs each probe on its own and fails only what deserves it
      //.
      LogStatusEx({
        message: `SQLServerDataProvider.getBatchedServerCacheStatus: batched probe failed (${e instanceof Error ? e.message : String(e)}) — retrying ${items.length} probe(s) individually`,
        verboseOnly: true,
      });
      return await super.getBatchedServerCacheStatus(items, contextUser);
    }

    return results;
  }

  protected override async executeSQLForUserViewRunLogging(
    viewId: number,
    entityInfo: EntityInfo,
    effectiveBaseView: string,
    whereSQL: string,
    orderBySQL: string,
    user: UserInfo,
    schemaNameOverride?: string,
    queryParameters?: RowFilterBoundParameter[],
  ): Promise<{ executeViewSQL: string; runID: string }> {
    // entityInfo + effectiveBaseView are passed in (no reverse-lookup by base-view name) so the logged
    // read honors DataSource:'Materialized' and AlternateBaseView — effectiveBaseView is the materialized
    // or alternate view then, and the entity's live base view otherwise.
    //
    // UserViewRunDetail.RecordID is a single NVARCHAR(255) holding ONE bare key value per row, and the
    // read-back below is `<pk> IN (SELECT RecordID ...)` — a one-column predicate. A composite key has
    // no single column to log or match on, so refuse rather than record (and re-read) a truncated key.
    this.assertSingleColumnPrimaryKey(entityInfo, 'SaveViewResults (user view run logging)');
    const pkName = entityInfo.FirstPrimaryKey.Name; // first-pk-ok: guarded above — view-run RecordID holds one bare key value, PrimaryKeys.length === 1 enforced
    const targetSchema = schemaNameOverride ?? entityInfo.SchemaName;
    const sSQL = `
            DECLARE @ViewIDList TABLE ( ID NVARCHAR(255) );
            INSERT INTO @ViewIDList (ID) (SELECT ${pkName} FROM [${targetSchema}].${effectiveBaseView} WHERE (${whereSQL}))
            EXEC [${this.MJCoreSchemaName}].spCreateUserViewRunWithDetail(${viewId},${user.Email}, @ViewIDLIst)
            `;
    const boundParams = queryParameters && queryParameters.length > 0 ? queryParameters : undefined;
    const runIDResult = await this.ExecuteSQL(sSQL, boundParams, undefined, user);
    const runID: string = runIDResult[0].UserViewRunID;
    const sRetSQL: string = `SELECT * FROM [${targetSchema}].${effectiveBaseView} WHERE ${pkName} IN
                                    (SELECT RecordID FROM [${this.MJCoreSchemaName}].vwUserViewRunDetails WHERE UserViewRunID=${runID})
                                 ${orderBySQL && orderBySQL.length > 0 ? ` ORDER BY ${orderBySQL}` : ''}`;
    return { executeViewSQL: sRetSQL, runID };
  }

    /**************************************************************************/
  // END ---- IRunViewProvider
  /**************************************************************************/

  /**************************************************************************/
  // START ---- IEntityDataProvider
  /**************************************************************************/
  public get ProviderType(): ProviderType {
    return ProviderType.Database;
  }

  /**
   * This function will generate SQL statements for all of the possible soft links that are not traditional foreign keys but exist in entities
   * where there is a column that has the EntityIDFieldName set to a column name (not null). We need to get a list of all such soft link fields across ALL entities
   * and then generate queries for each possible soft link in the same format as the hard links
   * @param entityName
   * @param compositeKey
   */
  protected override BuildSoftLinkDependencySQL(
    entityName: string,
    compositeKey: CompositeKey,
    options?: GetRecordDependenciesOptions,
    contextUser?: UserInfo,
  ): string {
    // we need to go through ALL of the entities in the system and find all of the EntityFields that have a non-null EntityIDFieldName
    // for each of these, we generate a SQL Statement that will return the EntityName, RelatedEntityName, FieldName, and the primary key values of the related entity
    //
    // The entity we are finding dependents OF is `entityName` - the target. Every WHERE clause below
    // filters on THAT entity's ID and THAT record's key; `entity` in the loop is the *holder* of the
    // link (e.g. `MJ: Task Links`), which is a different thing entirely.
    const targetEntity = this.EntityByName(entityName);
    if (!targetEntity) {
      throw new Error(`Entity ${entityName} not found in metadata`);
    }
    // Single-primary-key records referenced by polymorphic tables may store either the canonical
    // `ID|<guid>` encoding (`CompositeKey.ToRecordID()`) OR the bare primary key value (`<guid>`).
    const targetRecordID = this.escapeSQLLiteral(compositeKey.ToRecordID());
    const bareValue =
      compositeKey.KeyValuePairs.length === 1
        ? this.escapeSQLLiteral(String(compositeKey.KeyValuePairs[0].Value ?? ''))
        : '';

    let sSQL = '';
    this.Entities.forEach((entity) => {
      if (!this.shouldIncludeDependencyEntity(entity, options, contextUser)) {
        return;
      }
      // we build a string that will concatenate all of the primary key values into a single string, this is because the primary key could be a composite key
      // we do this in SQL by combining the pirmary key name and value for each row using the default separator defined by the CompositeKey class
      // the output of this should be like the following 'Field1|Value1||Field2|Value2||Field3|Value3' where the || is the CompositeKey.DefaultFieldDelimiter and the | is the CompositeKey.DefaultValueDelimiter
      const primaryKeySelectString = `CONCAT(${entity.PrimaryKeys.map((pk) => `'${pk.Name}|', CAST([${pk.Name}] AS NVARCHAR(MAX))`).join(`,'${CompositeKey.DefaultFieldDelimiter}',`)})`;

      // for this entity, check to see if it has any fields that are soft links, and for each of those, generate the SQL
      entity.Fields.filter((f) => f.EntityIDFieldName && f.EntityIDFieldName.length > 0).forEach((f) => {
        // each field in f must be processed
        if (sSQL.length > 0) sSQL += ' UNION ALL ';

        const sourceObject = contextUser && !WellKnownUserSource.Instance.IsSystemUser(contextUser) && entity.BaseView
          ? entity.BaseView
          : this.resolveDependencySourceObject(entity, [f.Name, f.EntityIDFieldName]);
        const rlsClause = this.BuildDependencyReadSecurityClause(entity, sourceObject, contextUser);
        const recordIDPredicate =
          bareValue && bareValue !== targetRecordID
            ? `[${f.Name}] IN ('${targetRecordID}', '${bareValue}')`
            : `[${f.Name}] = '${targetRecordID}'`;

        // there is a layer of indirection here because each ROW in each of the entity records for this entity/field combination could point to a DIFFERENT
        // entity. We find out which entity it is pointed to via the EntityIDFieldName in the field definition, so we have to filter the rows in the entity
        // based on that.
        //
        // Both literals are always quoted regardless of any primary key type: the discriminator column
        // is a uniqueidentifier FK to __mj.Entity, and the payload column is nvarchar. Deriving quoting
        // from the holder's primary key type emitted unquoted literals for an integer-keyed holder.
        sSQL += `SELECT
                            '${entityName}' AS EntityName,
                            '${entity.Name}' AS RelatedEntityName,
                            ${primaryKeySelectString} AS PrimaryKeyValue,
                            '${f.Name}' AS FieldName,
                            1 AS IsSoftLink,
                            '${f.EntityIDFieldName}' AS EntityIDFieldName
                        FROM
                            [${entity.SchemaName}].[${sourceObject}]
                        WHERE
                            [${f.EntityIDFieldName}] = '${targetEntity.ID}' AND
                            ${recordIDPredicate}${rlsClause}`;
      });
    });
    return sSQL;
  }

  /**
   * Escapes a value for interpolation into a single-quoted T-SQL string literal. The soft-link and
   * hard-link dependency queries are assembled as SQL text rather than parameterized, so a value
   * carrying an apostrophe has to be doubled or it terminates the literal.
   */
  protected escapeSQLLiteral(value: string): string {
    return value.replace(/'/g, "''");
  }

  protected override BuildHardLinkDependencySQL(
    entityDependenciesOrName: EntityDependency[] | string,
    compositeKey: CompositeKey,
    options?: GetRecordDependenciesOptions,
    contextUser?: UserInfo,
  ): string {
    const entityDependencies = this.resolveEntityDependencies(entityDependenciesOrName);
    let sSQL = '';
    for (const entityDependency of entityDependencies) {
      const entityInfo = this.Entities.find((e) => e.Name.trim().toLowerCase() === entityDependency.EntityName?.trim().toLowerCase());
      const relatedEntityInfo = this.Entities.find((e) => e.Name.trim().toLowerCase() === entityDependency.RelatedEntityName?.trim().toLowerCase());
      if (!entityInfo || !relatedEntityInfo) continue;
      if (!this.shouldIncludeDependencyEntity(relatedEntityInfo, options, contextUser)) continue;

      const fkField = relatedEntityInfo.Fields.find((f) => f.Name.trim().toLowerCase() === entityDependency.FieldName?.trim().toLowerCase());
      if (fkField?.EntityIDFieldName && fkField.EntityIDFieldName.trim().length > 0) continue;

      const pksToProject = relatedEntityInfo.PrimaryKeys?.length ? relatedEntityInfo.PrimaryKeys : entityInfo.PrimaryKeys;
      const primaryKeySelectString = `CONCAT(${pksToProject.map((pk) => `'${pk.Name}|', CAST([${pk.Name}] AS NVARCHAR(MAX))`).join(`,'${CompositeKey.DefaultFieldDelimiter}',`)})`;
      const sourceObject = contextUser && !WellKnownUserSource.Instance.IsSystemUser(contextUser) && relatedEntityInfo.BaseView
        ? relatedEntityInfo.BaseView
        : this.resolveDependencySourceObject(relatedEntityInfo, [entityDependency.FieldName]);
      const rlsClause = this.BuildDependencyReadSecurityClause(relatedEntityInfo, sourceObject, contextUser);

      if (sSQL.length > 0) sSQL += ' UNION ALL ';
      sSQL += `SELECT
                        '${entityDependency.EntityName}' AS EntityName,
                        '${entityDependency.RelatedEntityName}' AS RelatedEntityName,
                        ${primaryKeySelectString} AS PrimaryKeyValue,
                        '${entityDependency.FieldName}' AS FieldName,
                        0 AS IsSoftLink,
                        NULL AS EntityIDFieldName
                    FROM
                        [${relatedEntityInfo.SchemaName}].[${sourceObject}]
                    WHERE
                        [${entityDependency.FieldName}] = ${this.GetRecordDependencyLinkSQL(entityDependency, entityInfo, relatedEntityInfo, compositeKey)}${rlsClause}`;
    }
    return sSQL;
  }

  protected GetRecordDependencyLinkSQL(dep: EntityDependency, entity: EntityInfo, relatedEntity: EntityInfo, CompositeKey: CompositeKey): string {
    const f = relatedEntity.Fields.find((f) => f.Name.trim().toLowerCase() === dep.FieldName?.trim().toLowerCase());
    if (!f) {
      throw new Error(`Field ${dep.FieldName} not found in Entity ${relatedEntity.Name}`);
    }

    const relFieldName = f.RelatedEntityFieldName?.trim().toLowerCase();
    if (!relFieldName || relFieldName === 'id' || relFieldName === entity.FirstPrimaryKey?.Name?.trim().toLowerCase()) { // first-pk-ok: a foreign key targets a single column; default FK target is the first primary key
      // simple link to first primary key, most common scenario for linkages
      // Key values arrive from remote callers — render through the shared sanitizer.
      return SQLServerDataProvider.RenderKeyValueLiteral(CompositeKey.GetValueByIndex(0), entity.FirstPrimaryKey.NeedsQuotes, entity.FirstPrimaryKey.Name, entity.Name); // first-pk-ok: a foreign key targets a single column; quoting follows that FK target's type
    } else {
      // The FK points at a non-key column of `entity`, so resolve that column for THE record being
      // checked. The record is identified by its full key — every PK column, not just the first —
      // otherwise a composite-key entity would match every row sharing the first column's value and
      // the scalar sub-query would fail (or silently pick the wrong row).
      return `(SELECT ${f.RelatedEntityFieldName} FROM [${entity.SchemaName}].${entity.BaseView} WHERE ${this.BuildFullPrimaryKeyPredicate(entity, CompositeKey)})`;
    }
  }

  /**
   * `pk1=v1 AND pk2=v2 ...` for every primary key column of `entity`, each value taken from the
   * matching key/value pair (by field name, falling back to position) and quoted per that column's
   * type. Single-column keys render exactly `ID='v'` — the same shape the pre-composite code emitted.
   */
  protected BuildFullPrimaryKeyPredicate(entity: EntityInfo, compositeKey: CompositeKey): string {
    return entity.PrimaryKeys
      .map((pk, index) => {
        const byName = compositeKey.KeyValuePairs.find((kv) => kv.FieldName?.trim().toLowerCase() === pk.Name.trim().toLowerCase());
        const value = byName ? byName.Value : compositeKey.GetValueByIndex(index);
        // Key values arrive from remote callers — render through the shared sanitizer so a
        // crafted value cannot break out of the literal (or, unquoted, splice in SQL text).
        return `${pk.Name}=${SQLServerDataProvider.RenderKeyValueLiteral(value, pk.NeedsQuotes, pk.Name, entity.Name)}`;
      })
      .join(' AND ');
  }

  /**
   * Renders a primary-key value as a safe SQL literal. Quoted (string/date) values are
   * escaped with {@link EscapeSQLString}; unquoted (numeric) values are validated to be a
   * plain number, since anything else spliced in bare would execute as SQL text.
   */
  protected static RenderKeyValueLiteral(value: unknown, needsQuotes: boolean, fieldName: string, entityName: string): string {
    if (needsQuotes) {
      return `'${EscapeSQLString(String(value))}'`;
    }
    const raw = String(value);
    if (!/^-?\d+(\.\d+)?$/.test(raw)) {
      throw new Error(`Invalid non-numeric value provided for numeric key field ${fieldName} on entity ${entityName}`);
    }
    return raw;
  }

  /**
   * Generates the SQL Statement that will Save a record to the database.
   *
   * This method is used by the Save() method of this class, but it is marked as public because
   * it is also used by the SQLServerTransactionGroup to regenerate Save SQL if any values were
   * changed by the transaction group due to transaction variables being set into the object.
   *
   * @param entity - The entity to generate save SQL for
   * @param bNewRecord - Whether this is a new record (create) or existing record (update)
   * @param spName - The stored procedure name to call
   * @param user - The user context for the operation
   * @param transaction - The transaction the save will run in, when one is already open. A read
   *   the save's Record Change snapshot needs runs in it, so it sees that transaction's earlier
   *   writes and never waits on the locks they hold.
   * @returns The full SQL statement for the save operation
   *
   * @security This method handles field-level encryption transparently.
   *           Fields marked with Encrypt=true will have their values encrypted
   *           before being included in the SQL statement.
   */
  public async GetSaveSQL(entity: BaseEntity, bNewRecord: boolean, _spName: string, user: UserInfo, transaction?: sql.Transaction): Promise<string> {
    // SQLServerTransactionGroup-batched saves regenerate per-item SQL when
    // transaction variables get rebound. `_spName` is preserved for back-compat
    // with that caller; the dialect-driven pipeline derives it from entity
    // metadata via `GetCreateUpdateSPName`. Outside a TransactionGroup,
    // `fullSQL` holds `@p$0` parameter placeholders, so return `literalSQL`
    // for standalone callers.
    const result = await this.GenerateSaveSQLReadingOn(entity, bNewRecord, user, transaction);
    return result.literalSQL ?? result.fullSQL;
  }

  /**
   * Queue the AI action task only once the save is durable: through {@link RunAfterCommit}, so it
   * is added right away outside a transaction, after the outermost commit inside one, and never if
   * that transaction rolls back. `postCommitToken` ties the task to the save's own transaction:
   * the base dispatches this after an `await`, by which time that transaction may have settled.
   */
  protected override EnqueueAfterSaveAIAction(params: EntityAIActionParams, user: UserInfo, postCommitToken?: PostCommitToken): void {
    this.RunAfterCommit(async () => {
      await QueueManager.AddTask('Entity AI Action', params, null, user);
    }, 'Entity AI Action', postCommitToken);
  }


  private static _entityColumnsSQLCache = new WeakMap<
    EntityInfo,
    {
      viewOrderRef: string[] | undefined;
      fieldCount: number;
      usedFallback: boolean;
      sql: string;
    }
  >();

  private getAllEntityColumnsSQL(entityInfo: EntityInfo): string {
    // This builds the column list for the @ResultTable/@ResultChangesTable that captures
    // `SELECT * FROM <BaseView>` via a POSITIONAL `INSERT INTO @table EXEC ...`. SQL Server maps the
    // sproc's result set into the table strictly by ORDINAL position (column names are ignored), so the
    // table MUST be declared in the VIEW's actual column order — otherwise values mis-route into
    // wrong-typed slots, producing truncation / type-conversion errors that fail the save.
    //
    // The authoritative source is the view itself. `_viewColumnOrderCache` holds each base view's real
    // column order (read from sys.columns at Config). We emit columns in THAT order, typing each from
    // its matching EntityField by name — correct for ANY view layout BY CONSTRUCTION: CodeGen-generated
    // (`[base].*, joins`), a computed column in the middle, AND hand-maintained views that place a base
    // column after the joins (which a metadata-only heuristic cannot get right). For a canonical view
    // (base columns physically first, then joins) the view order equals the non-virtual-then-virtual
    // partition and the types are identical, so the generated SQL is byte-for-byte the same as the
    // metadata-ordered output — a no-op for the overwhelming majority.
    //
    // Fallback: if the view isn't cached (cache load failed, or a custom/overridden sproc whose view we
    // didn't capture) OR any view column has no matching field (a column not tracked in metadata), fall
    // back to the metadata-derived non-virtual-then-virtual partition — never worse than prior behavior.
    // That partition is only PROVABLY correct when the view lays base columns out before the joins (the
    // canonical CodeGen shape). When the fallback is taken for an entity that has virtual (joined) fields
    // — the only case where a base-column-after-a-join could mis-route by position — we WARN loudly
    // (warnOnViewOrderFallback), because the metadata order can no longer be checked against the view and
    // a silent fallback there would let the very bug this fix prevents persist undetected.
    const viewKey = `${entityInfo.SchemaName}.${entityInfo.BaseView}`.toLowerCase();
    const viewOrder = this._viewColumnOrderCache.get(viewKey);
    const cached = SQLServerDataProvider._entityColumnsSQLCache.get(entityInfo);
    if (
      cached &&
      cached.viewOrderRef === viewOrder &&
      cached.fieldCount === entityInfo.Fields.length &&
      !cached.usedFallback
    ) {
      return cached.sql;
    }

    let orderedFields: typeof entityInfo.Fields | undefined;
    let fallbackReason: string | undefined;
    if (!viewOrder) {
      fallbackReason = `base view not captured in the column-order cache (cache load failed at Config, or a custom/overridden sproc whose view was not read)`;
    } else if (viewOrder.length !== entityInfo.Fields.length) {
      fallbackReason = `base view exposes ${viewOrder.length} column(s) but the entity declares ${entityInfo.Fields.length} field(s) — cannot align 1:1 by position`;
    } else {
      const mapped = viewOrder.map((colName) => entityInfo.FieldByName(colName));
      if (mapped.every((f) => f !== null && f !== undefined)) {
        orderedFields = mapped as typeof entityInfo.Fields; // every view column resolved 1:1 to a field
      } else {
        const unmatched = viewOrder.filter((colName) => !entityInfo.FieldByName(colName));
        fallbackReason = `view column(s) without a matching EntityField: ${unmatched.join(', ')}`;
      }
    }
    const usedFallback = !orderedFields;
    if (!orderedFields) {
      this.warnIfBaseFieldSequencedAfterVirtual(entityInfo);
      this.warnOnViewOrderFallback(entityInfo, fallbackReason);
      orderedFields = [...entityInfo.Fields.filter((f) => !f.IsVirtual), ...entityInfo.Fields.filter((f) => f.IsVirtual)];
    }
    let sRet: string = '',
      outputCount: number = 0;
    for (const f of orderedFields) {
      if (outputCount !== 0) sRet += ',\n';
      sRet += '[' + f.Name + '] ' + f.SQLFullType + ' ' + (f.AllowsNull || f.IsVirtual ? 'NULL' : 'NOT NULL');
      outputCount++;
    }
    SQLServerDataProvider._entityColumnsSQLCache.set(entityInfo, {
      viewOrderRef: viewOrder,
      fieldCount: entityInfo.Fields.length,
      usedFallback,
      sql: sRet,
    });
    return sRet;
  }

  /**
   * Builds the column declarations for `@ResultTable` when `entityInfo.SaveReturnMode === 'datestamps_only'`.
   *
   * Matches the exact column order emitted by CodeGen's `buildCRUDReturnSelect` via
   * {@link EntityInfo.DatestampReturnFields} (primary key(s), followed by `__mj_CreatedAt` and `__mj_UpdatedAt`),
   * ensuring positional `INSERT INTO @ResultTable EXEC spCreate/spUpdate` alignment.
   */
  private getDatestampEntityColumnsSQL(entityInfo: EntityInfo): string {
    return entityInfo.DatestampReturnFields
      .map((f) => `${this.QuoteIdentifier(f.Name)} ${f.SQLFullType} ${f.AllowsNull || f.IsVirtual ? 'NULL' : 'NOT NULL'}`)
      .join(',\n');
  }

  /**
   * Selects the `@ResultTable` column declarations matching the compiled stored procedure's
   * return shape (`returnContext.spReturnsDatestampsOnly`).
   */
  private getSaveResultTableColumnsSQL(entityInfo: EntityInfo, returnContext: SaveReturnContext): string {
    return returnContext.spReturnsDatestampsOnly
      ? this.getDatestampEntityColumnsSQL(entityInfo)
      : this.getAllEntityColumnsSQL(entityInfo);
  }

  /** Entities already warned about base-after-virtual field-order skew — so we warn once, not every save. */
  private static _fieldOrderWarnedEntities: Set<string> = new Set<string>();

  /**
   * INTEGRITY GUARD: in a well-formed entity every base (non-virtual) field sequences BEFORE the
   * virtual/related fields, so EntityField order matches the base view's `SELECT [base].*, <joins>`
   * column order that the positional save-capture relies on. CodeGen can leave a base column sequenced
   * AFTER a virtual field (newly-discovered columns get a temporary maxSequence+100000 offset that is
   * supposed to be renumbered). `getAllEntityColumnsSQL` re-orders defensively so saves stay correct,
   * but the underlying metadata is inconsistent and should be fixed at the source — so surface it
   * loudly here (once per entity), and CodeGen flags it too (ManageMetadataBase integrity check).
   */
  private warnIfBaseFieldSequencedAfterVirtual(entityInfo: EntityInfo): void {
    if (SQLServerDataProvider._fieldOrderWarnedEntities.has(entityInfo.Name)) return;
    let sawVirtual = false;
    const misSequenced: string[] = [];
    for (const f of entityInfo.Fields) {
      if (f.IsVirtual) sawVirtual = true;
      else if (sawVirtual) misSequenced.push(f.Name);
    }
    if (misSequenced.length === 0) return;
    SQLServerDataProvider._fieldOrderWarnedEntities.add(entityInfo.Name);
    const bar = '='.repeat(100);
    console.warn(
      `\n${bar}\n` +
      `⚠️  ENTITY FIELD-ORDER INCONSISTENCY — ${entityInfo.Name}\n` +
      `${bar}\n` +
      `   Base column(s) sequenced AFTER a virtual/related field: ${misSequenced.join(', ')}\n` +
      `   EntityField Sequence order does not match the base view ([base].* then related joins). The\n` +
      `   save-capture (@ResultTable) re-orders base-before-virtual so saves remain CORRECT — but this\n` +
      `   is a metadata/CodeGen sequencing defect. Re-run CodeGen; if it persists, the field's Sequence\n` +
      `   must be renumbered below the virtual fields. (SQLServerDataProvider.getAllEntityColumnsSQL)\n` +
      `${bar}\n`
    );
  }

  /** Entities already warned about a view-order fallback — so we warn once, not every save. */
  private static _viewOrderFallbackWarnedEntities: Set<string> = new Set<string>();

  /**
   * RISK GUARD: `getAllEntityColumnsSQL` could not declare @ResultTable in the base view's ACTUAL column
   * order (the view wasn't captured in `_viewColumnOrderCache`, its column count diverged from the
   * entity's field count, or a view column had no matching EntityField) and fell back to the
   * metadata-derived non-virtual-then-virtual partition. That partition is only provably correct when the
   * view lays base columns out BEFORE the related joins (the canonical CodeGen shape). When the entity has
   * VIRTUAL (joined) fields, a hand-maintained view that places a base column AFTER a join mis-routes
   * values by position — the exact `nvarchar→bit` / `nvarchar→uniqueidentifier` save failure this fix
   * exists to prevent — and the fallback cannot detect it from metadata alone. So surface the fallback
   * loudly (once per entity) whenever virtuals are present, with the reason, so a deviating manually
   * managed view can be confirmed/captured rather than silently shipping the bug. A base-only entity has
   * no join to reorder around, so its fallback is safe and stays quiet.
   */
  private warnOnViewOrderFallback(entityInfo: EntityInfo, reason: string | undefined): void {
    if (!entityInfo.Fields.some((f) => f.IsVirtual)) return; // no joins → metadata partition is safe; nothing to warn
    if (SQLServerDataProvider._viewOrderFallbackWarnedEntities.has(entityInfo.Name)) return;
    SQLServerDataProvider._viewOrderFallbackWarnedEntities.add(entityInfo.Name);
    const bar = '='.repeat(100);
    console.warn(
      `\n${bar}\n` +
      `⚠️  SAVE-CAPTURE VIEW-ORDER FALLBACK — ${entityInfo.Name}\n` +
      `${bar}\n` +
      `   Could not declare @ResultTable in the base view's actual column order; fell back to the\n` +
      `   metadata-derived (non-virtual then virtual) order.\n` +
      `   Reason: ${reason ?? 'unknown'}.\n` +
      `   This entity has virtual/related (joined) field(s), so if the base view '${entityInfo.SchemaName}.${entityInfo.BaseView}'\n` +
      `   places a base column AFTER a join, the positional save-capture will mis-route values into\n` +
      `   wrong-typed slots (nvarchar→bit / nvarchar→uniqueidentifier conversion errors that fail the\n` +
      `   save). Confirm that view is captured at Config and its column order matches the EntityField\n` +
      `   metadata. (SQLServerDataProvider.getAllEntityColumnsSQL)\n` +
      `${bar}\n`
    );
  }

  /**
   * Generates the stored procedure parameters for a save operation.
   *
   * This method handles:
   * - Value type conversions (datetimeoffset, uniqueidentifier, etc.)
   * - Field-level encryption for fields marked with Encrypt=true
   * - Primary key handling for create/update operations
   *
   * @param entity - The entity being saved
   * @param isUpdate - Whether this is an update (true) or create (false) operation
   * @param contextUser - The user context for encryption operations
   * @returns An object containing the SQL components for the stored procedure call
   *
   * @security Fields with Encrypt=true are encrypted before being sent to the database.
   *           Encryption uses the key specified in EncryptionKeyID.
   */
  /**
   * SQL Server per-field value transform. Coerces `datetimeoffset` to ISO
   * string for inline SET emission, and skips non-PK `uniqueidentifier`
   * values that look like SQL function calls (e.g. `newid()`) so the DB
   * default fires instead. PK-on-create with no explicit value is handled
   * upstream in `GenericDatabaseProvider.GenerateSaveSQL`'s iteration loop.
   */
  protected override CoerceSaveFieldValue(
    field: EntityFieldInfo,
    value: unknown,
    isUpdate: boolean,
  ): SaveCoercedValue {
    if (value && field.Type.trim().toLowerCase() === 'datetimeoffset') {
      return { kind: 'use', value: new Date(value as string | number | Date).toISOString() };
    }
    if (!isUpdate && field.IsUniqueIdentifier && !field.IsPrimaryKey) {
      if (typeof value === 'string' && value.includes('()')) {
        return { kind: 'skip' };
      }
    }
    return { kind: 'use', value };
  }

  /**
   * Renders the SQL Server DECLARE/SET/EXEC binding for a save call.
   * Suffixes come from GenericDatabaseProvider.allocateSaveCallSuffix
   * (PK hash, not uuidv4). PKs on UPDATE are
   * tail-appended from `entity.PrimaryKey.KeyValuePairs`.
   *
   * Emits `_Clear` companion args when a nullable column carrying a
   * non-NULL DB default is explicitly set to NULL — without it the SP
   * body's `ISNULL(@Param, [Col])` (update) / default-substitution
   * (create) would silently keep the existing value. See
   * `EntityFieldInfo.NeedsClearCompanion`.
   */
  protected override RenderSaveCallBinding(
    entity: BaseEntity,
    fieldValues: Map<EntityFieldInfo, unknown>,
    isUpdate: boolean,
    _spName: string,
  ): SaveCallBinding {
    // The statement that runs uses one constant variable suffix and a parameter per value, so its
    // text repeats across records. The per-record suffix is kept for the literal form.
    const params = new SaveParameterCollector();
    const binding = this.renderSaveCallBindingWithSuffix(entity, fieldValues, isUpdate, EXECUTED_VARIABLE_SUFFIX, params);
    const saveBinding: SQLServerSaveBinding = { ...binding, parameters: params.Parameters, recordSuffix: this.allocateSaveCallSuffix(entity) };
    return saveBinding;
  }

  /** The binding as RenderSaveCallBinding built it; throws for any other shape. */
  private asSaveBinding(binding: SaveCallBinding, caller: string): SQLServerSaveBinding {
    if (binding.kind !== 'mssql-declare-exec' || !('recordSuffix' in binding)) {
      throw new Error(`SQLServerDataProvider.${caller}: unexpected binding kind '${binding.kind}'`);
    }
    return binding as SQLServerSaveBinding;
  }

  /**
   * The fragment for a statement built with typed parameters. A transaction-group item gets the
   * literal form only, as before: the group combines and regenerates its items' SQL as text. A
   * statement with no values to bind runs as built, which is already valid SQL.
   *
   * `literalSQL` is exposed as a lazy memoized getter so saves with SQL logging off avoid running
   * the `RenderSaveSQL` regex substitution pass on every write.
   */
  private toSaveFragment(entity: BaseEntity, executedSQL: string, parameters: readonly SQLServerSaveParameter[], recordSuffix: string): SaveSQLFragment {
    if (entity.TransactionGroup) {
      return { sql: RenderSaveSQL(executedSQL, parameters, recordSuffix) };
    }
    let cachedLiteralSQL: string | undefined;
    const fragment: SaveSQLFragment = parameters.length > 0 ? { sql: executedSQL, parameters: [...parameters] } : { sql: executedSQL };
    Object.defineProperty(fragment, 'literalSQL', {
      enumerable: true,
      configurable: true,
      get(): string {
        if (cachedLiteralSQL === undefined) {
          cachedLiteralSQL = RenderSaveSQL(executedSQL, parameters, recordSuffix);
        }
        return cachedLiteralSQL;
      },
    });
    return fragment;
  }

  /**
   * The binding for a given variable suffix, with each value bound through `params`. Split out of
   * RenderSaveCallBinding so the update replay form can re-render a subset of the fields under the
   * SAME suffix without allocating another one (inside a TransactionGroup that would consume a `_n`
   * ordinal).
   */
  private renderSaveCallBindingWithSuffix(
    entity: BaseEntity,
    fieldValues: Map<EntityFieldInfo, unknown>,
    isUpdate: boolean,
    uniqueSuffix: string,
    params: SaveParameterCollector,
  ): Extract<SaveCallBinding, { kind: 'mssql-declare-exec' }> {
    const declarations: string[] = [];
    const setStatements: string[] = [];
    const execParams: string[] = [];
    let simpleParams = '';
    let bFirst = true;
    const needsSimpleParams =
      this.HasActiveSqlLoggingSessions ||
      !!entity.TransactionGroup ||
      Object.prototype.hasOwnProperty.call(this, '_logSqlStatement') ||
      Object.getPrototypeOf(this) !== SQLServerDataProvider.prototype;

    for (const [f, value] of fieldValues) {
      const varName = `@${f.CodeName}${uniqueSuffix}`;
      declarations.push(`${varName} ${f.SQLFullType.toUpperCase()}`);

      const hasValue = value !== null && value !== undefined;
      if (hasValue && f.IsBinaryFieldType) {
        const binaryBytes = this.decodeBinaryFieldBytes(f, value);
        let cachedHexLiteral: string | undefined;
        const getHexLiteral = (): string => {
          if (cachedHexLiteral === undefined) {
            cachedHexLiteral = this.FormatBinaryLiteral(f, binaryBytes);
          }
          return cachedHexLiteral;
        };
        setStatements.push(`SET ${varName} = ${params.AddBinaryField(f, binaryBytes, getHexLiteral)}`);
        execParams.push(`@${f.CodeName}=${varName}`);
        if (needsSimpleParams) {
          simpleParams += this.generateSingleSPParam(f, value as string, bFirst, getHexLiteral());
        }
        bFirst = false;
      } else {
        if (hasValue) {
          setStatements.push(`SET ${varName} = ${params.AddField(f, this.generateSetStatementValue(f, value))}`);
        }
        execParams.push(`@${f.CodeName}=${varName}`);
        if (needsSimpleParams) {
          simpleParams += this.generateSingleSPParam(f, value as string, bFirst);
        }
        bFirst = false;
      }

      if ((value === null || value === undefined) && f.NeedsClearCompanion) {
        execParams.push(`@${f.CodeName}_Clear=1`);
        if (needsSimpleParams) {
          simpleParams += `, @${f.CodeName}_Clear=1`;
        }
      }
    }

    // UPDATE: tail-append PK declarations from the loaded entity's PrimaryKey. Every update gets
    // them, also one with no other parameter, which then changes no column.
    if (isUpdate) {
      for (const pkv of entity.PrimaryKey.KeyValuePairs) {
        const f = entity.EntityInfo.FieldByName(pkv.FieldName);
        if (!f) continue;
        const varName = `@${f.CodeName}${uniqueSuffix}`;
        declarations.push(`${varName} ${f.SQLFullType.toUpperCase()}`);
        setStatements.push(`SET ${varName} = ${params.AddField(f, this.generateSetStatementValue(f, pkv.Value))}`);
        execParams.push(`@${f.CodeName}=${varName}`);
        const pkeyQuotes = f.NeedsQuotes ? "'" : '';
        simpleParams += `${bFirst ? '' : ', '}@${f.CodeName} = ${pkeyQuotes}${pkv.Value}${pkeyQuotes}`;
        bFirst = false;
      }
    }

    return {
      kind: 'mssql-declare-exec',
      preambleSQL: declarations.length > 0 ? `DECLARE ${declarations.join(',\n        ')}` : '',
      setSQL: setStatements.join('\n'),
      callArgsSQL: execParams.join(',\n                '),
      simpleParamsSQL: simpleParams,
      suffix: uniqueSuffix,
    };
  }

  /**
   * Replay form of a CREATE for the SQL log (never executed): the same DECLARE/SET
   * block, then `IF NOT EXISTS (row with this PK) EXEC spCreate ELSE EXEC spUpdate`.
   *
   * The consolidated Metadata_Sync migrations are recordings of `mj sync push`, and a
   * push creates rows with fixed primary keys from `metadata/**`. Replaying an
   * unguarded create on a database where a push already created the row fails on the
   * primary key (MemberJunction/MJ#4503).
   *
   * Ownership contract: rows that flow through a recording are release-owned metadata,
   * so an existing row with the same primary key is converged to the recorded content
   * (overwrite, not skip). CodeGen emits spCreate and spUpdate with name-compatible
   * parameters (same names, optionality inverted for the PK and required columns), so
   * the update branch reuses the create's named argument list. One narrow exception to
   * "converges": a NOT NULL column with a non-NULL default whose value is left unset on
   * the recording (uniqueidentifier defaults are left to the server, see BaseEntity)
   * gets no `_Clear` companion, so the update's `ISNULL(@p, [col])` keeps the existing
   * value while the create would have applied the default. On a full MJ database that is
   * nine columns (e.g. AIAgent.OwnerUserID), and preserving the existing value there is
   * the safer reading.
   *
   * Entities without a generated update proc (AllowUpdateAPI, spUpdateGenerated,
   * VirtualEntity, the same test CodeGen applies) get the guard with no ELSE branch, so
   * the replay never names a proc that does not exist. Returns undefined when any
   * primary key value is not part of the call (the DB default would generate it, so
   * there is nothing to look up).
   */
  protected override RenderReplaySaveSQL(
    binding: SaveCallBinding,
    entity: BaseEntity,
    fieldValues: Map<EntityFieldInfo, unknown>,
  ): string | undefined {
    const saveBinding = this.asSaveBinding(binding, 'RenderReplaySaveSQL');
    const info = entity.EntityInfo;
    const pks = info.PrimaryKeys;
    if (pks.length === 0 || !pks.every((pk) => fieldValues.has(pk))) {
      return undefined;
    }
    const schema = info.SchemaName;
    const where = pks.map((pk) => `[${pk.Name}] = @${pk.CodeName}${saveBinding.suffix}`).join(' AND ');
    const createSpName = this.GetCreateUpdateSPName(entity, true);
    const createBranch = `IF NOT EXISTS (SELECT 1 FROM [${schema}].[${info.BaseTable}] WHERE ${where})\nBEGIN\n    EXEC [${schema}].${createSpName} ${saveBinding.callArgsSQL}\nEND`;
    const hasUpdateProc = info.AllowUpdateAPI && info.spUpdateGenerated && !info.VirtualEntity;
    const updateBranch = hasUpdateProc
      ? `\nELSE\nBEGIN\n    EXEC [${schema}].${this.GetCreateUpdateSPName(entity, false)} ${saveBinding.callArgsSQL}\nEND`
      : '';
    return RenderSaveSQL(`${this.renderDeclareSetHead(saveBinding)}${createBranch}${updateBranch}`, saveBinding.parameters, saveBinding.recordSuffix);
  }

  /**
   * Replay form of an UPDATE for the SQL log (never executed): `EXEC spUpdate` with only the
   * fields this save changed, plus the primary key. The update procs keep every column whose
   * parameter is not passed (`ISNULL(@p, [Col])`), so replaying the recording applies exactly
   * the change that was made and leaves the target's other columns — including settings a
   * consumer tuned on an MJ-owned row — alone. A field changed to NULL still carries its
   * `_Clear` companion (derived from the same map). A save whose changes touch no proc
   * parameter has nothing to replay, so it is logged as a comment. A hand-written update proc
   * (spUpdateGenerated off) makes no ISNULL promise, so it keeps the full-row form.
   */
  /**
   * Reads the target record's physical columns from `[schema].[BaseTable] WITH (UPDLOCK, ROWLOCK)`
   * inside the save transaction so concurrent writers serialize on the target row lock before
   * `spUpdate*` executes, without propagating update locks to joined lookup tables in `BaseView`.
   */
  protected override RenderLockedRowReadSQL(
    entityInfo: EntityInfo,
    pkWhereClause: string,
    columns: string[],
  ): string | null {
    if (columns.length === 0 || !pkWhereClause) {
      return null;
    }
    const selectCols = columns.map((c) => this.QuoteIdentifier(c)).join(', ');
    const tableRef = this.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.BaseTable || entityInfo.BaseView);
    return `SELECT ${selectCols} FROM ${tableRef} WITH (UPDLOCK, ROWLOCK) WHERE ${pkWhereClause}`;
  }

  protected override RenderReplayUpdateSQL(
    binding: SaveCallBinding,
    entity: BaseEntity,
    changedFieldValues: Map<EntityFieldInfo, unknown>,
  ): string | undefined {
    const saveBinding = this.asSaveBinding(binding, 'RenderReplayUpdateSQL');
    const info = entity.EntityInfo;
    if (!info.spUpdateGenerated) {
      return undefined;
    }
    if (changedFieldValues.size === 0) {
      const key = entity.PrimaryKey.ToString().replace(/[\r\n]+/g, ' ');
      return `-- ${info.Name} (${key}): saved with no field changes; nothing to replay`;
    }
    const params = new SaveParameterCollector();
    const changed = this.renderSaveCallBindingWithSuffix(entity, changedFieldValues, true, saveBinding.suffix, params);
    const spName = this.GetCreateUpdateSPName(entity, false);
    return RenderSaveSQL(`${this.renderDeclareSetHead(changed)}EXEC [${info.SchemaName}].${spName} ${changed.callArgsSQL}`, params.Parameters, saveBinding.recordSuffix);
  }

  /** `DECLARE ...\n\nSET ...\n\n` when the binding declares variables, else empty. */
  private renderDeclareSetHead(binding: Extract<SaveCallBinding, { kind: 'mssql-declare-exec' }>): string {
    return binding.preambleSQL ? `${binding.preambleSQL}\n\n${binding.setSQL}\n\n` : '';
  }

  /**
   * Wraps the bare SP-call binding with SQL Server's no-record-change save
   * shape: `DECLARE ... ; SET ... ; EXEC [schema].sp callArgs`. When
   * record-change tracking is on, this output is further wrapped by
   * `WrapSaveCallWithRecordChange`.
   *
   * When `returnContext.needsDatestampProjection` is true (either passed by
   * `GenericDatabaseProvider.GenerateSaveSQL` or resolved from `options`),
   * delegates to {@link ProjectSaveCallToDatestamps}.
   */
  protected override WrapSaveCallForResult(
    binding: SaveCallBinding,
    entity: BaseEntity,
    spName: string,
    options?: EntitySaveOptions,
    returnContext?: SaveReturnContext,
  ): SaveSQLFragment {
    const resolvedReturn = returnContext ?? this.ResolveSaveReturnContext(entity, options);
    if (resolvedReturn.needsDatestampProjection) {
      return this.ProjectSaveCallToDatestamps(binding, entity, spName, resolvedReturn);
    }
    const saveBinding = this.asSaveBinding(binding, 'WrapSaveCallForResult');
    const execSQL = `EXEC [${entity.EntityInfo.SchemaName}].${spName} ${saveBinding.callArgsSQL}`;
    return this.toSaveFragment(entity, `${this.renderDeclareSetHead(saveBinding)}${execSQL}`, saveBinding.parameters, saveBinding.recordSuffix);
  }

  /**
   * Captures the stored procedure's output into `@ResultTable` and projects only
   * `returnContext.datestampSelectColumnsSQL` (`SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM @ResultTable;`)
   * when a caller requests `SaveReturnMode: 'datestamps_only'` at runtime on an entity whose
   * compiled stored procedure returns the full row.
   */
  protected override ProjectSaveCallToDatestamps(
    binding: SaveCallBinding,
    entity: BaseEntity,
    spName: string,
    returnContext: SaveReturnContext,
  ): SaveSQLFragment {
    const saveBinding = this.asSaveBinding(binding, 'ProjectSaveCallToDatestamps');
    const execSQL = `EXEC [${entity.EntityInfo.SchemaName}].${spName} ${saveBinding.callArgsSQL}`;
    const resultTableColumnsSQL = this.getSaveResultTableColumnsSQL(entity.EntityInfo, returnContext);
    const sql = `${this.renderDeclareSetHead(saveBinding)}DECLARE @ResultTable TABLE (\n    ${resultTableColumnsSQL}\n);\n\nINSERT INTO @ResultTable\n${execSQL};\n\nSELECT ${returnContext.datestampSelectColumnsSQL} FROM @ResultTable;`;
    return this.toSaveFragment(entity, sql, saveBinding.parameters, saveBinding.recordSuffix);
  }

  /**
   * Wraps the save SQL with SQL Server's @ResultTable + inline
   * `spCreateRecordChange_Internal` EXEC pattern. The CONCAT-built `@ID`
   * inline supports composite-key entities.
   *
   * Consumes {@link SaveReturnContext} resolved by `GenericDatabaseProvider`:
   * - `@ResultTable` column declarations match the compiled stored procedure's return mode
   *   (`returnContext.spReturnsDatestampsOnly`).
   * - The final `SELECT` from `@ResultTable` uses `returnContext.finalSelectColumnsSQL`.
   */
  protected override WrapSaveCallWithRecordChange(
    _saveSQL: SaveSQLFragment,
    binding: SaveCallBinding,
    payload: RecordChangePayload,
    entity: BaseEntity,
    options?: EntitySaveOptions,
    returnContext?: SaveReturnContext,
  ): SaveSQLFragment {
    const saveBinding = this.asSaveBinding(binding, 'WrapSaveCallWithRecordChange');
    const params = new SaveParameterCollector(saveBinding.parameters);
    const spName = this.GetCreateUpdateSPName(entity, payload.type === 'Create');
    const concatPKIDString = `CONCAT(${entity.EntityInfo.PrimaryKeys
      .map((pk) => `'${pk.CodeName}','${CompositeKey.DefaultValueDelimiter}',[${pk.Name}]`)
      .join(`,'${CompositeKey.DefaultFieldDelimiter}',`)})`;

    const resolvedReturn = returnContext ?? this.ResolveSaveReturnContext(entity, options, payload.type === 'Create');

    // The snapshot is the row the procedure returned, when @ResultTable holds the whole row;
    // otherwise the payload's in-memory snapshot. Build the inline `EXEC spCreateRecordChange_Internal`
    // from the payload, referencing `@ID` (set below from the result table).
    const snapshotFromRow = this.BuildsFullRecordJSONFromResultRow(entity, resolvedReturn);
    const recordChangeEXEC = this.renderRecordChangeEXEC(
      entity.EntityInfo.Name,
      '@ID',
      payload,
      params,
      snapshotFromRow ? SQLServerDataProvider.resultRowSnapshotVariable : undefined,
    );
    const snapshotDeclareSQL = snapshotFromRow
      ? `DECLARE ${SQLServerDataProvider.resultRowSnapshotVariable} NVARCHAR(MAX) = (${this.renderResultRowSnapshotSelect(entity.EntityInfo)});`
      : '';

    const execSQL = `EXEC [${entity.EntityInfo.SchemaName}].${spName} ${saveBinding.callArgsSQL}`;
    const resultTableColumnsSQL = this.getSaveResultTableColumnsSQL(entity.EntityInfo, resolvedReturn);
    const finalSelectSQL = `SELECT ${resolvedReturn.finalSelectColumnsSQL} FROM @ResultTable;`;

    const sql = `
                    ${saveBinding.preambleSQL}

                    DECLARE @ResultTable TABLE (
                        ${resultTableColumnsSQL}
                    );

                    ${saveBinding.setSQL}

                    INSERT INTO @ResultTable
                    ${execSQL};

                    DECLARE @ID NVARCHAR(MAX);

                    SELECT @ID = ${concatPKIDString} FROM @ResultTable;

                    IF @ID IS NOT NULL
                    BEGIN
                        ${snapshotDeclareSQL}

                        ${recordChangeEXEC};
                    END;

                    ${finalSelectSQL}`;
    return this.toSaveFragment(entity, sql, params.Parameters, saveBinding.recordSuffix);
  }

  /**
   * `EXEC spCreateRecordChange_Internal …` for a payload. With `params`, each per-change value is
   * bound as a parameter typed from its Record Changes column, and the literal it replaces is kept
   * for the rendered form; without, the literals are written in directly. The entity name and change
   * type stay literal: they are constant for an entity and operation.
   */
  private renderRecordChangeEXEC(
    entityName: string,
    recordIDSQL: string,
    payload: RecordChangePayload,
    params?: SaveParameterCollector,
    fullRecordJSONSQL?: string,
  ): string {
    const bind = (fieldName: string, literal: string): string => (params ? params.AddField(this.recordChangeField(fieldName), literal) : literal);
    const lineageClause = payload.source === 'Restore'
      ? `,
                                                                                        @Source='Restore',
                                                                                        @RestoredFromID=${bind('RestoredFromID', `'${payload.restoredFromID}'`)},
                                                                                        @RestoreReason=${payload.restoreReason ? bind('RestoreReason', `N'${payload.restoreReason.replace(/'/g, "''")}'`) : 'NULL'}`
      : payload.source === 'Clone'
      ? `,
                                                                                        @Source='Clone',
                                                                                        @ChangeContext=${bind('ChangeContext', `N'${EscapeSQLString(payload.changeContext)}'`)}`
      : payload.source === 'Sync'
      ? `,
                                                                                        @Source='Sync',
                                                                                        @ChangeContext=${bind('ChangeContext', `N'${EscapeSQLString(payload.changeContext)}'`)}${payload.integrationID ? `,
                                                                                        @IntegrationID=${bind('IntegrationID', `'${payload.integrationID}'`)}` : ''}`
      : '';
    return `EXEC [${this.MJCoreSchemaName}].spCreateRecordChange_Internal @EntityName=N'${entityName}',
                                                                                        @EntityID='${payload.entityID}',
                                                                                        @RecordID=${recordIDSQL},
                                                                                        @UserID=${bind('UserID', `'${payload.userID}'`)},
                                                                                        @Type='${payload.type}',
                                                                                        @ChangesJSON=${bind('ChangesJSON', `N'${payload.changesJSON}'`)},
                                                                                        @ChangesDescription=${bind('ChangesDescription', `N'${payload.changesDescription}'`)},
                                                                                        @FullRecordJSON=${fullRecordJSONSQL ?? bind('FullRecordJSON', `N'${payload.fullRecordJSON}'`)},
                                                                                        @Status='Complete',
                                                                                        @Comments=null,
                                                                                        @SuppressReturn=1${lineageClause}`;
  }

  /** The batch variable a save's Record Change snapshot is built into from `@ResultTable`. */
  private static readonly resultRowSnapshotVariable = '@__mj_FullRecordJSON';

  /** `FOR JSON` select lists by entity, built once per entity metadata object. */
  private static readonly _resultRowSnapshotSelectCache = new WeakMap<EntityInfo, string>();

  /**
   * True when a save's Record Change snapshot can be built from the row its procedure returned:
   * `@ResultTable` holds the whole row (the compiled procedure does not return datestamps only), and
   * no column name contains a `.`, which `FOR JSON PATH` would turn into a nested object.
   *
   * Built from the returned row, the snapshot holds what the database stored: values another writer
   * committed to columns this save did not change, server-set timestamps and defaults, current
   * joined display values, and encrypted columns as their ciphertext.
   */
  protected override BuildsFullRecordJSONFromResultRow(entity: BaseEntity, returnContext: SaveReturnContext): boolean {
    return !returnContext.spReturnsDatestampsOnly && entity.EntityInfo.Fields.every((f) => !f.Name.includes('.'));
  }

  /**
   * `SELECT … FROM @ResultTable FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES`, one
   * column per entity field, each rendered as {@link renderResultRowSnapshotColumn} describes.
   */
  private renderResultRowSnapshotSelect(entityInfo: EntityInfo): string {
    const hiddenFields = GetAlwaysHiddenSnapshotFields(entityInfo.Name);
    if (hiddenFields.size === 0) {
      const cached = SQLServerDataProvider._resultRowSnapshotSelectCache.get(entityInfo);
      if (cached) {
        return cached;
      }
    }
    const columns = entityInfo.Fields.map((f) => {
      const expr = hiddenFields.has(f.Name.trim().toLowerCase())
        ? 'CAST(NULL AS NVARCHAR(1))'
        : this.renderResultRowSnapshotColumn(f);
      return `${expr} AS ${this.QuoteIdentifier(f.Name)}`;
    });
    const sql = `SELECT ${columns.join(', ')} FROM @ResultTable FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES`;
    if (hiddenFields.size === 0) {
      SQLServerDataProvider._resultRowSnapshotSelectCache.set(entityInfo, sql);
    }
    return sql;
  }

  /**
   * One `@ResultTable` column as the snapshot writes it, matching how a loaded entity serializes the
   * same value: date-times as UTC ISO-8601 with milliseconds and `Z` (MJ stores `datetime`/`datetime2`
   * as UTC), `bigint` as a string, binary as base64, and CLR types (which `FOR JSON` cannot serialize)
   * and unrecognized types as text.
   */
  private renderResultRowSnapshotColumn(field: EntityFieldInfo): string {
    const col = this.QuoteIdentifier(field.Name);
    switch (RecordChangeSnapshotColumnKindOf(field.Type, 'sqlserver')) {
      case 'utc-datetime':
        // `datetime` holds 1/300-second ticks (.997 is stored as .99667), which the driver rounds to the
        // millisecond; the finer types are truncated, as JavaScript's Date truncates them.
        return SQLServerDataProvider.isoMillisecondsUTC(
          `CAST(${col} AS ${field.Type.trim().toLowerCase() === 'datetime' ? 'datetime2(3)' : 'datetime2(7)'})`,
        );
      case 'offset-datetime':
        return SQLServerDataProvider.isoMillisecondsUTC(`CAST(SWITCHOFFSET(${col}, '+00:00') AS datetime2(7))`);
      case 'date':
        return `CONVERT(nvarchar(10), ${col}, 23) + 'T00:00:00.000Z'`;
      case 'time':
        return `'1970-01-01T' + CONVERT(nvarchar(8), ${col}, 108) + '.' + RIGHT('00' + CONVERT(nvarchar(3), DATEPART(millisecond, ${col})), 3) + 'Z'`;
      case 'bigint':
        return `CONVERT(nvarchar(20), ${col})`;
      case 'binary':
        return `CAST(${col} AS varbinary(max))`;
      case 'clr':
        return `${col}.ToString()`;
      case 'json':
      case 'text':
        return `CONVERT(nvarchar(max), ${col})`;
      default:
        return col;
    }
  }

  /**
   * `YYYY-MM-DDTHH:MM:SS.mmmZ` for a `datetime2` expression already in UTC. Style 126 drops the
   * fraction when it is zero, so the milliseconds are written separately, truncated as JavaScript's
   * `Date` truncates them. NULL stays NULL.
   */
  private static isoMillisecondsUTC(datetime2SQL: string): string {
    return `CONVERT(nvarchar(19), ${datetime2SQL}, 126) + '.' + RIGHT('00' + CONVERT(nvarchar(3), DATEPART(millisecond, ${datetime2SQL})), 3) + 'Z'`;
  }

  /** A field of `MJ: Record Changes`, whose column types type the Record Change parameters. */
  private recordChangeField(fieldName: string): EntityFieldInfo {
    const field = this.EntityByName('MJ: Record Changes')?.FieldByName(fieldName);
    if (!field) {
      throw new Error(`SQLServerDataProvider: field "${fieldName}" of "MJ: Record Changes" is not in the metadata`);
    }
    return field;
  }

  /**
   * Generates the value portion of a SET statement for a field
   * @param f The field info
   * @param value The value to set
   * @returns SQL value string
   */
  /**
   * Renders a value for a numeric field as a SQL number literal, keeping the caller's digits so a
   * high-precision decimal isn't rounded through a JS number. Throws for anything else: this text
   * goes into the save statement as written, and a value that isn't a number must not reach it.
   */
  protected static RenderNumberLiteral(value: unknown, fieldName: string): string {
    const raw = String(value).trim();
    if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(raw)) {
      throw new Error(`Invalid non-numeric value provided for numeric field ${fieldName}`);
    }
    return raw;
  }

  private generateSetStatementValue(f: EntityFieldInfo, value: any): string {
    if (f.IsBinaryFieldType) return this.FormatBinaryLiteral(f, value);
    let val: any = value;
    
    switch (f.TSType) {
      case EntityFieldTSType.Boolean:
        // check to see if the value is a string and if it is equal to true, if so, set the value to 1
        if (typeof value === 'string' && value.trim().toLowerCase() === 'true') val = 1;
        else if (typeof value === 'string' && value.trim().toLowerCase() === 'false') val = 0;
        else val = value ? 1 : 0;
        return val.toString();
        
      case EntityFieldTSType.String:
        // Handle string escaping for SET statements
        if (typeof val === 'string') {
          val = val.replace(/'/g, "''");
        }
        else if (typeof val === 'object' && val !== null) {
          // stringify the value
          val = JSON.stringify(val);
          // escape it
          val = val.replace(/'/g, "''");
        }
        return `${f.UnicodePrefix}'${val}'`;
        
      case EntityFieldTSType.Date:
        if (val !== null && val !== undefined) {
          if (typeof val === 'number') {
            // we have a timestamp - milliseconds since Unix Epoch
            val = new Date(val);
          } else if (typeof val === 'string') {
            // we have a string, attempt to convert it to a date object
            val = new Date(val);
          }
          val = val.toISOString(); // convert the date to ISO format for storage in the DB
        }
        return `'${val}'`;
        
      case EntityFieldTSType.Number:
        if (f.Type && (IsKeptAsInlineLiteral(f) || f.Type.trim().toLowerCase() === 'sysname')) {
          return val.toString();
        }
        return SQLServerDataProvider.RenderNumberLiteral(val, f.Name);
        
      default:
        // For other types, convert to string and quote if needed
        if (f.NeedsQuotes) {
          if (typeof val === 'string') {
            val = val.replace(/'/g, "''");
          }
          return `${f.UnicodePrefix}'${val}'`;
        }
        return val.toString();
    }
  }

  private generateSingleSPParam(f: EntityFieldInfo, value: string, isFirst: boolean, binaryLiteral?: string): string {
    if (f.IsBinaryFieldType) {
      const literal = value === null || value === undefined ? 'NULL' : (binaryLiteral ?? this.FormatBinaryLiteral(f, value));
      return `${isFirst ? '' : ',\n                '}@${f.CodeName}=${literal}`;
    }
    let sRet: string = '';
    let quotes: string = '';
    let val: any = value;

    switch (f.TSType) {
      case EntityFieldTSType.Boolean:
        // check to see if the value is a string and if it is equal to true, if so, set the value to 1
        if (typeof value === 'string' && value.trim().toLowerCase() === 'true') val = 1;
        else if (typeof value === 'string' && value.trim().toLowerCase() === 'false') val = 0;
        else val = value ? 1 : 0;
        break;
      case EntityFieldTSType.String:
        quotes = "'";
        break;
      case EntityFieldTSType.Date:
        quotes = "'";
        if (val !== null && val !== undefined) {
          if (typeof val === 'number') {
            // we have a timestamp - milliseconds since Unix Epoch
            // convert to a date
            val = new Date(val);
          } else if (typeof val === 'string') {
            // we have a string, attempt to convert it to a date object
            val = new Date(val);
          }
          val = val.toISOString(); // convert the date to ISO format for storage in the DB
        }
        break;
      default:
        break;
    }
    if (!isFirst) sRet += ',\n                ';

    sRet += `@${f.CodeName}=${this.packageSPParam(val, quotes, f.UnicodePrefix)}`;

    return sRet;
  }

  /**
   * Renders a binary field value as a T-SQL hexadecimal literal (`0x…`).
   *
   * A binary field's value in a `BaseEntity` is a base64 string. Outside a transaction group, a save
   * sends a binary value to SQL Server as a typed parameter (see `saveParameters.ts`). This literal is
   * used where the value appears in SQL text: the statement a transaction group executes, and the
   * rendered statement that is logged, captured into migrations and shown in errors. SQL Server has no
   * implicit conversion from a quoted string to `varbinary` — a quoted base64 value would either fail
   * or be stored as the bytes of its ASCII text — so the value is decoded and written as a hex literal,
   * which is unambiguous, needs no escaping and works on every SQL Server version. A byte array
   * (e.g. a Buffer set by server code) is accepted as well.
   *
   * @param field - The binary field being written; named in the error message.
   * @param value - Base64 string or byte array.
   * @returns The literal, e.g. `0x0A0B` (`0x` for zero bytes).
   * @throws Error when the value is neither a byte array nor valid base64, so a corrupt value fails
   *   the save instead of being stored as garbage.
   */
  /**
   * Largest binary value, in decoded bytes, that a save accepts.
   *
   * Every binary value a save writes is decoded and checked against this limit. Outside a
   * transaction group the value reaches SQL Server as a typed parameter (see `saveParameters.ts`).
   * A transaction group executes the rendered statement text, where the value is a `0x…` hex literal:
   * that batch is UTF-16, so the literal costs 4 bytes per blob byte, and SQL Server caps a batch at
   * 65,536 × the network packet size (256 MB at the default 4 KB). With Record Changes on an update
   * the same bytes also travel as base64 in `ChangesJSON` (old and new) and `FullRecordJSON`, and Node
   * holds the bytes and those strings at once. Above this limit the save fails here with a message
   * that says so, instead of a batch-size or memory error.
   */
  public static MaxInlineBinaryBytes: number = 32 * 1024 * 1024;

  private decodeBinaryFieldBytes(field: EntityFieldInfo, value: unknown): Buffer {
    const bytes = IsByteArray(value) ? value : TryBase64ToBytes(typeof value === 'string' ? value : null);
    if (!bytes) {
      throw new Error(`Field "${field.Name}" is binary (${field.Type}); its value must be a base64 string, but it is not valid base64`);
    }
    if (bytes.byteLength > SQLServerDataProvider.MaxInlineBinaryBytes) {
      throw new Error(
        `Field "${field.Name}" holds ${bytes.byteLength.toLocaleString()} bytes, more than the ${SQLServerDataProvider.MaxInlineBinaryBytes.toLocaleString()}-byte ` +
        `limit for a value inlined into a save batch (SQLServerDataProvider.MaxInlineBinaryBytes). Store large binary content through file storage, ` +
        `or raise the limit if the batch size and Record Changes cost are acceptable.`,
      );
    }
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  protected FormatBinaryLiteral(field: EntityFieldInfo, value: unknown): string {
    return `0x${this.decodeBinaryFieldBytes(field, value).toString('hex').toUpperCase()}`;
  }

  /**
   * Returns a string that packages the parameter value for the stored procedure call.
   * It will handle quoting the value based on the quoteString provided and will also handle null
   * values by returning 'NULL' as a string. Finally, the prefix is used for unicode fields to add the 'N' prefix if needed.
   * @param paramValue 
   * @param quoteString 
   * @param prefix 
   * @returns 
   */
  protected packageSPParam(paramValue: any, quoteString: string, unicodePrefix: string) {
    // Handle null/undefined first
    if (paramValue === null || paramValue === undefined) {
      return 'NULL';
    }
    
    let pVal: any;
    if (typeof paramValue === 'string') {
      if (quoteString === "'") 
        pVal = paramValue.replace(/'/g, "''");
      else if (quoteString === '"') 
        pVal = paramValue.replace(/"/g, '""');
      else 
        pVal = paramValue;
    } 
    else {
      pVal = paramValue;
    }

    return unicodePrefix + quoteString + pVal + quoteString;
  }

  protected GetLogRecordChangeSQL(
    newData: any,
    oldData: any,
    entityName: string,
    recordID: any,
    entityInfo: EntityInfo,
    type: 'Create' | 'Update' | 'Delete',
    user: UserInfo,
    wrapRecordIdInQuotes: boolean,
    restoreContext?: RestoreContext | null,
    cloneContext?: CloneContext | null,
    syncContext?: SyncContext | null,
  ) {
    return this.renderLogRecordChangeSQL(newData, oldData, entityName, recordID, entityInfo, type, user, wrapRecordIdInQuotes, restoreContext, cloneContext, undefined, syncContext);
  }

  /**
   * Renders the `spCreateRecordChange_Internal` call for `GetLogRecordChangeSQL` (literal form) and
   * for the delete batch (`params` supplied, so the payload values bind as typed inputs).
   */
  private renderLogRecordChangeSQL(
    newData: Record<string, unknown> | null,
    oldData: Record<string, unknown> | null,
    entityName: string,
    recordID: unknown,
    entityInfo: EntityInfo,
    type: 'Create' | 'Update' | 'Delete',
    user: UserInfo,
    wrapRecordIdInQuotes: boolean,
    restoreContext?: RestoreContext | null,
    cloneContext?: CloneContext | null,
    params?: SaveParameterCollector,
    syncContext?: SyncContext | null,
  ): string | null {
    // Dialect-agnostic payload assembly is hoisted into DatabaseProviderBase
    // so SQL Server and PostgreSQL share one implementation. We only render
    // the T-SQL EXEC wrapper here.
    const payload = this.BuildRecordChangePayload(
      newData,
      oldData,
      String(recordID),
      entityInfo,
      type,
      user,
      restoreContext,
      "'",
      cloneContext,
      false,
      syncContext,
    );
    if (!payload) return null;

    const recordIDSQL = wrapRecordIdInQuotes ? `N'${EscapeSQLString(String(recordID))}'` : String(recordID);
    const boundRecordID = params && wrapRecordIdInQuotes ? params.AddField(this.recordChangeField('RecordID'), recordIDSQL) : recordIDSQL;
    return this.renderRecordChangeEXEC(entityName, boundRecordID, payload, params);
  }
  /**
   * Implements the abstract BuildRecordChangeSQL from DatabaseProviderBase.
   * Delegates to GetLogRecordChangeSQL for T-SQL generation.
   */
  protected override BuildRecordChangeSQL(
    newData: Record<string, unknown> | null,
    oldData: Record<string, unknown> | null,
    entityName: string,
    recordID: string,
    entityInfo: EntityInfo,
    type: 'Create' | 'Update' | 'Delete',
    user: UserInfo,
    restoreContext?: RestoreContext | null,
    cloneContext?: CloneContext | null,
    syncContext?: SyncContext | null,
  ): { sql: string; parameters?: unknown[] } | null {
    const sql = this.GetLogRecordChangeSQL(newData, oldData, entityName, recordID, entityInfo, type, user, true, restoreContext, cloneContext, syncContext);
    if (sql) return { sql };
    return null;
  }

  /**
   * Generates the SQL statement for deleting an entity record
   * 
   * @param entity - The entity to delete
   * @param user - The user performing the delete
   * @returns The full SQL statement for deletion
   * @internal
   */
  protected GetDeleteSQL(entity: BaseEntity, user: UserInfo): string {
    const result = this.getDeleteSQLWithDetails(entity, user);
    return result.fullSQL;
  }

  /**
   * Generates the delete statement with both full SQL (including record changes) and simple SQL.
   * With `params`, primary-key and Record Change values are bound as `@p0, @p1, …` and their
   * literals are kept on the parameters for `RenderSaveSQL`.
   * For a TrackRecordChanges entity with CascadeDeletes, the full SQL runs the proc uncaptured and selects the key twice:
   * first whether the row existed (read by transaction groups), last whether it was deleted (read by direct execution).
   */
  private getDeleteSQLWithDetails(
    entity: BaseEntity,
    user: UserInfo,
    skipRecordChanges = false,
    params?: SaveParameterCollector,
  ): { fullSQL: string; simpleSQL: string } {
    const spName: string = entity.EntityInfo.spDelete ? entity.EntityInfo.spDelete : `spDelete${entity.EntityInfo.BaseTableCodeName}`;
    const pkRefs = entity.PrimaryKey.KeyValuePairs.map((kv) => {
      const f = entity.EntityInfo.FieldByName(kv.FieldName);
      if (!f) {
        throw new Error(`SQLServerDataProvider.getDeleteSQLWithDetails: primary key field "${kv.FieldName}" not found on "${entity.EntityInfo.Name}"`);
      }
      // Quoted keys are escaped by generateSetStatementValue; an unquoted (numeric) key must be a plain number.
      const literal = f.NeedsQuotes
        ? this.generateSetStatementValue(f, kv.Value)
        : SQLServerDataProvider.RenderKeyValueLiteral(kv.Value, false, f.Name, entity.EntityInfo.Name);
      // One reference per key, reused by every statement below that names the key.
      return { Field: f, Ref: params ? params.AddField(f, literal) : literal };
    });
    const sParams = pkRefs.map((pk) => `@${pk.Field.CodeName}=${pk.Ref}`).join(', ');
    const sSimpleSQL = `EXEC [${entity.EntityInfo.SchemaName}].[${spName}] ${sParams}`;

    let sSQL: string;
    if (entity.EntityInfo.TrackRecordChanges && !skipRecordChanges && entity.EntityInfo.Name.trim().toLowerCase() !== 'record changes') {
      // don't track changes for the record changes entity
      const oldData = this.RecordChangeDeleteSnapshot(entity, entity.GetAll(true)); // the OLD values, full width
      const sTableDeclare: string = entity.PrimaryKeys.map((pk) => {
        return `${pk.CodeName} ${pk.EntityFieldInfo.SQLFullType}`;
      }).join(', ');
      const sVariableDeclare: string = entity.PrimaryKeys.map((pk) => {
        return `@${pk.CodeName} ${pk.EntityFieldInfo.SQLFullType}`;
      }).join(', ');
      const sSelectDeclare: string = entity.PrimaryKeys.map((pk) => {
        return `@${pk.CodeName}=${pk.CodeName}`;
      }).join(', ');
      const sIF: string = entity.PrimaryKeys.map((pk) => {
        return `@${pk.CodeName} IS NOT NULL`;
      }).join(' AND ');
      const sCombinedPrimaryKey: string = entity.PrimaryKey.ToConcatenatedString();
      const sReturnList: string = entity.PrimaryKeys.map((pk) => {
        return `@${pk.CodeName} AS [${pk.Name}]`;
      }).join(', ');
      const recordChangeSQL = this.renderLogRecordChangeSQL(
        null /*pass in null for new data for deleted records*/,
        oldData,
        entity.EntityInfo.Name,
        sCombinedPrimaryKey,
        entity.EntityInfo,
        'Delete',
        user,
        true,
        entity.RestoreContext,
        entity.CloneContext,
        params,
        entity.SyncContext,
      );
      if (entity.EntityInfo.CascadeDeletes) {
        // A cascading spDelete EXECs other procs (spUpdate* to null references, spDelete* for
        // children) and each emits its own result set, spUpdate*'s being the full row. Capturing the
        // call with INSERT INTO @ResultTable EXEC takes every one of them, so the first full row fails
        // with error 213. Run the proc uncaptured instead and judge success by whether the row is
        // gone. The key is selected first (transaction groups read the first result set) and last
        // (direct execution reads the last, see ValidateDeleteResult); NULL when nothing was deleted.
        // The checks read the base view, not the table: runtime logins hold SELECT on base views
        // only, and for a soft-delete entity the view hides the row spDelete just soft-deleted.
        const sView = `[${entity.EntityInfo.SchemaName}].[${entity.EntityInfo.BaseView}]`;
        const sWhere = pkRefs.map((pk) => `[${pk.Field.Name}]=${pk.Ref}`).join(' AND ');
        const sKeyWhen = (flag: string) => pkRefs.map((pk) => `CASE WHEN ${flag} = 1 THEN ${pk.Ref} END AS [${pk.Field.Name}]`).join(', ');
        sSQL = `
                    DECLARE @MJDeleteRowExisted BIT = CASE WHEN EXISTS (SELECT 1 FROM ${sView} WHERE ${sWhere}) THEN 1 ELSE 0 END;
                    SELECT ${sKeyWhen('@MJDeleteRowExisted')};

                    IF @MJDeleteRowExisted = 1
                        ${sSimpleSQL};

                    DECLARE @MJDeleteRowDeleted BIT = CASE WHEN @MJDeleteRowExisted = 1 AND NOT EXISTS (SELECT 1 FROM ${sView} WHERE ${sWhere}) THEN 1 ELSE 0 END;
                    IF @MJDeleteRowDeleted = 1
                    BEGIN
                        ${recordChangeSQL};
                    END;

                    SELECT ${sKeyWhen('@MJDeleteRowDeleted')}`;
        return { fullSQL: sSQL, simpleSQL: sSimpleSQL };
      }
      sSQL = `
                    IF OBJECT_ID('tempdb..#ResultTable') IS NOT NULL
                        DROP TABLE #ResultTable;

                    DECLARE @ResultTable TABLE (
                        ${sTableDeclare}
                    );

                    INSERT INTO @ResultTable
                    ${sSimpleSQL};

                    DECLARE ${sVariableDeclare};
                    SELECT ${sSelectDeclare} FROM @ResultTable;
                    IF ${sIF}
                    BEGIN
                        ${recordChangeSQL};
                    END;

                    SELECT ${sReturnList}`;
    } else {
      // no record change tracking
      // just delete the record
      sSQL = sSimpleSQL;
    }
    return { fullSQL: sSQL, simpleSQL: sSimpleSQL };
  }

  /**************************************************************************/
  // START ---- DatabaseProviderBase Override Hooks (Phase 2)
  /**************************************************************************/

  // GenerateSaveSQL is now inherited from GenericDatabaseProvider — the
  // dialect-driven concrete builder. overlappingChangeData for ISA
  // propagation is populated by the inherited method via `extraData`.
  // SS-specific save composition lives in CoerceSaveFieldValue /
  // RenderSaveCallBinding / WrapSaveCallForResult /
  // WrapSaveCallWithRecordChange (see this file's "Save Grammar" section
  // above). See plans/sp-save-builder-generic-layer-refactor.md (rev 4).

  protected override GenerateDeleteSQL(entity: BaseEntity, user: UserInfo, options?: EntityDeleteOptions): DeleteSQLResult {
    const params = new SaveParameterCollector();
    const sqlDetails = this.getDeleteSQLWithDetails(entity, user, options?.SkipRecordChanges === true, params);
    const fragment = this.toSaveFragment(entity, sqlDetails.fullSQL, params.Parameters, '');
    let cachedSimpleSQL: string | undefined;
    return {
      fullSQL: fragment.sql,
      get simpleSQL(): string {
        if (cachedSimpleSQL === undefined) {
          cachedSimpleSQL = RenderSaveSQL(sqlDetails.simpleSQL, params.Parameters, '');
        }
        return cachedSimpleSQL;
      },
      parameters: fragment.parameters ?? null,
      get literalSQL(): string | undefined {
        return fragment.literalSQL;
      },
    };
  }

  protected override OnSuspendRefresh(): void {
    this._refreshSuspendCount++;
  }

  protected override OnResumeRefresh(): void {
    if (this._refreshSuspendCount === 0) {
      LogError('SQLServerDataProvider.OnResumeRefresh called with no matching OnSuspendRefresh; ignored');
      return;
    }
    this._refreshSuspendCount--;
    if (this._refreshSuspendCount === 0) {
      const waiters = this._refreshResumeWaiters;
      this._refreshResumeWaiters = [];
      waiters.forEach((resume) => resume());
    }
  }

  protected override GetTransactionExtraData(_entity: BaseEntity): Record<string, unknown> {
    return { dataSource: this._pool };
  }

  protected override ValidateDeleteResult(
    entity: BaseEntity,
    rawResult: Record<string, unknown>[],
    entityResult: BaseEntityResult,
  ): boolean {
    if (!rawResult || rawResult.length === 0) return false;
    // SQL Server CASCADE deletes can return multiple result sets (array of arrays)
    const isMultipleResultSets = Array.isArray(rawResult[0]);
    const deletedRecord = isMultipleResultSets
      ? (rawResult[rawResult.length - 1] as unknown as Record<string, unknown>[])[0]
      : rawResult[0];
    for (const key of entity.PrimaryKeys) {
      if (key.Value !== deletedRecord[key.Name]) {
        entityResult.Message = `Transaction failed to commit, record with primary key ${key.Name}=${key.Value} not found`;
        return false;
      }
    }
    return true;
  }

  /**************************************************************************/
  // END ---- DatabaseProviderBase Override Hooks (Phase 2)
  /**************************************************************************/

    /**************************************************************************/
  // END ---- IEntityDataProvider
  /**************************************************************************/

  /**************************************************************************/
  // START ---- IMetadataProvider
  /**************************************************************************/

  /**
   * SQL Server-specific datetime field adjustments.
   *
   * SQL Server's `datetime2` and `datetime` types store values without timezone info.
   * The mssql driver creates Date objects using local timezone interpretation, which is
   * incorrect when the server stores UTC. This method adjusts dates back to UTC.
   *
   * For `datetimeoffset`, the driver sometimes mishandles timezone info (detected via
   * `NeedsDatetimeOffsetAdjustment()`), requiring similar correction.
   */
  protected override async AdjustDatetimeFields(
    rows: Record<string, unknown>[],
    datetimeFields: EntityFieldInfo[],
    entityInfo: EntityInfo,
  ): Promise<Record<string, unknown>[]> {
    const needsAdjustment = await this.NeedsDatetimeOffsetAdjustment();

    // Precompute each field's name + lowercased SQL type ONCE rather than calling
    // field.Type.toLowerCase() up to 3x per field per row. The rows are freshly produced
    // by the driver query and owned by this pipeline, so we adjust them in place instead
    // of allocating a `{ ...row }` shallow copy for every row.
    const specs = datetimeFields.map((f) => ({ name: f.Name, kind: f.Type.toLowerCase() }));

    for (const row of rows) {
      for (const spec of specs) {
        const fieldValue = row[spec.name];
        if (fieldValue === null || fieldValue === undefined) continue;

        if (spec.kind === 'datetime2') {
          if (typeof fieldValue === 'string') {
            if (!fieldValue.includes('Z') && !fieldValue.includes('+') && !fieldValue.includes('-')) {
              row[spec.name] = new Date(fieldValue.replace(' ', 'T') + 'Z');
            } else {
              row[spec.name] = new Date(fieldValue);
            }
          } else if (fieldValue instanceof Date) {
            const timezoneOffsetMs = fieldValue.getTimezoneOffset() * 60 * 1000;
            row[spec.name] = new Date(fieldValue.getTime() + timezoneOffsetMs);
          }
        } else if (spec.kind === 'datetimeoffset') {
          if (typeof fieldValue === 'string') {
            row[spec.name] = new Date(fieldValue);
          } else if (fieldValue instanceof Date && needsAdjustment) {
            const timezoneOffsetMs = fieldValue.getTimezoneOffset() * 60 * 1000;
            row[spec.name] = new Date(fieldValue.getTime() + timezoneOffsetMs);
          }
        } else if (spec.kind === 'datetime') {
          if (fieldValue instanceof Date) {
            const timezoneOffsetMs = fieldValue.getTimezoneOffset() * 60 * 1000;
            row[spec.name] = new Date(fieldValue.getTime() + timezoneOffsetMs);
          }
        }
      }
    }

    return rows;
  }


  /**
   * Static method for executing SQL with proper handling of connections and logging.
   * This is the single point where all SQL execution happens in the entire class.
   * 
   * @param query - SQL query to execute
   * @param parameters - Query parameters
   * @param context - Execution context containing pool, transaction, and logging functions
   * @param options - Options for SQL execution
   * @returns Promise<sql.IResult<any>> - Query result
   * @private
   */

  /**
   * Internal SQL execution method for instance calls - routes queries based on transaction state
   * - Queries without transactions execute directly (allowing parallelism)
   * - Queries within transactions go through the instance queue (ensuring serialization)
   */
  private async _internalExecuteSQLInstance(
    query: string,
    parameters: any,
    context: SQLExecutionContext,
    options?: InternalSQLOptions
  ): Promise<sql.IResult<any>> {
    // If no transaction is active, execute directly without queuing
    // This allows maximum parallelism for non-transactional queries
    if (!context.transaction) {
      return executeSQLCore(query, parameters, context, options);
    }
    
    // For transactional queries, use the instance queue to ensure serialization
    // This prevents EREQINPROG errors when multiple queries try to use the same transaction
    this.initializeQueueProcessor();
    const queue = this.ensureSqlQueue();
    const enqueuedDiagnosticContext = options?.diagnosticContext ?? GetDiagnosticContext();
    const effectiveOptions: InternalSQLOptions | undefined = enqueuedDiagnosticContext
      ? { ...options, diagnosticContext: enqueuedDiagnosticContext }
      : options;
    return new Promise<sql.IResult<any>>((resolve, reject) => {
      queue.next({
        kind: 'query',
        query,
        parameters,
        context,
        options: effectiveOptions,
        // Ours if it is the ambient handle now, or was one that has since ended: a caller holding
        // the old handle after its commit must be told so, not sent to mssql for ENOTBEGUN.
        ambient: context.transaction === this._transaction || (!!context.transaction && this._endedHandles.has(context.transaction)),
        resolve,
        reject,
      });
    });
  }

  /**
   * Static SQL execution method - for static methods like ExecuteSQLWithPool
   * Static methods don't have access to instance queues, so they execute directly
   * Transactions are not supported in static context
   */
  private static async _internalExecuteSQLStatic(
    query: string,
    parameters: any,
    context: SQLExecutionContext,
    options?: InternalSQLOptions
  ): Promise<sql.IResult<any>> {
    if (context.transaction) {
      throw new Error('Transactions are not supported in static SQL execution context. Use instance methods for transactional queries.');
    }
    
    // Static calls always execute directly (no queue needed since no transactions)
    return executeSQLCore(query, parameters, context, options);
  }

  private _boundLogSqlStatement?: SQLExecutionContext['logSqlStatement'];
  private _boundClearTransaction?: () => void;
  private _boundPrepareSameBatchRLSStamp?: SQLExecutionContext['PrepareSameBatchRLSStamp'];

  private getBoundPrepareSameBatchRLSStamp(): NonNullable<SQLExecutionContext['PrepareSameBatchRLSStamp']> {
    if (!this._boundPrepareSameBatchRLSStamp) {
      this._boundPrepareSameBatchRLSStamp = (
        sqlText: string,
        contextUser: UserInfo | null | undefined,
        options?: object & { description?: string; isMutation?: boolean; stampUserAudit?: boolean },
        inTransaction?: boolean
      ) => this.PrepareSameBatchRLSStamp(sqlText, contextUser, options, inTransaction);
    }
    return this._boundPrepareSameBatchRLSStamp;
  }

  /**
   * Internal centralized method for executing SQL queries with consistent transaction and connection handling.
   * This method ensures proper request object creation and management to avoid concurrency issues,
   * particularly when using transactions where multiple operations may execute in parallel.
   * 
   * @private
   * @param query - The SQL query to execute
   * @param parameters - Optional parameters for the query (array for positional, object for named)
   * @param connectionSource - Optional specific connection source (pool, transaction, or request)
   * @param loggingOptions - Optional logging configuration
   * @returns Promise<sql.IResult<any>> - The raw mssql result object
   * 
   * @remarks
   * - Always creates a new Request object for each query to avoid "EREQINPROG" errors
   * - Handles both positional (?) and named (@param) parameter styles
   * - Uses the ambient transaction when the caller is part of it (#4786), otherwise uses connection pool
   * - Handles SQL logging in parallel with query execution
   * - Provides automatic retry with pool connection if transaction fails
   * 
   * @throws {Error} Rethrows any SQL execution errors after logging
   */
  private async _internalExecuteSQL(
    query: string,
    parameters?: any,
    connectionSource?: sql.ConnectionPool | sql.Transaction | sql.Request,
    loggingOptions?: {
      description?: string;
      ignoreLogging?: boolean;
      isMutation?: boolean;
      stampUserAudit?: boolean;
      simpleSQLFallback?: string;
      literalSQL?: string;
      contextUser?: UserInfo;
      /** Run on the pool even while an ambient transaction is open (see ExecuteSQLOptions). */
      ignoreAmbientTransaction?: boolean;
      /** Cancel the statement on the server after this many milliseconds (see ExecuteSQLOptions). */
      timeoutMs?: number;
    }
  ): Promise<sql.IResult<any>> {
    // Handle the connectionSource parameter for backwards compatibility
    // If a specific source is provided, we'll pass it as the transaction (if it's a transaction)
    // or ignore it if it's a pool/request (since we'll use our own pool)
    let transaction: sql.Transaction | null = null;
    
    if (connectionSource instanceof sql.Transaction) {
      transaction = connectionSource;
    } else if (!connectionSource && !loggingOptions?.ignoreAmbientTransaction && this.IsCallerInAmbientTransaction()) {
      // A caller outside the open transaction's scope runs on the pool as if none were open (#4786).
      this.AssertAmbientTransactionUsable();
      transaction = this._transaction;
    }
    
    const shouldLogSql = !loggingOptions?.ignoreLogging && (
      this.HasActiveSqlLoggingSessions ||
      Object.prototype.hasOwnProperty.call(this, '_logSqlStatement') ||
      Object.getPrototypeOf(this) !== SQLServerDataProvider.prototype
    );
    if (shouldLogSql && !this._boundLogSqlStatement) {
      this._boundLogSqlStatement = this._logSqlStatement.bind(this);
    }
    if (!this._boundClearTransaction) {
      this._boundClearTransaction = () => {
        this._transaction = null;
      };
    }

    // Create the execution context
    const context: SQLExecutionContext = {
      pool: this._pool,
      transaction: transaction,
      logSqlStatement: shouldLogSql ? this._boundLogSqlStatement : undefined,
      clearTransaction: this._boundClearTransaction,
      EnableRLSSessionStamping: this.EnableRLSSessionStamping,
      PrepareSameBatchRLSStamp: (this.EnableRLSSessionStamping || this.ShouldStampUserAuditOnWrites)
        ? this.getBoundPrepareSameBatchRLSStamp()
        : undefined,
    };
    
    // Convert logging options to internal format
    const internalSkipMode = GetInternalRLSSessionStampSkipMode(loggingOptions);
    const options: InternalSQLOptions | undefined = loggingOptions ? {
      description: loggingOptions.description,
      ignoreLogging: loggingOptions.ignoreLogging,
      isMutation: loggingOptions.isMutation,
      stampUserAudit: loggingOptions.stampUserAudit,
      get simpleSQLFallback(): string | undefined {
        return loggingOptions.simpleSQLFallback;
      },
      get literalSQL(): string | undefined {
        return loggingOptions.literalSQL;
      },
      contextUser: loggingOptions.contextUser,
      // A statement inside a transaction follows the transaction's limits (see ExecuteSQLOptions).
      timeoutMs: transaction ? undefined : loggingOptions.timeoutMs,
    } : undefined;
    if (options && internalSkipMode !== null) {
      MarkInternalRLSSessionStampSkip(options, internalSkipMode);
    }
    
    // Delegate to instance method
    return this._internalExecuteSQLInstance(query, parameters, context, options);
  }

  /**
   * This method can be used to execute raw SQL statements outside of the MJ infrastructure.
   * *CAUTION* - use this method with great care.
   * @param query
   * @param parameters - Named parameters: an object (`{ name: value }`, referenced `@name`), or a list of
   *   `NamedQueryParameter` / `TypedQueryParameter`. A plain array of values is the LEGACY positional form:
   *   it binds `@p0..@pN` and rewrites every `?` in `query`, a `?` inside a string literal, quoted
   *   identifier or comment included, so it is only safe for statement text with no other `?`.
   * @returns
   */
  public async ExecuteSQL(
    query: string,
    parameters: any = null,
    options?: ExecuteSQLOptions,
    contextUser?: UserInfo,
  ): Promise<any> {
    try {
      // Use internal method with logging options
      // Pass connectionSource if provided (used by IS-A chain orchestration for shared transactions)
      const execOpts = {
        description: options?.description,
        ignoreLogging: options?.ignoreLogging,
        isMutation: options?.isMutation,
        stampUserAudit: options?.stampUserAudit,
        get simpleSQLFallback(): string | undefined {
          return options?.simpleSQLFallback;
        },
        get literalSQL(): string | undefined {
          return options?.literalSQL;
        },
        contextUser: contextUser,
        ignoreAmbientTransaction: options?.ignoreAmbientTransaction,
        timeoutMs: options?.timeoutMs,
      };
      const skipMode = GetInternalRLSSessionStampSkipMode(options);
      if (skipMode !== null) {
        MarkInternalRLSSessionStampSkip(execOpts, skipMode);
      }
      const result = await this._internalExecuteSQL(query, parameters, options?.connectionSource, execOpts);
      
      // Return recordset for consistency with TypeORM behavior
      // If multiple recordsets, return recordsets array
      return result.recordsets && Array.isArray(result.recordsets) && result.recordsets.length > 1 ? result.recordsets : result.recordset;
    } catch (e) {
      // Error already logged by _internalExecuteSQL
      throw e; // force caller to handle
    }
  }

  /**
   * Describes the first result set of `sqlText` with `sys.dm_exec_describe_first_result_set` (mode 2):
   * names, order, exact types, nullability and the view or table column each pass-through column
   * comes from. SQL Server compiles the statement without executing it. A statement the server
   * cannot compile gives a failure carrying the server's message.
   */
  public override async DescribeStatement(sqlText: string, contextUser?: UserInfo): Promise<DescribeStatementResult> {
    try {
      const rows: SQLServerDescribeRow[] = await this.ExecuteSQL(
        SQLSERVER_DESCRIBE_SQL,
        [new TypedQueryParameter('tsql', 'nvarchar(max)', sqlText)],
        { description: 'DescribeStatement', ignoreLogging: true },
        contextUser,
      );
      return MapSQLServerDescribeRows(rows);
    } catch (e) {
      return DescribeStatementFailure(e instanceof Error ? e.message : String(e));
    }
  }

  // ─── Colocated vector host (IColocatedVectorHost) ────────────────
  // Lets a colocated vector provider (e.g. SQLServerVectorDatabase, SQL Server 2025 native
  // vectors) store and query vectors in THIS database, reusing this connection — instead of
  // opening a separate pool to a remote vector store.

  public get ColocatedDialect(): DatabasePlatform {
    return 'sqlserver';
  }

  public get ColocatedSchema(): string {
    return this.MJCoreSchemaName;
  }

  /**
   * Execute a parameterized statement for a colocated vector provider against this connection.
   * Positional params bind to `@p0..@pN` (handled by {@link ExecuteSQL}'s array path), so the
   * colocated provider emits `@p0`-style placeholders. Returns the recordset rows.
   */
  public async RunColocatedSQL<T = Record<string, unknown>>(sqlText: string, params?: ReadonlyArray<unknown>): Promise<T[]> {
    const rows = await this.ExecuteSQL(sqlText, params ? [...params] : null);
    return (Array.isArray(rows) ? rows : []) as T[];
  }

  /**
   * Static helper method for executing SQL queries on an external connection pool.
   * This method is designed to be used by generated code where a connection pool
   * is passed in from the context. It returns results as arrays for consistency
   * with the expected behavior in generated resolvers.
   *
   * @param pool - The mssql ConnectionPool to execute the query on
   * @param query - The SQL query to execute
   * @param parameters - Optional parameters for the query
   * @returns Promise<any[]> - Array of results (empty array if no results)
   */
  public static async ExecuteSQLWithPool(pool: sql.ConnectionPool, query: string, parameters?: any, contextUser?: UserInfo): Promise<any[]> {
    try {
      const context = SQLServerDataProvider.createStaticPoolExecutionContext(pool, null, 'ExecuteSQLWithPool');

      // Create options
      const options: InternalSQLOptions = {
        description: 'ExecuteSQLWithPool',
        ignoreLogging: false,
        isMutation: false,
        contextUser: contextUser
      };

      // Use the static execution method
      const result = await SQLServerDataProvider._internalExecuteSQLStatic(query, parameters, context, options);

      // Always return array for consistency
      return result.recordset || [];
    } catch (e) {
      // Error already logged by _internalExecuteSQLStatic
      throw e;
    }
  }

  /**
   * Builds a {@link SQLExecutionContext} for static pool/transaction helpers, inheriting native
   * RLS session stamping configuration from `Metadata.Provider` when active so callers never
   * bypass stamping or inherit stale `SESSION_CONTEXT`.
   */
  private static createStaticPoolExecutionContext(
    pool: sql.ConnectionPool,
    transaction: sql.Transaction | null,
    defaultDescription: string
  ): SQLExecutionContext {
    const globalProvider = Metadata.Provider; // global-provider-ok: static pool helpers read process-wide RLS stamping configuration
    const activeSqlProvider =
      globalProvider instanceof SQLServerDataProvider &&
      (globalProvider.EnableRLSSessionStamping || globalProvider.ShouldStampUserAuditOnWrites)
        ? globalProvider
        : null;

    return {
      pool,
      transaction,
      logSqlStatement: async (q, p, d, i, m, s, u) => {
        await GenericDatabaseProvider.LogSQLStatement(q, p, d || defaultDescription, m || false, s, u);
      },
      EnableRLSSessionStamping: activeSqlProvider?.EnableRLSSessionStamping === true,
      PrepareSameBatchRLSStamp: activeSqlProvider
        ? (sqlText, user, opts, inTx) => activeSqlProvider.PrepareSameBatchRLSStamp(sqlText, user, opts, inTx)
        : undefined,
    };
  }

  /**
   * Builds the combined SQL statement and bound parameter map/list for a multi-query batch.
   *
   * When multiple statements in the batch pass `NamedQueryParameter[]` or `TypedQueryParameter[]`
   * with the same parameter name and identical value/type (such as RunView's `[dataSQL, countSQL, aggregateSQL]`),
   * they share the single `@name` declaration without rewriting the query text.
   * If a subsequent statement in the batch binds the same parameter name to a *different* value or SQL type,
   * the colliding parameter is scoped to `q{queryIndex}_{name}` and rewritten outside string literals,
   * quoted identifiers, and SQL comments so independent statements in a batch never overwrite or shadow each other.
   */
  private static buildBatchExecutionPayload(
    queries: string[],
    parameters?: unknown[][],
  ): { batchSQL: string; effectiveBatchParams: Record<string, unknown> | RowFilterBoundParameter[] } {
    let batchSQL = '';
    const batchParameters: Record<string, unknown> = {};
    const boundListParameters: RowFilterBoundParameter[] = [];
    const boundParameterNames = new Set<string>();
    const boundMeta = new Map<string, { value: unknown; sqlType?: string }>();
    let globalParamIndex = 0;

    queries.forEach((query, queryIndex) => {
      let processedQuery = query;

      if (parameters && parameters[queryIndex]) {
        const queryParams = parameters[queryIndex];
        const isBoundList =
          Array.isArray(queryParams) &&
          queryParams.length > 0 &&
          queryParams.every(p => p instanceof TypedQueryParameter || p instanceof NamedQueryParameter);
        if (isBoundList) {
          const boundItems = queryParams as RowFilterBoundParameter[];
          const localNames = new Set(boundItems.map(p => p.Name));
          for (const p of boundItems) {
            const sqlType = p instanceof TypedQueryParameter ? p.SQLType : undefined;
            const existing = boundMeta.get(p.Name);
            if (!existing) {
              boundParameterNames.add(p.Name);
              boundMeta.set(p.Name, { value: p.Value, sqlType });
              boundListParameters.push(p);
              batchParameters[p.Name] = p.Value;
            } else if (Object.is(existing.value, p.Value) && existing.sqlType === sqlType) {
              // Identical name, value, and SQL type across batched statements — share @Name directly
            } else {
              const scopedName = SQLServerDataProvider.allocateScopedBatchParamName(
                queryIndex,
                p.Name,
                boundParameterNames,
                localNames,
              );
              boundParameterNames.add(scopedName);
              boundMeta.set(scopedName, { value: p.Value, sqlType });
              boundListParameters.push(
                sqlType !== undefined
                  ? new TypedQueryParameter(scopedName, sqlType, p.Value)
                  : new NamedQueryParameter(scopedName, p.Value),
              );
              batchParameters[scopedName] = p.Value;
              processedQuery = GenericDatabaseProvider.RewriteSqlParameterReferences(
                processedQuery,
                p.Name,
                scopedName,
                SQLServerDataProvider._dialectInstance,
              );
            }
          }
        } else if (Array.isArray(queryParams)) {
          // Handle positional parameters
          queryParams.forEach((value) => {
            const paramName = `p${globalParamIndex}`;
            batchParameters[paramName] = value;
            globalParamIndex++;
          });
          // Replace ? placeholders with parameter names
          let localParamIndex = globalParamIndex - queryParams.length;
          processedQuery = processedQuery.replace(/\?/g, () => `@p${localParamIndex++}`);
        } else if (typeof queryParams === 'object') {
          // Handle named parameters - prefix with query index to avoid conflicts
          for (const [key, value] of Object.entries(queryParams)) {
            const paramName = `q${queryIndex}_${key}`;
            batchParameters[paramName] = value;
            // Replace parameter references in query
            // `key` is a caller-supplied parameter name, so it is DATA on both
            // sides. Escaped before interpolation because a `$` in it acts as an
            // end-anchor — the pattern then matches nothing, the placeholder is
            // never rewritten, and mssql fails with "Must declare the scalar
            // variable" while batchParameters holds the prefixed name. Carried
            // through a replacement function for the same reason on the other
            // side. Sibling of the escapeRegExp fix in PostgreSQLDataProvider.
            // See issue #3171.
            const prefixed = `@${paramName}`;
            processedQuery = processedQuery.replace(
              new RegExp(`@${EscapeRegExpLiteral(key)}\\b`, 'g'),
              () => prefixed,
            );
          }
        }
      }

      batchSQL += processedQuery;
      if (queryIndex < queries.length - 1) {
        batchSQL += ';\n';
      }
    });

    const effectiveBatchParams =
      boundListParameters.length > 0 && boundListParameters.length === boundParameterNames.size && globalParamIndex === 0
        ? boundListParameters
        : batchParameters;

    return { batchSQL, effectiveBatchParams };
  }

  private static allocateScopedBatchParamName(
    queryIndex: number,
    baseName: string,
    boundNames: ReadonlySet<string>,
    localNames: ReadonlySet<string>,
  ): string {
    const candidate = `q${queryIndex}_${baseName}`;
    if (!boundNames.has(candidate) && !localNames.has(candidate)) {
      return candidate;
    }
    let suffix = 1;
    while (
      boundNames.has(`q${queryIndex}_${suffix}_${baseName}`) ||
      localNames.has(`q${queryIndex}_${suffix}_${baseName}`)
    ) {
      suffix++;
    }
    return `q${queryIndex}_${suffix}_${baseName}`;
  }

  /**
   * Static method to execute a batch of SQL queries using a provided connection source.
   * This allows the batch logic to be reused from external contexts like TransactionGroup.
   * All queries are combined into a single SQL statement and executed together within
   * the same connection/transaction context for optimal performance.
   *
   * @param connectionSource - Either a sql.ConnectionPool, sql.Transaction, or sql.Request to use for execution
   * @param queries - Array of SQL queries to execute
   * @param parameters - Optional array of parameter arrays, one for each query
   * @returns Promise<any[][]> - Array of result arrays, one for each query
   */
  public static async ExecuteSQLBatchStatic(
    connectionSource: sql.ConnectionPool | sql.Transaction | sql.Request,
    queries: string[],
    parameters?: any[][],
    contextUser?: UserInfo,
  ): Promise<any[][]> {
    try {
      const { batchSQL, effectiveBatchParams } = SQLServerDataProvider.buildBatchExecutionPayload(queries, parameters);

      // Create execution context for batch SQL
      let pool: sql.ConnectionPool;
      let transaction: sql.Transaction | null = null;
      
      if (connectionSource instanceof sql.Request) {
        throw new Error('Request objects are not supported for batch execution. Use ConnectionPool or Transaction.');
      } else if (connectionSource instanceof sql.Transaction) {
        transaction = connectionSource;
        // Get pool from transaction's internal connection
        pool = (connectionSource as any)._pool || (connectionSource as any).parent;
        if (!pool) {
          throw new Error('Unable to get connection pool from transaction');
        }
      } else if (connectionSource instanceof sql.ConnectionPool) {
        pool = connectionSource;
      } else {
        throw new Error('Invalid connection source type');
      }
      
      // Create context for executeSQLCore inheriting active RLS session stamping configuration
      const context = SQLServerDataProvider.createStaticPoolExecutionContext(pool, transaction, 'Batch execution');
      
      // Execute using the centralized core function
      const result = await executeSQLCore(batchSQL, effectiveBatchParams, context, {
        description: 'Batch execution',
        ignoreLogging: false,
        isMutation: false,
        contextUser: contextUser
      });
      
      // Return array of recordsets - one for each query
      // Handle both single and multiple recordsets
      if (result.recordsets && Array.isArray(result.recordsets)) {
        return result.recordsets;
      } else if (result.recordset) {
        return [result.recordset];
      } else {
        return [];
      }
    } catch (e) {
      // Error already logged by _internalExecuteSQLStatic
      throw e;
    }
  }

  /**
   * Executes multiple SQL queries in a single batch for optimal performance.
   * All queries are combined into a single SQL statement and executed together.
   * This is particularly useful for bulk operations where you need to execute
   * many similar queries and want to minimize round trips to the database.
   *
   * @param queries - Array of SQL queries to execute
   * @param parameters - Optional array of parameter arrays, one for each query
   * @param options - Optional execution options for logging and description
   * @returns Promise<any[][]> - Array of result arrays, one for each query
   */
  public async ExecuteSQLBatch(
    queries: string[],
    parameters?: any[][],
    options?: ExecuteSQLBatchOptions,
    contextUser?: UserInfo,
  ): Promise<any[][]> {
    try {
      // A batch joins the ambient transaction only when the caller opted in (default) AND is in
      // its scope (#4786) — a caller outside that scope runs on the pool as if none were open. A
      // read that does not join it cannot autocommit anything on the pool, which is what the
      // doomed-transaction assert protects; skip the assert for that case too (#4514).
      const joinsAmbient = !options?.ignoreAmbientTransaction && this.IsCallerInAmbientTransaction();
      if (joinsAmbient) {
        this.AssertAmbientTransactionUsable();
      }
      const { batchSQL, effectiveBatchParams } = SQLServerDataProvider.buildBatchExecutionPayload(queries, parameters);

      return await this.executeBatchText(batchSQL, effectiveBatchParams, joinsAmbient, options, contextUser);
    } catch (e) {
      LogError(e);
      throw e;
    }
  }

  /**
   * Runs `queries` as one batch whose statements all reference the same `parameters` (the bound
   * row-filter values of one RunView: its data, count and aggregate statements carry the same
   * WHERE). The parameters are declared once for the batch, under their own names, so the batch
   * text is the same for every user.
   */
  protected override async ExecuteSQLBatchWithSharedParameters(
    queries: string[],
    parameters: RowFilterBoundParameter[],
    options?: ExecuteSQLBatchOptions,
    contextUser?: UserInfo,
  ): Promise<Record<string, unknown>[][]> {
    try {
      const joinsAmbient = !options?.ignoreAmbientTransaction && this.IsCallerInAmbientTransaction();
      if (joinsAmbient) {
        this.AssertAmbientTransactionUsable();
      }
      return await this.executeBatchText(queries.join(';\n'), parameters, joinsAmbient, options, contextUser);
    } catch (e) {
      LogError(e);
      throw e;
    }
  }

  /**
   * Row-filter values bind as `@rls_p<n>` NVARCHAR(4000) parameters. A fixed declared length keeps
   * the `sp_executesql` signature the same for every user (an inferred one is the value's length);
   * a longer value stays literal.
   */
  protected override CreateRowFilterParameterBinder(_startIndex: number = 0): RowFilterParameterCollector | null {
    return new RowFilterParameterCollector((index, value) => value.length > 4000
      ? null
      : { Placeholder: `@rls_p${index}`, Parameter: new TypedQueryParameter(`rls_p${index}`, 'nvarchar(4000)', value) });
  }

  /** Executes one batch text with its parameters and returns one recordset per statement. */
  private async executeBatchText(
    batchSQL: string,
    batchParameters: Record<string, unknown> | RowFilterBoundParameter[],
    joinsAmbient: boolean,
    options: ExecuteSQLBatchOptions | undefined,
    contextUser: UserInfo | undefined,
  ): Promise<any[][]> {
    // Create execution context
    const context: SQLExecutionContext = {
      pool: this._pool,
      transaction: joinsAmbient ? this._transaction : null,
      logSqlStatement: this._logSqlStatement.bind(this),
      clearTransaction: () => {
        this._transaction = null;
      },
      EnableRLSSessionStamping: this.EnableRLSSessionStamping,
      PrepareSameBatchRLSStamp: (this.EnableRLSSessionStamping || this.ShouldStampUserAuditOnWrites)
        ? this.getBoundPrepareSameBatchRLSStamp()
        : undefined,
    };

    const batchExecOpts: InternalSQLOptions = {
      description: options?.description || 'Batch execution',
      ignoreLogging: options?.ignoreLogging || false,
      isMutation: options?.isMutation || false,
      contextUser: contextUser,
    };
    const batchSkipMode = GetInternalRLSSessionStampSkipMode(options);
    if (batchSkipMode !== null) {
      MarkInternalRLSSessionStampSkip(batchExecOpts, batchSkipMode);
    }
    // Execute using instance method (which handles queue for transactions)
    const result = await this._internalExecuteSQLInstance(batchSQL, batchParameters, context, batchExecOpts);

    // Return array of recordsets - one for each query
    // Handle both single and multiple recordsets
    if (result.recordsets && Array.isArray(result.recordsets)) {
      return result.recordsets;
    } else if (result.recordset) {
      return [result.recordset];
    } else {
      return [];
    }
  }

  /**
   * Determines whether the database driver requires adjustment for datetimeoffset fields.
   * This method performs an empirical test on first use to detect if the driver (e.g., mssql)
   * incorrectly handles timezone information in datetimeoffset columns.
   *
   * @returns {Promise<boolean>} True if datetimeoffset values need timezone adjustment, false otherwise
   *
   * @example
   * ```typescript
   * const provider = new SQLServerDataProvider();
   * if (await provider.NeedsDatetimeOffsetAdjustment()) {
   *   console.log('Driver requires datetimeoffset adjustment');
   * }
   * ```
   *
   * @remarks
   * Some database drivers (notably TypeORM) incorrectly interpret SQL Server's datetimeoffset
   * values as local time instead of respecting the timezone offset. This method detects
   * this behavior by inserting a known UTC time and checking if it's retrieved correctly.
   * The test is performed only once and the result is cached for performance.
   */
  public async NeedsDatetimeOffsetAdjustment(): Promise<boolean> {
    // If we've already run the test, return the cached result
    if (this._datetimeOffsetTestComplete) {
      return this._needsDatetimeOffsetAdjustment;
    }

    // A recent probe failed: keep its safe default until the backoff passes, rather than re-probing
    // (and logging the failure again) on every call while the database is unreachable.
    const failedAt = SQLServerDataProvider._datetimeOffsetTestFailedAt;
    if (failedAt !== null && Date.now() - failedAt < SQLServerDataProvider.DATETIMEOFFSET_PROBE_RETRY_MS) {
      return this._needsDatetimeOffsetAdjustment;
    }

    // Deduplicate concurrent tests across per-request provider instances
    if (!SQLServerDataProvider._datetimeOffsetTestPromise) {
      SQLServerDataProvider._datetimeOffsetTestPromise = this.testDatetimeOffsetHandling().finally(() => {
        SQLServerDataProvider._datetimeOffsetTestPromise = null;
      });
    }
    await SQLServerDataProvider._datetimeOffsetTestPromise;
    return this._needsDatetimeOffsetAdjustment;
  }

  /**
   * Tests how the database driver handles datetimeoffset fields.
   * This empirical test determines if we need to adjust for incorrect timezone handling.
   */
  private async testDatetimeOffsetHandling(): Promise<void> {
    try {
      const testQuery = `
        DECLARE @TestTable TABLE (
            TestDateTime datetimeoffset NOT NULL
        );

        -- Insert 1/1/1900 at 11:00 AM UTC
        INSERT INTO @TestTable (TestDateTime)
        VALUES ('1900-01-01 11:00:00.0000000 +00:00');

        -- Select and return the row
        SELECT TestDateTime FROM @TestTable;
      `;

      const result = await this.ExecuteSQL(
        testQuery,
        null,
        MarkInternalRLSSessionStampSkip({ description: 'DatetimeOffset handling test' }, 'clear-only')
      );
      if (result && result.length > 0) {
        const testDate = result[0].TestDateTime;

        // Expected: January 1, 1900 at 11:00 AM UTC
        const expectedUTCHours = 11;

        if (testDate instanceof Date) {
          // Get the UTC hours from the returned date
          const actualUTCHours = testDate.getUTCHours();

          // If the UTC hours don't match, the driver is incorrectly handling timezone
          if (actualUTCHours !== expectedUTCHours) {
            this._needsDatetimeOffsetAdjustment = true;
            console.warn(
              `SQLServerDataProvider: Detected incorrect datetimeoffset handling. Expected UTC hour: ${expectedUTCHours}, got: ${actualUTCHours}. Enabling automatic adjustment.`,
            );
          } else {
            this._needsDatetimeOffsetAdjustment = false;
          }
        } else {
          // If it's not a Date object, log for debugging
          console.log('SQLServerDataProvider: Unexpected datetimeoffset test result type:', typeof testDate, testDate);
        }
      }

      // Mark the test as complete
      this._datetimeOffsetTestComplete = true;
      SQLServerDataProvider._datetimeOffsetTestFailedAt = null;
    } catch (e) {
      // If the test fails, log the error but don't prevent initialization
      console.error('SQLServerDataProvider: Failed to test datetimeoffset handling:', e);
      // Default to assuming adjustment is needed for safety on this provider,
      // but leave _datetimeOffsetTestComplete false so a call after the backoff retries.
      this._needsDatetimeOffsetAdjustment = true;
      SQLServerDataProvider._datetimeOffsetTestFailedAt = Date.now();
    }
  }

  /**
   * Builds a UNION ALL query that probes each child entity's view for a
   * record with the given primary key. Returns the first match (disjoint
   * subtypes guarantee at most one result) unless used with overlapping
   * subtypes.
   *
   * Always probes child entity `BaseView`s (never `BaseTable`) so the runtime SQL
   * identity — which has SELECT only on views — can execute it and soft-deleted rows
   * stay hidden automatically.
   */
  protected override BuildChildDiscoverySQL(
    childEntities: EntityInfo[],
    recordPKValue: string
  ): string {
    const dialect = this.getDialect();
    const pkValueLit = dialect.QuoteStringLiteral(recordPKValue);
    const aliasName = dialect.QuoteColumnAlias('EntityName');

    const unionParts = childEntities
      .filter(child => child.PrimaryKeys.length > 0)
      .map(child => {
        const schema = child.SchemaName || this.MJCoreSchemaName || '__mj';
        const sourceRef = dialect.QuoteSchema(schema, child.BaseView);
        const pkRef = dialect.QuoteIdentifier(child.FirstPrimaryKey.Name); // first-pk-ok: IS-A child shares its parent's single-column key by design
        const nameLit = dialect.QuoteStringLiteral(child.Name);
        return `SELECT ${nameLit} AS ${aliasName} FROM ${sourceRef} WHERE ${pkRef} = ${pkValueLit}`;
      });

    if (unionParts.length === 0) return '';
    return unionParts.join(' UNION ALL ');
  }

  protected override BuildChildDiscoveryParameterizedSQL(
    childEntities: EntityInfo[],
    recordPKValue: string
  ): { sql: string; parameters?: unknown[] } {
    const keyedChildren = childEntities.filter(child => child.PrimaryKeys.length > 0);
    if (keyedChildren.length === 0) {
      return { sql: '' };
    }

    const dialect = this.getDialect();
    const pkField = keyedChildren[0].FirstPrimaryKey; // first-pk-ok: IS-A child shares its parent's single-column key by design
    const bound = this.BindTypedOrNamedKeyParameter(
      dialect,
      pkField,
      recordPKValue,
      pkField?.NeedsQuotes ?? true,
      pkField?.Name ?? 'ID',
      keyedChildren[0].Name,
      0
    );
    const aliasName = dialect.QuoteColumnAlias('EntityName');

    const unionParts = keyedChildren.map(child => {
      const schema = child.SchemaName || this.MJCoreSchemaName || '__mj';
      const sourceRef = dialect.QuoteSchema(schema, child.BaseView);
      const pkRef = dialect.QuoteIdentifier(child.FirstPrimaryKey.Name); // first-pk-ok: IS-A child shares its parent's single-column key by design
      const nameLit = dialect.QuoteStringLiteral(child.Name);
      return `SELECT ${nameLit} AS ${aliasName} FROM ${sourceRef} WHERE ${pkRef} = ${bound.placeholder}`;
    });

    return {
      sql: unionParts.join(' UNION ALL '),
      parameters: [bound.parameter],
    };
  }

  protected override BuildChildDiscoveryBatchSQL(
    childEntities: EntityInfo[],
    recordPKValues: string[]
  ): string {
    if (recordPKValues.length === 0) return '';
    const dialect = this.getDialect();
    const inList = recordPKValues.map(v => dialect.QuoteStringLiteral(v)).join(', ');
    const aliasEntityName = dialect.QuoteColumnAlias('EntityName');
    const aliasRecordPK = dialect.QuoteColumnAlias('RecordPK');
    const aliasPriority = dialect.QuoteColumnAlias('Priority');

    const unionParts = childEntities
      .filter(child => child.PrimaryKeys.length > 0)
      .map((child, idx) => {
        const schema = child.SchemaName || this.MJCoreSchemaName || '__mj';
        const sourceRef = dialect.QuoteSchema(schema, child.BaseView);
        const pkRef = dialect.QuoteIdentifier(child.FirstPrimaryKey.Name); // first-pk-ok: IS-A shared key
        const nameLit = dialect.QuoteStringLiteral(child.Name);
        return `SELECT ${nameLit} AS ${aliasEntityName}, CAST(${pkRef} AS NVARCHAR(255)) AS ${aliasRecordPK}, ${idx + 1} AS ${aliasPriority} FROM ${sourceRef} WHERE ${pkRef} IN (${inList})`;
      });

    if (unionParts.length === 0) return '';
    return unionParts.join(' UNION ALL ');
  }

  /**************************************************************************
   * IS-A Overlapping Subtype — Record Change Propagation
   *
   * When saving through one branch of an overlapping hierarchy, propagate
   * ancestor-level Record Change entries to all active sibling branches.
   * Executes as a single SQL batch within the active IS-A transaction.
   **************************************************************************/

  /**
   * Propagates Record Change entries to sibling branches of an overlapping IS-A parent.
   * Called from Save() after a successful save of an entity with AllowMultipleSubtypes.
   * Generates a single SQL batch that creates Record Change entries for all child entities
   * (and their sub-trees) except the active branch that triggered this parent save.
   *
   * @param parentInfo The overlapping parent entity's metadata
   * @param changeData The diff data (changesJSON and changesDescription) from the save
   * @param pkValue The shared primary key value
   * @param userId The ID of the user performing the save
   * @param activeChildEntityName The child entity that initiated this parent save (skipped).
   *        Undefined when saving the parent directly — all children get propagated to.
   * @param transaction The active IS-A transaction, or undefined for standalone saves
   */
  /**
   * Generates a single block of T-SQL for one sibling entity in the Record Change
   * propagation batch. Uses SELECT...FOR JSON to get the full record, then
   * conditionally inserts a Record Change entry via spCreateRecordChange_Internal.
   */
  protected override BuildSiblingRecordChangeSQL(
    varName: string,
    entityInfo: EntityInfo,
    safeChangesJSON: string,
    safeChangesDesc: string,
    safePKValue: string,
    safeUserId: string,
    source?: RecordChangeSource,
    changeContext?: string | null,
    integrationID?: string | null,
  ): string {
    const schema = entityInfo.SchemaName || '__mj';
    const view = entityInfo.BaseView;
    const pkName = entityInfo.FirstPrimaryKey.Name; // first-pk-ok: IS-A sibling shares the parent's single-column key; safePKValue is that one value
    const safeEntityName = entityInfo.Name.replace(/'/g, "''");

    const recordID = entityInfo.PrimaryKeys
      .map(pk => `${pk.CodeName}${CompositeKey.DefaultValueDelimiter}${safePKValue}`)
      .join(CompositeKey.DefaultFieldDelimiter);

    const lineageClause = source === 'Clone'
      ? `,
        @Source='Clone',
        @ChangeContext=N'${EscapeSQLString(changeContext)}'`
      : source === 'Sync'
      ? `,
        @Source='Sync',
        @ChangeContext=N'${EscapeSQLString(changeContext)}'${integrationID ? `,
        @IntegrationID='${EscapeSQLString(integrationID)}'` : ''}`
      : '';

    return `
DECLARE ${varName} NVARCHAR(MAX) = (
    SELECT * FROM [${schema}].[${view}] WHERE [${pkName}] = '${safePKValue}'
    FOR JSON PATH, WITHOUT_ARRAY_WRAPPER
);
IF ${varName} IS NOT NULL
    EXEC [${this.MJCoreSchemaName}].spCreateRecordChange_Internal
        @EntityName=N'${safeEntityName}',
        @EntityID='${entityInfo.ID}',
        @RecordID=N'${recordID}',
        @UserID='${safeUserId}',
        @Type='Update',
        @ChangesJSON=N'${safeChangesJSON}',
        @ChangesDescription=N'${safeChangesDesc}',
        @FullRecordJSON=${varName},
        @Status='Complete',
        @Comments=NULL,
        @SuppressReturn=1${lineageClause};`;
  }

  protected override get HasPhysicalTransaction(): boolean {
    return !!this._transaction;
  }

  protected override async BeginPhysicalTransaction(): Promise<void> {
    // Assign `_transaction` only after begin() resolves so concurrent ExecuteSQL
    // never sees an un-begun handle. Begin/commit/rollback themselves serialize
    // on GenericDatabaseProvider.WithTransactionLock.
    if (this._transaction) {
      throw new Error('Transaction state corrupted: BeginPhysicalTransaction with an existing handle');
    }
    const transaction = new sql.Transaction(this._pool);
    await transaction.begin();
    this._transaction = transaction;
    this.setTransactionActiveState(true);
  }

  /**
   * Internal mssql transaction interface to safely inspect `_activeRequest` without `any`.
   */
  private async waitForActiveRequest(timeoutMs = this._activeRequestWaitMs): Promise<void> {
    if (!this._transaction) {
      return;
    }
    const tx = this._transaction as InternalMSSQLTransaction;
    if (!tx._activeRequest) {
      return;
    }
    if (await this.activeRequestEnded(this._transaction, timeoutMs)) {
      return;
    }
    // Do NOT fall through to commit: with a request still in flight mssql rejects it
    // ("Can't commit transaction. There is a request in progress."), which names a symptom rather than
    // the cause. Commit runs INSIDE the serial queue, so a request can only still be here if it
    // bypassed the queue; say that (#4447).
    throw new Error(
      `A request is still in flight on the transaction after ${timeoutMs}ms; it did not go through ` +
      `the instance SQL queue. Await every query issued on the transaction before committing or rolling back.`
    );
  }

  /**
   * Waits up to `timeoutMs` for the request in flight on `transaction`. Returns false when it is still
   * running. A transaction the server ended has nothing in flight.
   */
  private async activeRequestEnded(transaction: sql.Transaction, timeoutMs: number): Promise<boolean> {
    const tx = transaction as InternalMSSQLTransaction;
    const start = Date.now();
    while (tx._activeRequest && !tx._aborted) {
      if (Date.now() - start > timeoutMs) {
        return false;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
    return true;
  }

  /**
   * Cancels the request still in flight on `transaction` and waits until the driver releases it, so the
   * transaction can be rolled back and its connection returned to the pool. Works on the handle it is
   * given, because abandon clears the ambient handle first.
   * @returns True when a request was cancelled.
   */
  private async cancelActiveRequest(transaction: sql.Transaction): Promise<boolean> {
    const tx = transaction as InternalMSSQLTransaction;
    const active = tx._activeRequest;
    if (!active || tx._aborted) {
      return false;
    }
    LogError('A request was still in flight when its transaction had to be rolled back; cancelling it. Await every query issued on the transaction before ending it.');
    active.cancel();
    if (!(await this.activeRequestEnded(transaction, this._cancelledRequestWaitMs))) {
      throw new Error(`The request in flight on the transaction did not stop within ${this._cancelledRequestWaitMs}ms of being cancelled, so the transaction could not be rolled back.`);
    }
    return true;
  }

  /**
   * Rolls `transaction` back. A cancel can make the server end the transaction by itself; the driver has
   * then already returned the connection, and its EABORT answer means there is nothing left to undo.
   */
  private async rollbackHandle(transaction: sql.Transaction, afterCancel: boolean): Promise<void> {
    try {
      await transaction.rollback();
    } catch (e) {
      const code = e && typeof e === 'object' && 'code' in e ? String(e.code) : '';
      if (!afterCancel || code !== 'EABORT') {
        throw e;
      }
    }
  }

  /**
   * Runs `action` on `handle` from INSIDE the instance SQL queue, so it executes only after every
   * query enqueued before it has finished, and before anything enqueued after it (#4454). Replaces
   * the drain-then-act sequence of #4448, which left a microtask window between the drain returning
   * and the action starting in which a newly enqueued query could still race the handle. `handle` is
   * passed explicitly because abandon nulls the ambient handle BEFORE enqueuing its rollback, so
   * that queued ambient queries behind it are rejected rather than run on the doomed handle.
   */
  private enqueueTransactionAction(description: string, handle: sql.Transaction, run: () => Promise<void>): Promise<void> {
    this.initializeQueueProcessor();
    const queue = this.ensureSqlQueue();
    return new Promise<void>((resolve, reject) => {
      queue.next({ kind: 'action', description, handle, run, resolve, reject });
    });
  }

  protected override async CommitPhysicalTransaction(): Promise<void> {
    if (!this._transaction) {
      throw new Error('No active transaction to commit');
    }
    const transaction = this._transaction;
    await this.enqueueTransactionAction('commit', transaction, async () => {
      try {
        await this.waitForActiveRequest();
        await this.clearRLSSessionContextOnTransaction(transaction);
        await transaction.commit();
      } finally {
        this._endedHandles.add(transaction);
      }
      this._transaction = null;
      this.setTransactionActiveState(false);
    });
  }

  protected override async AbandonPhysicalTransaction(): Promise<void> {
    const stale = this._transaction;
    if (stale) {
      this._endedHandles.add(stale);
    }
    this._transaction = null;
    this.setTransactionActiveState(false);
    if (stale) {
      try {
        await this.enqueueTransactionAction('abandon', stale, async () => {
          const cancelled = await this.cancelActiveRequest(stale);
          await this.clearRLSSessionContextOnTransaction(stale);
          await this.rollbackHandle(stale, cancelled);
        });
      } catch (e) {
        const code = e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '';
        if (code !== 'EABORT') {
          LogError('AbandonPhysicalTransaction: rollback of doomed handle failed', undefined, e);
        }
      }
    }
  }

  protected override async RollbackPhysicalTransaction(): Promise<void> {
    if (!this._transaction) {
      throw new Error('No active transaction to rollback');
    }
    const transaction = this._transaction;
    try {
      await this.enqueueTransactionAction('rollback', transaction, async () => {
        try {
          await this.activeRequestEnded(transaction, this._activeRequestWaitMs);
          const cancelled = await this.cancelActiveRequest(transaction);
          await this.clearRLSSessionContextOnTransaction(transaction);
          await this.rollbackHandle(transaction, cancelled);
        } finally {
          this._endedHandles.add(transaction);
          if (this._transaction === transaction) {
            this._transaction = null;
            this.setTransactionActiveState(false);
          }
        }
      });
    } finally {
      if (this._transaction === transaction) {
        this._transaction = null;
        this.setTransactionActiveState(false);
      }
    }
  }

  protected override async OnBeginFailedAtDepthZero(): Promise<void> {
    await this.AbandonPhysicalTransaction();
  }

  /**
   * Defense-in-depth cleanup: clears all `mj.*` `SESSION_CONTEXT` keys on a transaction's
   * dedicated connection right before `commit()` / `rollback()` returns the connection to the
   * pool (SQL Server `SESSION_CONTEXT` is session-scoped and survives `ROLLBACK`). Best-effort:
   * if the transaction is already doomed/aborted (`XACT_STATE() = -1`), errors are ignored and
   * every subsequent `ExecuteSQL` call through this provider still overwrites all 11 keys.
   */
  private async clearRLSSessionContextOnTransaction(transaction: sql.Transaction): Promise<void> {
    if (!this.EnableRLSSessionStamping && !this.ShouldStampUserAuditOnWrites) {
      return;
    }
    try {
      const req = new sql.Request(transaction);
      const { PrefixSQL, Parameters } = this.EnableRLSSessionStamping
        ? BuildSQLServerSessionStampPrefix(EMPTY_RLS_SESSION_STAMP)
        : BuildSQLServerUserAuditStampPrefix(null, false);
      BindSQLServerSessionStampParameters(req, Parameters);
      await req.query(PrefixSQL);
    } catch {
      // Doomed or already-aborted transaction; subsequent ExecuteSQL calls still overwrite session keys.
    }
  }

  /**
   * Override RefreshIfNeeded to skip refresh when a transaction is active
   * This prevents conflicts between metadata refresh operations and active transactions
   * @param providerToUse - passed through to the base implementation
   * @param bypassMinCheckInterval - passed through; event-driven callers (a metadata change notice
   *   from another server) set it so the check throttle cannot drop their check. Dropping the
   *   arguments here used to discard it.
   * @returns Promise<boolean> - true if refresh was performed, false if skipped or no refresh needed
   */
  public async RefreshIfNeeded(providerToUse?: IMetadataProvider, bypassMinCheckInterval?: boolean): Promise<boolean> {
    // Only skip for an active transaction when metadata reads would join it. Since #4514,
    // `datasetReadsOnPool('MJ_Metadata')` routes status and metadata reads onto the connection
    // pool (`ignoreAmbientTransaction: true`) whenever `!this.MetadataReadsJoinTransaction`, so an
    // unrelated ambient transaction on the global provider (e.g. a scheduled job writing rows)
    // must not drop a peer metadata notice or scheduled check.
    if (this.IsTransactionActive && this.MetadataReadsJoinTransaction) {
      LogStatus('Skipping metadata refresh - transaction is active');
      return false;
    }

    return super.RefreshIfNeeded(providerToUse, bypassMinCheckInterval);
  }

  override get FileSystemProvider(): IFileSystemProvider {
    if (!this._fileSystemProvider) this._fileSystemProvider = new NodeFileSystemProvider();

    return this._fileSystemProvider;
  }

  /**
   * Returns the currently active physical `mssql.Transaction` handle managed by this provider,
   * or `null` when no physical transaction is open.
   */
  public get ActiveTransactionHandle(): sql.Transaction | null {
    return this._transaction ?? null;
  }

  /**
   * Executes a `mssql` request callback against `transaction`, serialized through this provider's
   * transaction SQL queue when `transaction` is the provider's active transaction handle.
   */
  public async ExecuteOnTransactionHandle<TRow>(
    transaction: sql.Transaction,
    description: string,
    run: (tx: sql.Transaction) => Promise<sql.IResult<TRow>>,
  ): Promise<sql.IResult<TRow>> {
    if (this._endedHandles.has(transaction)) {
      throw new Error(
        'The ambient transaction ended before this TransactionGroup request ran. ' +
        'Await every query issued on the transaction before committing or rolling back.'
      );
    }
    if (transaction !== this._transaction) {
      return run(transaction);
    }
    let result!: sql.IResult<TRow>;
    await this.enqueueTransactionAction(description, transaction, async () => {
      await this.waitForActiveRequest();
      if (this._endedHandles.has(transaction) || transaction !== this._transaction) {
        throw new Error(
          'The ambient transaction ended before this TransactionGroup request ran. ' +
          'Await every query issued on the transaction before committing or rolling back.'
        );
      }
      result = await run(transaction);
    });
    return result;
  }

  public async CreateTransactionGroup(): Promise<TransactionGroupBase> {
    return new SQLServerTransactionGroup(this);
  }

  /**************************************************************************/
  // END ---- IMetadataProvider
  /**************************************************************************/
  protected get Metadata(): IMetadataProvider {
    return this;
  }
}

/** Global-store key MJServer's `ExtendConnectionPoolWithQuery()` reads its `pool.query()` executor from. */
const POOL_QUERY_EXECUTOR_STORE_KEY = '___MJ_SQLSERVER_EXECUTE_WITH_POOL___';

/**
 * Registers the RLS-aware `pool.query()` executor for `ExtendConnectionPoolWithQuery()` unless a
 * host already registered one. Runs at module load, so a pool extended before any provider is
 * configured still routes through the stamped execution path, and again from `Config()`. The
 * static method is read at call time, so a later patch of it (the PostgreSQL bridge in MJServer's
 * `serve()`) applies.
 */
function registerPoolQueryExecutorIfMissing(): void {
  const globalStore = GetGlobalObjectStore();
  if (globalStore && !globalStore[POOL_QUERY_EXECUTOR_STORE_KEY]) {
    globalStore[POOL_QUERY_EXECUTOR_STORE_KEY] = (
      pool: sql.ConnectionPool,
      query: string,
      parameters?: unknown[]
    ): Promise<Array<Record<string, unknown>>> =>
      SQLServerDataProvider.ExecuteSQLWithPool(pool, query, parameters) as Promise<Array<Record<string, unknown>>>;
  }
}

registerPoolQueryExecutorIfMissing();
