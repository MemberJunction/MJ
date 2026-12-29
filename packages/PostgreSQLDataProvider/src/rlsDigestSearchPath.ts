/**
 * The `search_path` under which every `@mj-rls-expr-md5:` digest is calculated.
 *
 * `pg_get_expr` and `pg_get_viewdef` leave out the schema name of an object that `search_path` can
 * already find, so the same policy gives different text, and a different digest, in two sessions
 * with different paths. The code that stamps a digest and the code that checks it both use this one.
 */
export const RLS_DIGEST_SEARCH_PATH = 'public';

/** PL/pgSQL `DECLARE` line for {@link RLS_DIGEST_SEARCH_PATH_SET} and {@link RLS_DIGEST_SEARCH_PATH_RESTORE}. */
export const RLS_DIGEST_SEARCH_PATH_DECLARE =
    `    v_search_path TEXT := pg_catalog.current_setting('search_path');`;

/** PL/pgSQL line that switches to the digest `search_path`. */
export const RLS_DIGEST_SEARCH_PATH_SET =
    `    PERFORM pg_catalog.set_config('search_path', '${RLS_DIGEST_SEARCH_PATH}', true);`;

/** PL/pgSQL line that puts the session's own `search_path` back. */
export const RLS_DIGEST_SEARCH_PATH_RESTORE =
    `    PERFORM pg_catalog.set_config('search_path', v_search_path, true);`;

/**
 * Wraps a SELECT so that it runs under {@link RLS_DIGEST_SEARCH_PATH}, in one statement, and leaves
 * the session's `search_path` as it was.
 *
 * It is one statement because a caller's query runner can use a different pooled connection for each
 * call. Each CTE reads the one before it, which fixes the order: save the path, set it, read all the
 * rows, put the path back.
 *
 * @param selectSQL A single SELECT, with no trailing semicolon. The order of its rows is not kept.
 */
export function WithRLSDigestSearchPath(selectSQL: string): string {
    return `WITH mj_saved_path AS MATERIALIZED (
                SELECT pg_catalog.current_setting('search_path') AS path
            ),
            mj_digest_path AS MATERIALIZED (
                SELECT pg_catalog.set_config('search_path', '${RLS_DIGEST_SEARCH_PATH}', true) AS path FROM mj_saved_path
            ),
            mj_digest_rows AS MATERIALIZED (
                SELECT mj_rows.* FROM mj_digest_path CROSS JOIN LATERAL (${selectSQL}) AS mj_rows
            ),
            mj_restored_path AS MATERIALIZED (
                SELECT pg_catalog.set_config('search_path', mj_saved_path.path, true) AS path
                FROM mj_saved_path CROSS JOIN (SELECT COUNT(*) FROM mj_digest_rows) AS mj_read_all
            )
            SELECT mj_digest_rows.* FROM mj_digest_rows CROSS JOIN mj_restored_path`;
}
