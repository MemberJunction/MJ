import { FormatRLSBooleanSessionValue, RLS_SESSION_KEYS, RLSSessionStamp } from '@memberjunction/core';

/**
 * Minimal client interface required to stamp PostgreSQL session settings.
 */
export interface PGRLSStampableClient {
    query(sql: string, params?: Array<string | boolean>): Promise<unknown>; // case-violation-ok-legacy-back-compat: mirrors pg.PoolClient.query
    escapeLiteral?: (str: string) => string; // case-violation-ok-legacy-back-compat: mirrors pg.PoolClient.escapeLiteral
}

/**
 * Single-round-trip parameterized `SELECT set_config(...)` statement that sets all 11 canonical
 * `mj.*` session keys atomically.
 *
 * PostgreSQL's `set_config(name, NULL, true)` resets the custom GUC to empty string `''` rather
 * than SQL `NULL`, so absent values are explicitly passed as `''` and PostgreSQL native RLS
 * policies MUST normalize via `NULLIF(current_setting('mj.<key>', true), '')`.
 */
export interface PostgreSQLRLSSessionStampQuery {
    readonly SQL: string;
    readonly Params: ReadonlyArray<string | boolean>;
}

const POSTGRESQL_RLS_STAMP_SQL =
    `SELECT ` +
    `set_config('${RLS_SESSION_KEYS.UserID}', $1, $12), ` +
    `set_config('${RLS_SESSION_KEYS.RoleIDs}', $2, $12), ` +
    `set_config('${RLS_SESSION_KEYS.UserEmail}', $3, $12), ` +
    `set_config('${RLS_SESSION_KEYS.ScopeResourceID}', $4, $12), ` +
    `set_config('${RLS_SESSION_KEYS.ScopeResourceType}', $5, $12), ` +
    `set_config('${RLS_SESSION_KEYS.ActingOrganizationID}', $6, $12), ` +
    `set_config('${RLS_SESSION_KEYS.ActingPersonID}', $7, $12), ` +
    `set_config('${RLS_SESSION_KEYS.ActingScopeID}', $8, $12), ` +
    `set_config('${RLS_SESSION_KEYS.SupportScopeUserID}', $9, $12), ` +
    `set_config('${RLS_SESSION_KEYS.SupportScopeConversationID}', $10, $12), ` +
    `set_config('${RLS_SESSION_KEYS.IsAnonymous}', $11, $12)`;

// PostgreSQL statements that PostgreSQL itself forbids from executing inside a transaction block
// (SQLSTATE 25001: active_sql_transaction). Must be marked with MarkInternalRLSSessionStampSkip(..., 'ddl-or-non-tx').
const PG_NON_TX_DDL_REGEX =
    /^(?:VACUUM\b|CREATE\s+DATABASE\b|DROP\s+DATABASE\b|ALTER\s+SYSTEM\b|DISCARD\b|CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\b|DROP\s+INDEX\s+CONCURRENTLY\b|REINDEX\s+(?:INDEX|TABLE|SCHEMA|DATABASE|SYSTEM)\s+CONCURRENTLY\b|CREATE\s+TABLESPACE\b|DROP\s+TABLESPACE\b)/i;

/**
 * Strips leading whitespace, `--` line comments, and nested `/* ... *\/` block comments from
 * PostgreSQL SQL so the leading DDL command can be inspected reliably.
 */
