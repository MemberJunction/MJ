import sql from 'mssql';
import {
  EMPTY_RLS_SESSION_STAMP,
  FormatRLSBooleanSessionValue,
  type InternalRLSSkipMode,
  RLS_SESSION_KEYS,
  type RLSSessionStamp,
  type RLSStampSQLParameter,
  ValidateRLSSessionStampLengths,
} from '@memberjunction/core';

/**
 * SQL Server `SESSION_CONTEXT` stores values as `sql_variant` (maximum 8,000 bytes = 4,000 UTF-16
 * code units in `NVARCHAR(4000)`). Passing `NVARCHAR(MAX)` raises a `sql_variant` type-clash error.
 * For `mj.role_ids` (36-char UUIDs + commas), this supports up to ~108 roles per user.
 */
export const MAX_SQLSERVER_SESSION_CONTEXT_CHARS = 4000; // SQL Server sql_variant 8000-byte ceiling (4000 NVARCHAR chars, ~108 UUID roles)

/**
 * Reserved T-SQL parameter names bound alongside every stamped batch.
 */
export const SQLSERVER_RLS_PARAM_NAMES = Object.freeze({
  UserID: '__mj_rls_user_id',
  RoleIDs: '__mj_rls_role_ids',
  UserEmail: '__mj_rls_user_email',
  ScopeResourceID: '__mj_rls_scope_resource_id',
  ScopeResourceType: '__mj_rls_scope_resource_type',
  ActingOrganizationID: '__mj_rls_acting_org_id',
  ActingPersonID: '__mj_rls_acting_person_id',
  ActingScopeID: '__mj_rls_acting_scope_id',
  SupportScopeUserID: '__mj_rls_support_scope_user_id',
  SupportScopeConversationID: '__mj_rls_support_scope_conv_id',
  IsAnonymous: '__mj_rls_is_anonymous',
} as const);

export interface SQLServerRLSSessionParameter {
  readonly Name: string;
  readonly Key: string;
  readonly Value: string | null;
}

export interface SQLServerRLSSessionStampBatch {
  readonly PrefixSQL: string;
  readonly SuffixSQL?: string;
  readonly Parameters: ReadonlyArray<SQLServerRLSSessionParameter>;
}

/**
 * Builds the lightweight single-key `EXEC sys.sp_set_session_context` batch wrapper for
 * `mj.user_id` used on write paths when native RLS enforcement is `'off'` and at least one
 * loaded entity tracks CodeGen user-audit columns (`__mj_CreatedByUserID` / `__mj_UpdatedByUserID`).
 *
 * Explicitly binds `NULL` when `userId` is absent. When `wrapWithTryCatchCleanup` is `true` and
 * `userId` is non-null, wraps the caller's statement in `BEGIN TRY ... END TRY BEGIN CATCH ...`
 * so `mj.user_id` is reset back to `NULL` on BOTH normal completion and batch-aborting errors
 * (`THROW`, `NOT NULL`/constraint violations, etc.), preventing pooled SQL Server connections
 * from leaking a prior caller's user ID onto subsequent writes.
 */
export function BuildSQLServerUserAuditStampPrefix(
  userId: string | null,
  wrapWithTryCatchCleanup: boolean = true
): SQLServerRLSSessionStampBatch {
  if (userId !== null && userId.length > MAX_SQLSERVER_SESSION_CONTEXT_CHARS) {
    throw new Error(
      `User-audit session context value for key '${RLS_SESSION_KEYS.UserID}' exceeds SQL Server sql_variant limit ` +
      `(${userId.length} > ${MAX_SQLSERVER_SESSION_CONTEXT_CHARS} characters).`
    );
  }
  const param: SQLServerRLSSessionParameter = {
    Name: SQLSERVER_RLS_PARAM_NAMES.UserID,
    Key: RLS_SESSION_KEYS.UserID,
    Value: userId,
  };
  const setUserSQL = `EXEC sys.sp_set_session_context @key = N'${param.Key}', @value = @${param.Name}, @read_only = 0;`;
  const clearUserSQL = `EXEC sys.sp_set_session_context @key = N'${param.Key}', @value = NULL, @read_only = 0;`;
  if (userId !== null && wrapWithTryCatchCleanup) {
    return {
      PrefixSQL: `${setUserSQL}\nBEGIN TRY\n`,
      SuffixSQL: `\nEND TRY\nBEGIN CATCH\n${clearUserSQL}\nTHROW;\nEND CATCH;\n${clearUserSQL}`,
      Parameters: [param],
    };
  }
  return {
    PrefixSQL: `${setUserSQL}\n`,
    Parameters: [param],
  };
}

