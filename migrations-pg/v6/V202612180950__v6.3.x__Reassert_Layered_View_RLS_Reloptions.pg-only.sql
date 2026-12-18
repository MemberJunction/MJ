-- ============================================================================
-- Re-assert security_invoker and security_barrier on PostgreSQL views whose
-- reloptions were cleared by earlier spRebindLayeredOuterView runs (prior to
-- #7903), including layered and alternate outer views.
-- ============================================================================
--
-- Scope:
--   1. Finds every non-`_Unfiltered` view in non-system schemas owned by a role
--      whose privileges `current_user` inherits (`USAGE`) where the view:
--        (a) transitively reads a table (`relkind IN ('r', 'p')`) with
--            `relrowsecurity = TRUE` and an active non-PassThrough `pol_rls_*`
--            SELECT policy (`polcmd IN ('r', '*')`), OR
--        (b) transitively reads another view whose `reloptions` already carry
--            `security_invoker = true` (propagating from inner generated views
--            to layered and alternate outer views).
--   2. For each matching view that does not already carry both
--      `security_invoker = true` and `security_barrier = true`, runs:
--        ALTER VIEW <schema>.<view> SET (security_invoker = true, security_barrier = true);
--   3. For each repaired view matching an entity's `BaseView` (or an alternate
--      base view) in `${flyway:defaultSchema}."Entity"`, ensures `cdp_Developer`,
--      `cdp_Integration`, and `cdp_UI` roles that already hold `SELECT` on the
--      repaired view also hold `SELECT` on that entity's base table (restoring
--      any base-table SELECT grant skipped while `security_invoker` was absent).
--
-- Idempotent and safe on managed PostgreSQL (uses `pg_roles` / `pg_has_role`,
-- never queries `pg_authid`, and skips views owned by unrelated roles).
-- PostgreSQL-only: SQL Server has no `security_invoker` view reloption and
-- `sp_refreshview` preserves view metadata.
-- ============================================================================

DO $mj_reassert_layered_rls_reloptions$
DECLARE
    v_rec RECORD;
    v_tbl RECORD;
    v_role RECORD;
    v_repaired_count int := 0;
