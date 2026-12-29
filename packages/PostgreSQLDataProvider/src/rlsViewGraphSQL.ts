/**
 * PostgreSQL live-catalog queries for the RLS view dependency and policy graph.
 *
 * Uses `pg_rewrite` + `pg_depend` across all non-system views without requiring
 * `security_invoker`/`security_barrier` options (which CodeGen only sets on views reaching a
 * protected table). PostgreSQL system catalogs are readable by every role.
 */

const PG_VIEW_STAMP_FROM_CATALOG_SQL = `
        SELECT COUNT(*)::text || ':' || COALESCE(md5(string_agg(
            n.nspname || '.' || c.relname
            || ':' || COALESCE(array_to_string(c.reloptions, ','), '')
            || ':' || COALESCE(pg_catalog.pg_get_viewdef(c.oid), ''),
            '|' ORDER BY n.nspname, c.relname
        )), 'none')
        FROM pg_catalog.pg_class c
        INNER JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind = 'v'
          AND n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND n.nspname NOT LIKE 'pg_toast%'`;

const PG_POLICY_STAMP_SQL = `
        (
            SELECT COUNT(*)::text || ':' || COALESCE(md5(string_agg(
                pol.schemaname || '.' || pol.tablename || ':' || pol.policyname
                || ':' || COALESCE(pol.permissive, '')
                || ':' || COALESCE(array_to_string(pol.roles, ','), '')
                || ':' || COALESCE(pol.cmd, '')
                || ':' || COALESCE(pol.qual, '')
                || ':' || COALESCE(pol.with_check, '')
                || ':' || COALESCE(obj_description(p.oid, 'pg_policy'), ''),
                '|' ORDER BY pol.schemaname, pol.tablename, pol.policyname
            )), 'none')
            FROM pg_catalog.pg_policies pol
            LEFT JOIN pg_catalog.pg_namespace n ON n.nspname = pol.schemaname
            LEFT JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = pol.tablename
            LEFT JOIN pg_catalog.pg_policy p ON p.polrelid = c.oid AND p.polname = pol.policyname
        ) || '|r:' || (
            SELECT COUNT(*)::text || ':' || COALESCE(md5(string_agg(
                n.nspname || '.' || c.relname || ':' || c.relrowsecurity::text || ':' || c.relforcerowsecurity::text,
                '|' ORDER BY n.nspname, c.relname
            )), 'none')
            FROM pg_catalog.pg_class c
            INNER JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE c.relkind IN ('r', 'p')
              AND (c.relrowsecurity OR c.relforcerowsecurity)
              AND n.nspname NOT IN ('pg_catalog', 'information_schema')
              AND n.nspname NOT LIKE 'pg_toast%'
        ) || '|f:' || (
            SELECT COUNT(*)::text || ':' || COALESCE(md5(string_agg(
                n.nspname || '.' || fn.proname || ':' || COALESCE(pg_catalog.pg_get_functiondef(fn.oid), ''),
                '|' ORDER BY n.nspname, fn.proname
            )), 'none')
            FROM pg_catalog.pg_proc fn
            INNER JOIN pg_catalog.pg_namespace n ON n.oid = fn.pronamespace
            WHERE fn.proname LIKE 'fn\\_rls\\_%\\_check' ESCAPE '\\'
              AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        )`;

/**
 * Returns a cheap single-row catalog stamp over all non-system views (including reloptions),
 * RLS policies (including comments and table RLS flags), and `fn_rls_%_check` helper bodies.
 */
export function BuildPostgreSQLRLSCatalogStampSQL(): string {
    return `
SELECT
    'v:' || (${PG_VIEW_STAMP_FROM_CATALOG_SQL}
    ) || '|p:' || (${PG_POLICY_STAMP_SQL}
    ) AS "CatalogStamp";`;
}

/**
 * Returns a single-pass query collecting all non-system view dependency edges, active RLS
 * policies, view definition flags, and the catalog stamp as JSON columns in one row.
 */