/**
 * Binds `@__mj_rls_user_id` and wraps `processedQuery` with the lightweight single-key
 * `mj.user_id` stamp when `processedQuery` is not a batch-first DDL or transaction-control
 * statement. When `clearAfter` is `true` and `userId` is non-null, wraps execution in
 * `BEGIN TRY ... END TRY BEGIN CATCH` and resets `mj.user_id` to `NULL` on both normal
 * completion and error so the connection leaves the batch with no lingering user identity.
 */
export function ApplySQLServerUserAuditStamp(
  request: sql.Request,
  processedQuery: string,
  userId: string | null,
  clearAfter: boolean = false
): string {
  if (IsSQLServerBatchFirstDDL(processedQuery) || IsSQLServerTransactionControlSQL(processedQuery)) {
    return processedQuery;
  }
  const { PrefixSQL, SuffixSQL, Parameters } = BuildSQLServerUserAuditStampPrefix(userId, clearAfter);
  BindSQLServerSessionStampParameters(request, Parameters);
  const suffix = clearAfter && userId !== null && SuffixSQL ? SuffixSQL : '';
  return `${PrefixSQL}${processedQuery}${suffix}`;
}

// Strictly true T-SQL batch-first statements (SQL Server forbids preceding statements in the same
// batch). Deliberately excludes non-batch-first SET options like NOEXEC/FMTONLY so they can never
// be abused to bypass session stamping.
const BATCH_FIRST_DDL_REGEX =
  /^(?:(?:CREATE(?:\s+OR\s+ALTER)?|ALTER)\s+(?:VIEW|PROC|PROCEDURE|FUNCTION|TRIGGER|SCHEMA|SECURITY\s+POLICY)\b|SET\s+(?:SHOWPLAN_TEXT|SHOWPLAN_ALL|SHOWPLAN_XML)\b)/i;

// Pure SQL Server transaction/savepoint control statements that cannot read or return table rows.
const TX_CONTROL_SQL_REGEX =
  /^(?:SAVE\s+TRAN(?:SACTION)?\s+[\w[\]]+\s*;?|ROLLBACK\s+TRAN(?:SACTION)?(?:\s+[\w[\]]+)?\s*;?|BEGIN\s+TRAN(?:SACTION)?(?:\s+[\w[\]]+)?\s*;?|COMMIT\s+TRAN(?:SACTION)?(?:\s+[\w[\]]+)?\s*;?)$/i;

const RESERVED_RLS_PARAM_PREFIX_REGEX = /^__mj_rls_/i;

/**
 * Strips leading whitespace, `--` line comments, and (possibly nested) `/* ... *\/` block
 * comments from a T-SQL batch so the first executable keyword can be inspected reliably.
 */