BEGIN
    DROP TABLE IF EXISTS pg_temp._reassert_rls_views;
    CREATE TEMP TABLE _reassert_rls_views (
        view_oid    oid PRIMARY KEY,
        schema_name text NOT NULL,
        view_name   text NOT NULL
    ) ON COMMIT DROP;

    -- Collect every non-_Unfiltered view in non-system schemas that transitively
    -- reads an RLS-protected table (with an active non-PassThrough pol_rls_*
    -- SELECT policy) or a security_invoker=true inner view, and currently lacks
    -- security_invoker=true or security_barrier=true.
    INSERT INTO _reassert_rls_views (view_oid, schema_name, view_name)
    WITH RECURSIVE seed_objs(obj_oid) AS (
        -- Seed 1: tables with RLS enabled and an active non-PassThrough pol_rls_* SELECT policy
        SELECT DISTINCT tc.oid
        FROM pg_catalog.pg_class tc
        WHERE tc.relkind IN ('r', 'p')
          AND tc.relrowsecurity = TRUE
          AND EXISTS (
              SELECT 1
              FROM pg_catalog.pg_policy p
              WHERE p.polrelid = tc.oid
                AND p.polname LIKE 'pol_rls_%'
                AND p.polcmd IN ('r', '*')
                AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
          )
        UNION
        -- Seed 2: existing views that already carry security_invoker = true
        SELECT DISTINCT vc.oid
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vc.relkind = 'v'
          AND vn.nspname NOT IN ('pg_catalog', 'information_schema')
          AND vc.relname NOT ILIKE '%_Unfiltered'
          AND EXISTS (
              SELECT 1
              FROM unnest(COALESCE(vc.reloptions, ARRAY[]::text[])) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ),
    dep_views(view_oid, depth) AS (
        SELECT DISTINCT rw.ev_class, 1
        FROM seed_objs s
        JOIN pg_catalog.pg_depend d
          ON d.refclassid = 'pg_catalog.pg_class'::regclass
         AND d.refobjid = s.obj_oid
         AND d.classid = 'pg_catalog.pg_rewrite'::regclass
         AND d.deptype = 'n'
        JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
        JOIN pg_catalog.pg_class vc ON vc.oid = rw.ev_class AND vc.relkind = 'v'
        WHERE rw.ev_class <> s.obj_oid
        UNION
        SELECT DISTINCT rw.ev_class, dv.depth + 1
        FROM dep_views dv
        JOIN pg_catalog.pg_depend d
          ON d.refclassid = 'pg_catalog.pg_class'::regclass
         AND d.refobjid = dv.view_oid
         AND d.classid = 'pg_catalog.pg_rewrite'::regclass
         AND d.deptype = 'n'
        JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
        JOIN pg_catalog.pg_class vc ON vc.oid = rw.ev_class AND vc.relkind = 'v'
        WHERE rw.ev_class <> dv.view_oid
          AND dv.depth < 50
    )
    SELECT DISTINCT c.oid, n.nspname, c.relname
    FROM dep_views dv
    JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND c.relname NOT ILIKE '%_Unfiltered'
      AND pg_catalog.pg_has_role(current_user, c.relowner, 'USAGE')
      AND (
          NOT EXISTS (
              SELECT 1
              FROM unnest(COALESCE(c.reloptions, ARRAY[]::text[])) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
          OR NOT EXISTS (
              SELECT 1
              FROM unnest(COALESCE(c.reloptions, ARRAY[]::text[])) AS opt
              WHERE lower(opt) IN ('security_barrier=true', 'security_barrier=on', 'security_barrier=1')
          )
      );

    -- 1. Re-assert security_invoker and security_barrier on every missing view.
    FOR v_rec IN
        SELECT view_oid, schema_name, view_name
        FROM _reassert_rls_views
        ORDER BY schema_name, view_name
    LOOP
        EXECUTE format(
            'ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)',
            v_rec.schema_name,
            v_rec.view_name
        );
        v_repaired_count := v_repaired_count + 1;
    END LOOP;

    -- 2. For repaired entity base views (and alternate base views), restore any
    --    cdp_* base-table SELECT grant skipped while security_invoker was absent.
    --    Uses dynamic EXECUTE so the block parses cleanly even on partial schemas
    --    where metadata tables are absent.
    IF v_repaired_count > 0 AND to_regclass('${flyway:defaultSchema}."Entity"') IS NOT NULL THEN
        FOR v_tbl IN EXECUTE
            'SELECT DISTINCT rv.view_oid, bt_ns.nspname AS table_schema, bt.relname AS table_name, bt.oid AS table_oid
             FROM _reassert_rls_views rv
             JOIN ${flyway:defaultSchema}."Entity" e
               ON e."SchemaName" = rv.schema_name
              AND e."BaseView" = rv.view_name
             JOIN pg_catalog.pg_namespace bt_ns ON bt_ns.nspname = e."SchemaName"
             JOIN pg_catalog.pg_class bt
               ON bt.relnamespace = bt_ns.oid
              AND bt.relname = e."BaseTable"
              AND bt.relkind IN (''r'', ''p'')
             WHERE pg_catalog.pg_has_role(current_user, bt.relowner, ''USAGE'')'
            || CASE
                WHEN to_regclass('${flyway:defaultSchema}."EntityAlternateBaseView"') IS NOT NULL THEN
                    ' UNION
                      SELECT DISTINCT rv.view_oid, bt_ns.nspname AS table_schema, bt.relname AS table_name, bt.oid AS table_oid
                      FROM _reassert_rls_views rv
                      JOIN ${flyway:defaultSchema}."EntityAlternateBaseView" abv
                        ON abv."ViewName" = rv.view_name
                      JOIN ${flyway:defaultSchema}."Entity" e
                        ON e."ID" = abv."EntityID"
                       AND COALESCE(abv."SchemaName", e."SchemaName") = rv.schema_name
                      JOIN pg_catalog.pg_namespace bt_ns ON bt_ns.nspname = e."SchemaName"
                      JOIN pg_catalog.pg_class bt
                        ON bt.relnamespace = bt_ns.oid
                       AND bt.relname = e."BaseTable"
                       AND bt.relkind IN (''r'', ''p'')
                      WHERE pg_catalog.pg_has_role(current_user, bt.relowner, ''USAGE'')'
                ELSE ''
               END
        LOOP
            FOR v_role IN
                SELECT r.oid, r.rolname
                FROM pg_catalog.pg_roles r
                WHERE r.rolname IN ('cdp_Developer', 'cdp_Integration', 'cdp_UI')
                  AND pg_catalog.has_table_privilege(r.oid, v_tbl.view_oid, 'SELECT')
                  AND NOT pg_catalog.has_table_privilege(r.oid, v_tbl.table_oid, 'SELECT')
            LOOP
                EXECUTE format(
                    'GRANT SELECT ON TABLE %I.%I TO %I',
                    v_tbl.table_schema,
                    v_tbl.table_name,
                    v_role.rolname
                );
            END LOOP;
        END LOOP;
    END IF;

    DROP TABLE IF EXISTS pg_temp._reassert_rls_views;

    IF v_repaired_count > 0 THEN
        RAISE NOTICE 'Re-asserted security_invoker and security_barrier on % PostgreSQL view(s).', v_repaired_count;
    END IF;
END $mj_reassert_layered_rls_reloptions$;
