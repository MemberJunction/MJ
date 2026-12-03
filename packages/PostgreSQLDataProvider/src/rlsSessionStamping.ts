import { RLS_SESSION_KEYS, RLSSessionStamp } from '@memberjunction/core';

/**
 * Minimal client interface required to stamp PostgreSQL session settings.
 */
export interface PGRLSStampableClient {
    query(sql: string, params?: Array<string | boolean>): Promise<unknown>; // case-violation-ok-legacy-back-compat: mirrors pg.PoolClient.query
}

/**
 * Single-round-trip parameterized `SELECT set_config(...)` statement that sets all 8 canonical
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
    `set_config('${RLS_SESSION_KEYS.UserID}', $1, $9), ` +
    `set_config('${RLS_SESSION_KEYS.RoleIDs}', $2, $9), ` +
    `set_config('${RLS_SESSION_KEYS.UserEmail}', $3, $9), ` +
    `set_config('${RLS_SESSION_KEYS.ScopeResourceID}', $4, $9), ` +
    `set_config('${RLS_SESSION_KEYS.ScopeResourceType}', $5, $9), ` +
    `set_config('${RLS_SESSION_KEYS.ActingOrganizationID}', $6, $9), ` +
    `set_config('${RLS_SESSION_KEYS.ActingPersonID}', $7, $9), ` +
    `set_config('${RLS_SESSION_KEYS.ActingScopeID}', $8, $9)`;

/**
 * Builds the single-statement `SELECT set_config(...)` query and ordered parameter array for
 * all 8 `mj.*` keys.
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
            isLocal,
        ],
    };
}

/**
 * Applies all 8 `mj.*` session keys onto `client` in a single parameterized round-trip.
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