export function StripLeadingPostgreSQLTrivia(query: string): string {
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
 * Returns `true` when `query` begins with a PostgreSQL command that cannot execute inside a
 * transaction block (`VACUUM`, `CREATE INDEX CONCURRENTLY`, `CREATE DATABASE`, `ALTER SYSTEM`,
 * `DISCARD`, `REINDEX ... CONCURRENTLY`, etc.).
 */
export function IsPostgreSQLNonTransactionalDDL(query: string): boolean {
    if (!query || query.trim().length === 0) {
        return false;
    }
    return PG_NON_TX_DDL_REGEX.test(StripLeadingPostgreSQLTrivia(query));
}

/**
 * Builds the single-statement `SELECT set_config(...)` query and ordered parameter array for
 * all 11 `mj.*` keys.
 *
 * @param stamp   Normalized per-statement identity stamp (absent fields become `''`).
 * @param isLocal When `true` (default), settings are transaction-local (`SET LOCAL` semantics)
 *                and automatically cleared at `COMMIT` or `ROLLBACK`.
 */
export function BuildPostgreSQLSessionStampQuery(
    stamp: RLSSessionStamp,
    isLocal: boolean = true
): PostgreSQLRLSSessionStampQuery {
    return {
        SQL: POSTGRESQL_RLS_STAMP_SQL,
        Params: [
            stamp.UserID ?? '',
            stamp.RoleIDsCSV ?? '',
            stamp.UserEmail ?? '',
            stamp.ScopeResourceID ?? '',
            stamp.ScopeResourceType ?? '',
            stamp.ActingOrganizationID ?? '',
            stamp.ActingPersonID ?? '',
            stamp.ActingScopeID ?? '',
            stamp.SupportScopeUserID ?? '',
            stamp.SupportScopeConversationID ?? '',
            FormatRLSBooleanSessionValue(stamp.IsAnonymous) ?? '',
            isLocal,
        ],
    };
}

/**
 * Builds a single simple-protocol SQL message folding `BEGIN [READ ONLY]`, optional
 * `SET LOCAL statement_timeout`, and all 11 `set_config(..., true)` calls into **one network
 * round-trip** using `pg`'s own `escapeLiteral`. Reduces stamped PostgreSQL execution from
 * 4 round-trips (`BEGIN` + `set_config` + statement + `COMMIT`) to 3 round-trips.
 */
export function BuildFoldedPostgreSQLBeginAndStampSQL(
    stamp: RLSSessionStamp,
    escapeLiteral: (str: string) => string,
    options?: { ReadOnly?: boolean; TimeoutMs?: number }
): string {
    const entries: ReadonlyArray<[string, string]> = [
        [RLS_SESSION_KEYS.UserID, stamp.UserID ?? ''],
        [RLS_SESSION_KEYS.RoleIDs, stamp.RoleIDsCSV ?? ''],
        [RLS_SESSION_KEYS.UserEmail, stamp.UserEmail ?? ''],
        [RLS_SESSION_KEYS.ScopeResourceID, stamp.ScopeResourceID ?? ''],
        [RLS_SESSION_KEYS.ScopeResourceType, stamp.ScopeResourceType ?? ''],
        [RLS_SESSION_KEYS.ActingOrganizationID, stamp.ActingOrganizationID ?? ''],
        [RLS_SESSION_KEYS.ActingPersonID, stamp.ActingPersonID ?? ''],
        [RLS_SESSION_KEYS.ActingScopeID, stamp.ActingScopeID ?? ''],
        [RLS_SESSION_KEYS.SupportScopeUserID, stamp.SupportScopeUserID ?? ''],
        [RLS_SESSION_KEYS.SupportScopeConversationID, stamp.SupportScopeConversationID ?? ''],
        [RLS_SESSION_KEYS.IsAnonymous, FormatRLSBooleanSessionValue(stamp.IsAnonymous) ?? ''],
    ];
    const beginCmd = options?.ReadOnly ? 'BEGIN READ ONLY;' : 'BEGIN;';
    const timeoutCmd =
        options?.TimeoutMs !== undefined && Number.isFinite(options.TimeoutMs)
            ? ` SET LOCAL statement_timeout = ${Math.floor(options.TimeoutMs)};`
            : '';
    const setCalls = entries
        .map(([key, val]) => {
            if (val.includes('\0')) {
                throw new Error(`RLS session context value for "${key}" cannot contain NUL bytes.`);
            }
            return `set_config('${key}', ${escapeLiteral(val)}, true)`;
        })
        .join(', ');
    return `${beginCmd}${timeoutCmd} SELECT ${setCalls};`;
}

const POSTGRESQL_USER_AUDIT_STAMP_SQL = `SELECT set_config('${RLS_SESSION_KEYS.UserID}', $1, $2)`;

/**
 * Builds the lightweight single-key `SELECT set_config('mj.user_id', $1, $2)` query used on
 * write paths when native RLS enforcement is `'off'` and at least one loaded entity tracks
 * CodeGen user-audit columns (`__mj_CreatedByUserID` / `__mj_UpdatedByUserID`).
 */
export function BuildPostgreSQLUserAuditStampQuery(
    userId: string | null,
    isLocal: boolean = true
): PostgreSQLRLSSessionStampQuery {
    return {
        SQL: POSTGRESQL_USER_AUDIT_STAMP_SQL,
        Params: [userId ?? '', isLocal],
    };
}

/**
 * Builds a single simple-protocol SQL message folding `BEGIN`, optional `SET LOCAL statement_timeout`,
 * and `SELECT set_config('mj.user_id', <val>, true)` into one network round-trip.
 */
export function BuildFoldedPostgreSQLBeginAndUserAuditStampSQL(
    userId: string | null,
    escapeLiteral: (str: string) => string,
    options?: { ReadOnly?: boolean; TimeoutMs?: number }
): string {
    const val = userId ?? '';
    if (val.includes('\0')) {
        throw new Error(`User-audit session context value for "${RLS_SESSION_KEYS.UserID}" cannot contain NUL bytes.`);
    }
    const beginCmd = options?.ReadOnly ? 'BEGIN READ ONLY;' : 'BEGIN;';
    const timeoutCmd =
        options?.TimeoutMs !== undefined && Number.isFinite(options.TimeoutMs)
            ? ` SET LOCAL statement_timeout = ${Math.floor(options.TimeoutMs)};`
            : '';
    return `${beginCmd}${timeoutCmd} SELECT set_config('${RLS_SESSION_KEYS.UserID}', ${escapeLiteral(val)}, true);`;
}

/**
 * Applies the lightweight transaction-local `mj.user_id` session setting onto `client`.
 */
export async function ApplyPostgreSQLUserAuditStamp(
    client: PGRLSStampableClient,
    userId: string | null,
    isLocal: boolean = true
): Promise<void> {
    const { SQL, Params } = BuildPostgreSQLUserAuditStampQuery(userId, isLocal);
    await client.query(SQL, [...Params]);
}

/**
 * Applies all 11 `mj.*` session keys onto `client` in a single parameterized round-trip.
 * Must be executed inside an active transaction when `isLocal` is `true` so the settings
 * remain visible to subsequent statements on `client` and vanish automatically on `COMMIT`/`ROLLBACK`.
 */
export async function ApplyPostgreSQLSessionStamp(
    client: PGRLSStampableClient,
    stamp: RLSSessionStamp,
    isLocal: boolean = true
): Promise<void> {
    const { SQL, Params } = BuildPostgreSQLSessionStampQuery(stamp, isLocal);
    await client.query(SQL, [...Params]);
}

/**
 * Opens a transaction (`BEGIN [READ ONLY]`), optionally applies `SET LOCAL statement_timeout`,
 * and stamps all 11 `mj.*` keys — folded into ONE network round-trip whenever `client.escapeLiteral`
 * is available (standard on `pg.PoolClient`), with an automatic fallback to separate calls for
 * custom/mock clients.
 */
export async function BeginAndApplyPostgreSQLSessionStamp(
    client: PGRLSStampableClient,
    stamp: RLSSessionStamp,
    options?: { ReadOnly?: boolean; TimeoutMs?: number }
): Promise<void> {
    if (typeof client.escapeLiteral === 'function') {
        const folded = BuildFoldedPostgreSQLBeginAndStampSQL(
            stamp,
            client.escapeLiteral.bind(client),
            options
        );
        await client.query(folded);
        return;
    }
    await client.query(options?.ReadOnly ? 'BEGIN READ ONLY' : 'BEGIN');
    if (options?.TimeoutMs !== undefined && Number.isFinite(options.TimeoutMs)) {
        await client.query(`SET LOCAL statement_timeout = ${Math.floor(options.TimeoutMs)}`);
    }
    await ApplyPostgreSQLSessionStamp(client, stamp, true);
}