export function StripLeadingTSQLTrivia(query: string): string {
  let i = 0;
  const len = query.length;
  while (i < len) {
    const ch = query[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f') {
      i++;
      continue;
    }
    if (ch === '-' && query[i + 1] === '-') {
      i += 2;
      while (i < len && query[i] !== '\n') {
        i++;
      }
      continue;
    }
    if (ch === '/' && query[i + 1] === '*') {
      i += 2;
      let depth = 1;
      while (i < len && depth > 0) {
        if (query[i] === '/' && query[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (query[i] === '*' && query[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      continue;
    }
    break;
  }
  return query.slice(i);
}

/**
 * Returns `true` when `query` begins with a T-SQL batch-first DDL statement (`CREATE VIEW`,
 * `ALTER PROCEDURE`, `CREATE FUNCTION`, `CREATE SECURITY POLICY`, etc.) that SQL Server
 * forbids from sharing a batch with preceding `EXEC sys.sp_set_session_context` calls.
 */
export function IsSQLServerBatchFirstDDL(query: string): boolean {
  if (!query || query.trim().length === 0) {
    return false;
  }
  const leading = StripLeadingTSQLTrivia(query);
  return BATCH_FIRST_DDL_REGEX.test(leading);
}

/**
 * Returns `true` when `query` is strictly a single SQL Server savepoint/transaction control
 * statement (`SAVE TRANSACTION`, `ROLLBACK TRANSACTION`, etc.) that cannot read rows.
 */
export function IsSQLServerTransactionControlSQL(query: string): boolean {
  if (!query || query.trim().length === 0) {
    return false;
  }
  const leading = StripLeadingTSQLTrivia(query).trim();
  return TX_CONTROL_SQL_REGEX.test(leading);
}

/**
 * Builds the parameterized `EXEC sys.sp_set_session_context` prefix for all 11 canonical `mj.*`
 * session keys. Every key is explicitly overwritten (`@read_only = 0`), passing `NULL` when
 * absent so pooled SQL Server connections never leak identity across consecutive borrowers.
 */
export function BuildSQLServerSessionStampPrefix(stamp: RLSSessionStamp): SQLServerRLSSessionStampBatch {
  ValidateRLSSessionStampLengths(stamp, MAX_SQLSERVER_SESSION_CONTEXT_CHARS, 'SQL Server sql_variant');
  const parameters: SQLServerRLSSessionParameter[] = [
    {
      Name: SQLSERVER_RLS_PARAM_NAMES.UserID,
      Key: RLS_SESSION_KEYS.UserID,
      Value: stamp.UserID,
    },
    {
      Name: SQLSERVER_RLS_PARAM_NAMES.RoleIDs,
      Key: RLS_SESSION_KEYS.RoleIDs,
      Value: stamp.RoleIDsCSV,
    },
    {
      Name: SQLSERVER_RLS_PARAM_NAMES.UserEmail,
      Key: RLS_SESSION_KEYS.UserEmail,
      Value: stamp.UserEmail,
    },
    {
      Name: SQLSERVER_RLS_PARAM_NAMES.ScopeResourceID,
      Key: RLS_SESSION_KEYS.ScopeResourceID,
      Value: stamp.ScopeResourceID,
    },
    {
      Name: SQLSERVER_RLS_PARAM_NAMES.ScopeResourceType,
      Key: RLS_SESSION_KEYS.ScopeResourceType,
      Value: stamp.ScopeResourceType,
    },
    {
      Name: SQLSERVER_RLS_PARAM_NAMES.ActingOrganizationID,
      Key: RLS_SESSION_KEYS.ActingOrganizationID,
      Value: stamp.ActingOrganizationID,
    },
    {
      Name: SQLSERVER_RLS_PARAM_NAMES.ActingPersonID,
      Key: RLS_SESSION_KEYS.ActingPersonID,
      Value: stamp.ActingPersonID,
    },
    {
      Name: SQLSERVER_RLS_PARAM_NAMES.ActingScopeID,
      Key: RLS_SESSION_KEYS.ActingScopeID,
      Value: stamp.ActingScopeID,
    },
    {
      Name: SQLSERVER_RLS_PARAM_NAMES.SupportScopeUserID,
      Key: RLS_SESSION_KEYS.SupportScopeUserID,
      Value: stamp.SupportScopeUserID,
    },
    {
      Name: SQLSERVER_RLS_PARAM_NAMES.SupportScopeConversationID,
      Key: RLS_SESSION_KEYS.SupportScopeConversationID,
      Value: stamp.SupportScopeConversationID,
    },
    {
      Name: SQLSERVER_RLS_PARAM_NAMES.IsAnonymous,
      Key: RLS_SESSION_KEYS.IsAnonymous,
      Value: FormatRLSBooleanSessionValue(stamp.IsAnonymous),
    },
  ];

  // Fixed NVARCHAR(4000) parameter binding keeps the sp_executesql signature identical for
  // every user so SQL Server reuses a single compiled execution plan across tenants/users.
  // Semicolon-terminated EXEC statements allow a subsequent `WITH cte AS (...) SELECT ...`.
  const lines = parameters.map(
    (p) => `EXEC sys.sp_set_session_context @key = N'${p.Key}', @value = @${p.Name}, @read_only = 0;`
  );
  return {
    PrefixSQL: `${lines.join('\n')}\n`,
    Parameters: parameters,
  };
}

/**
 * Binds the 11 `@__mj_rls_*` `NVARCHAR(4000)` parameters onto `request` and prepends the
 * `EXEC sys.sp_set_session_context` prefix to `processedQuery` in the SAME batch (zero extra
 * network round-trips).
 *
 * Fails closed (throws) for T-SQL batch-first DDL/SHOWPLAN statements (maintenance/DDL callers
 * must mark via `MarkInternalRLSSessionStampSkip(..., 'ddl-or-non-tx')`) and for case-insensitive
 * parameter-name collisions against the reserved `@__mj_rls_*` prefix.
 */
/**
 * Validates that caller parameters do not collide case-insensitively with the reserved
 * `@__mj_rls_*` prefix and binds the fixed `NVARCHAR(4000)` stamp parameters onto `request`.
 */
export function BindSQLServerSessionStampParameters(
  request: sql.Request,
  parameters: ReadonlyArray<RLSStampSQLParameter>
): void {
  const existingParams = Object.keys(request.parameters ?? {});
  const collision = existingParams.find((name) => RESERVED_RLS_PARAM_PREFIX_REGEX.test(name));
  if (collision) {
    throw new Error(
      `Parameter name '${collision}' collides with reserved native RLS session-stamping prefix '@__mj_rls_'.`
    );
  }
  for (const param of parameters) {
    request.input(param.Name, sql.NVarChar(MAX_SQLSERVER_SESSION_CONTEXT_CHARS), param.Value);
  }
}

export function ApplySQLServerSessionStamp(
  request: sql.Request,
  processedQuery: string,
  stamp: RLSSessionStamp
): string {
  if (IsSQLServerBatchFirstDDL(processedQuery)) {
    throw new Error(
      'Cannot apply native RLS session stamping to a SQL Server batch-first DDL or SHOWPLAN statement. ' +
      'Maintenance and DDL callers must mark options with MarkInternalRLSSessionStampSkip(..., "ddl-or-non-tx").'
    );
  }
  const { PrefixSQL, Parameters } = BuildSQLServerSessionStampPrefix(stamp);
  BindSQLServerSessionStampParameters(request, Parameters);
  return `${PrefixSQL}${processedQuery}`;
}

/**
 * Handles an internally skip-marked SQL Server statement safely:
 * - `'tx-control'` on a strict savepoint/transaction statement: leaves active transaction keys intact.
 * - `'ddl-or-non-tx'` on true batch-first DDL (`CREATE VIEW`, etc.): skips prefix (cannot read rows).
 * - Everything else (including any skipped `SELECT` or DML): STILL stamps `EMPTY_RLS_SESSION_STAMP`
 *   so all 11 `SESSION_CONTEXT` keys are explicitly cleared and prior pooled identity can NEVER leak!
 */
export function ApplySQLServerSessionStampForSkipMode(
  request: sql.Request,
  processedQuery: string,
  skipMode: InternalRLSSkipMode
): string {
  if (skipMode === 'tx-control' && IsSQLServerTransactionControlSQL(processedQuery)) {
    return processedQuery;
  }
  if (skipMode === 'ddl-or-non-tx' && IsSQLServerBatchFirstDDL(processedQuery)) {
    return processedQuery;
  }
  return ApplySQLServerSessionStamp(request, processedQuery, EMPTY_RLS_SESSION_STAMP);
}