export function BuildPostgreSQLRLSViewGraphSQL(): string {
    return `
WITH view_objs AS (
    SELECT c.oid, n.nspname AS schema_name, c.relname AS view_name, c.reloptions AS view_reloptions, pg_catalog.pg_get_viewdef(c.oid) AS view_def
    FROM pg_catalog.pg_class c
    INNER JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'v'
      AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname NOT LIKE 'pg_toast%'
),
edges AS (
    SELECT DISTINCT
        v.schema_name AS "SrcSchema",
        v.view_name AS "SrcObject",
        'v'::text AS "SrcType",
        NULL::text AS "RefServer",
        NULL::text AS "RefDatabase",
        CASE
            WHEN dep.refclassid = 'pg_catalog.pg_class'::regclass THEN rn.nspname
            WHEN dep.refclassid = 'pg_catalog.pg_proc'::regclass THEN pn.nspname
            ELSE NULL
        END AS "RefSchema",
        CASE
            WHEN dep.refclassid = 'pg_catalog.pg_class'::regclass THEN rc.relname
            WHEN dep.refclassid = 'pg_catalog.pg_proc'::regclass THEN pp.proname
            ELSE NULL
        END AS "RefObject",
        CASE
            WHEN dep.refclassid = 'pg_catalog.pg_class'::regclass THEN rc.relkind::text
            WHEN dep.refclassid = 'pg_catalog.pg_proc'::regclass THEN 'f'
            ELSE NULL
        END AS "RefType",
        FALSE AS "IsUnresolvable"
    FROM view_objs v
    LEFT JOIN pg_catalog.pg_rewrite r ON r.ev_class = v.oid
    LEFT JOIN pg_catalog.pg_depend dep
           ON dep.classid = 'pg_catalog.pg_rewrite'::regclass
          AND dep.objid = r.oid
          AND NOT (dep.refclassid = 'pg_catalog.pg_class'::regclass AND dep.refobjid = v.oid)
          AND dep.refclassid NOT IN ('pg_catalog.pg_type'::regclass, 'pg_catalog.pg_collation'::regclass)
    LEFT JOIN pg_catalog.pg_class rc
           ON dep.refclassid = 'pg_catalog.pg_class'::regclass AND rc.oid = dep.refobjid
    LEFT JOIN pg_catalog.pg_namespace rn ON rn.oid = rc.relnamespace
    LEFT JOIN pg_catalog.pg_proc pp
           ON dep.refclassid = 'pg_catalog.pg_proc'::regclass AND pp.oid = dep.refobjid
    LEFT JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
),
policies AS (
    SELECT DISTINCT
        schemaname AS "TableSchema",
        tablename AS "TableName",
        policyname AS "PolicyName",
        (policyname LIKE 'pol\\_rls\\_%' ESCAPE '\\') AS "IsMJPolicy"
    FROM pg_catalog.pg_policies
),
annotations AS (
    SELECT
        v.schema_name AS "SchemaName",
        v.view_name AS "ObjectName",
        (COALESCE(obj_description(v.oid, 'pg_class'), '') LIKE '%@mj-rls-rule-hash%') AS "IsRLSWrapper",
        (
            regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%session_context(%'
            OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%current_setting(%'
            OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%getdate(%'
            OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%getutcdate(%'
            OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%sysutcdatetime(%'
            OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%sysdatetimeoffset(%'
            OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%sysdatetime(%'
            OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%context_info(%'
            OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%now(%'
            OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%is_member(%'
            OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%pg_has_role(%'
            OR lower(COALESCE(v.view_def, '')) LIKE '%current_timestamp%'
            OR lower(COALESCE(v.view_def, '')) LIKE '%current_date%'
        ) AS "HasSessionOrVolatileFn",
        (v.view_def IS NULL) AS "IsUnresolvable"
    FROM view_objs v
    WHERE COALESCE(obj_description(v.oid, 'pg_class'), '') LIKE '%@mj-rls-rule-hash%'
       OR v.view_def IS NULL
       OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%session_context(%'
       OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%current_setting(%'
       OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%getdate(%'
       OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%getutcdate(%'
       OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%sysutcdatetime(%'
       OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%sysdatetimeoffset(%'
       OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%sysdatetime(%'
       OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%context_info(%'
       OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%now(%'
       OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%is_member(%'
       OR regexp_replace(lower(COALESCE(v.view_def, '')), '\\s+', '', 'g') LIKE '%pg_has_role(%'
       OR lower(COALESCE(v.view_def, '')) LIKE '%current_timestamp%'
       OR lower(COALESCE(v.view_def, '')) LIKE '%current_date%'
),
stamp AS (
    SELECT
        'v:' || (
            SELECT COUNT(*)::text || ':' || COALESCE(md5(string_agg(
                schema_name || '.' || view_name
                || ':' || COALESCE(array_to_string(view_reloptions, ','), '')
                || ':' || COALESCE(view_def, ''),
                '|' ORDER BY schema_name, view_name
            )), 'none')
            FROM view_objs
        ) || '|p:' || (${PG_POLICY_STAMP_SQL}
        ) AS "CatalogStamp"
)
SELECT
    (SELECT "CatalogStamp" FROM stamp) AS "CatalogStamp",
    COALESCE((SELECT json_agg(edges)::text FROM edges), '[]') AS "EdgesJson",
    COALESCE((SELECT json_agg(policies)::text FROM policies), '[]') AS "PoliciesJson",
    COALESCE((SELECT json_agg(annotations)::text FROM annotations), '[]') AS "AnnotationsJson";`;
}
