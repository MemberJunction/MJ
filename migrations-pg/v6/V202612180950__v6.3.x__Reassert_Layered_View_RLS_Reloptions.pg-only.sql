-- ============================================================================
-- Re-assert security_invoker and security_barrier on PostgreSQL views whose
-- reloptions were cleared by earlier spRebindLayeredOuterView runs (prior to
-- #7903), including layered and alternate outer views.
-- ============================================================================
--
-- Scope:
--   1. Collects every non-`_Unfiltered` view in non-system schemas that is
--      missing either `security_invoker = true` or `security_barrier = true`
--      and matches either:
--        (a) transitively reads a table (`relkind IN ('r', 'p')`) with
--            `relrowsecurity = TRUE` and an active non-PassThrough `pol_rls_*`
--            SELECT policy (`polcmd IN ('r', '*')`) — matching the existing
--            RLS dependent-view sweep; OR
--        (b) is a registered outer view in `${flyway:defaultSchema}."Entity"`
--            (`BaseView` where `GeneratedBaseViewName` is set) or
--            `${flyway:defaultSchema}."EntityAlternateBaseView"` whose
--            immediate inner view (`GeneratedBaseViewName`, `BaseView`, or
--            parent alternate view) carries `security_invoker = true` (or is
--            repaired in this run). Unregistered views that do not read an
--            RLS-protected table are left untouched.
--   2. For each matching view owned by a role whose privileges `current_user`
--      inherits (`pg_has_role(current_user, c.relowner, 'USAGE')`), runs:
--        ALTER VIEW <schema>.<view> SET (security_invoker = true, security_barrier = true);
--      Matching views where `current_user` lacks `USAGE` on the owner are
--      skipped without error and reported via `RAISE WARNING`.
--   3. Narrow base-table grant reconciliation: for each view repaired in this
--      run that matches an entity's `BaseView` (or an `EntityAlternateBaseView`
--      whose entity's primary `BaseView` carries `security_invoker = true`),
--      grants `SELECT ON TABLE` on that entity's own `BaseTable` (when
--      `current_user` holds `USAGE` on the table owner) to `cdp_Developer`,
--      `cdp_Integration`, and `cdp_UI` roles that already hold `SELECT` on the
--      repaired view and lack it on the base table. Custom SQL roles, joined
--      secondary tables, layered inner views, tables owned by non-inherited
--      roles, and views repaired outside this run are not updated here; run
--      CodeGen to reconcile any remaining grants.
--
-- Idempotent and safe on managed PostgreSQL (uses `pg_roles` / `pg_has_role`,
-- never queries `pg_authid`).
-- PostgreSQL-only: SQL Server has no `security_invoker` view reloption and
-- `sp_refreshview` preserves view metadata.
-- ============================================================================

DO $mj_reassert_layered_rls_reloptions$
DECLARE
    v_rec RECORD;
    v_tbl RECORD;
    v_role RECORD;
    v_repaired_count int := 0;
    v_skipped_count int := 0;
    v_skipped_list text;
    v_added_count int := 0;
    v_entity_table text := '${flyway:defaultSchema}."Entity"';
    v_alt_view_table text := '${flyway:defaultSchema}."EntityAlternateBaseView"';
BEGIN
    CREATE TEMP TABLE _reassert_rls_views (
        view_oid    oid PRIMARY KEY,
        schema_name text NOT NULL,
        view_name   text NOT NULL,
        owner_name  text NOT NULL,
        can_alter   boolean NOT NULL
    ) ON COMMIT DROP;

    -- Rule (a): every non-_Unfiltered view in non-system schemas that
    -- transitively reads a table with RLS enabled and an active non-PassThrough
    -- pol_rls_* SELECT policy, and currently lacks security_invoker=true or
    -- security_barrier=true. UNION over view_oid terminates naturally on cycles
    -- without an arbitrary depth cap.
    INSERT INTO _reassert_rls_views (view_oid, schema_name, view_name, owner_name, can_alter)
    WITH RECURSIVE rls_tables(obj_oid) AS (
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
    ),
    dep_views(view_oid) AS (
        SELECT rw.ev_class
        FROM rls_tables s
        JOIN pg_catalog.pg_depend d
          ON d.refclassid = 'pg_catalog.pg_class'::regclass
         AND d.refobjid = s.obj_oid
         AND d.classid = 'pg_catalog.pg_rewrite'::regclass
         AND d.deptype = 'n'
        JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
        JOIN pg_catalog.pg_class vc ON vc.oid = rw.ev_class AND vc.relkind = 'v'
        WHERE rw.ev_class <> s.obj_oid
        UNION
        SELECT rw.ev_class
        FROM dep_views dv
        JOIN pg_catalog.pg_depend d
          ON d.refclassid = 'pg_catalog.pg_class'::regclass
         AND d.refobjid = dv.view_oid
         AND d.classid = 'pg_catalog.pg_rewrite'::regclass
         AND d.deptype = 'n'
        JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
        JOIN pg_catalog.pg_class vc ON vc.oid = rw.ev_class AND vc.relkind = 'v'
        WHERE rw.ev_class <> dv.view_oid
    )
    SELECT
        c.oid,
        n.nspname,
        c.relname,
        pg_catalog.pg_get_userbyid(c.relowner),
        pg_catalog.pg_has_role(current_user, c.relowner, 'USAGE')
    FROM dep_views dv
    JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND c.relname NOT ILIKE '%_Unfiltered'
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
      )
    ON CONFLICT (view_oid) DO NOTHING;

    -- Rule (b): registered layered and alternate outer views whose immediate
    -- inner view carries security_invoker = true (or is selected for repair
    -- above). Uses dynamic EXECUTE so the block parses cleanly on partial
    -- schemas where metadata tables are absent.
    IF to_regclass(v_entity_table) IS NOT NULL THEN
        -- (b1) Registered layered primary outer views (Entity.BaseView over Entity.GeneratedBaseViewName)
        EXECUTE
            'INSERT INTO _reassert_rls_views (view_oid, schema_name, view_name, owner_name, can_alter)
             SELECT
                 ov.oid,
                 ns.nspname,
                 ov.relname,
                 pg_catalog.pg_get_userbyid(ov.relowner),
                 pg_catalog.pg_has_role(current_user, ov.relowner, ''USAGE'')
             FROM ${flyway:defaultSchema}."Entity" e
             JOIN pg_catalog.pg_namespace ns ON ns.nspname = e."SchemaName"
             JOIN pg_catalog.pg_class ov
               ON ov.relnamespace = ns.oid
              AND ov.relname = e."BaseView"
              AND ov.relkind = ''v''
             JOIN pg_catalog.pg_class iv
               ON iv.relnamespace = ns.oid
              AND iv.relname = e."GeneratedBaseViewName"
              AND iv.relkind = ''v''
             WHERE e."GeneratedBaseViewName" IS NOT NULL
               AND btrim(e."GeneratedBaseViewName") <> ''''
               AND lower(e."GeneratedBaseViewName") <> lower(e."BaseView")
               AND ns.nspname NOT IN (''pg_catalog'', ''information_schema'')
               AND ov.relname NOT ILIKE ''%_Unfiltered''
               AND iv.relname NOT ILIKE ''%_Unfiltered''
               AND (
                   EXISTS (
                       SELECT 1
                       FROM unnest(COALESCE(iv.reloptions, ARRAY[]::text[])) AS opt
                       WHERE lower(opt) IN (''security_invoker=true'', ''security_invoker=on'', ''security_invoker=1'')
                   )
                   OR EXISTS (
                       SELECT 1
                       FROM _reassert_rls_views rv
                       WHERE rv.view_oid = iv.oid
                         AND rv.can_alter = TRUE
                   )
               )
               AND (
                   NOT EXISTS (
                       SELECT 1
                       FROM unnest(COALESCE(ov.reloptions, ARRAY[]::text[])) AS opt
                       WHERE lower(opt) IN (''security_invoker=true'', ''security_invoker=on'', ''security_invoker=1'')
                   )
                   OR NOT EXISTS (
                       SELECT 1
                       FROM unnest(COALESCE(ov.reloptions, ARRAY[]::text[])) AS opt
                       WHERE lower(opt) IN (''security_barrier=true'', ''security_barrier=on'', ''security_barrier=1'')
                   )
               )
             ON CONFLICT (view_oid) DO NOTHING';

        -- (b2) Registered alternate base views reading their entity's BaseView,
        -- GeneratedBaseViewName, or parent EntityAlternateBaseView when that
        -- immediate inner view carries security_invoker = true (or is selected
        -- for repair above). Loops to fixed point for chained ParentID views.
        IF to_regclass(v_alt_view_table) IS NOT NULL THEN
            LOOP
                EXECUTE
                    'INSERT INTO _reassert_rls_views (view_oid, schema_name, view_name, owner_name, can_alter)
                     SELECT DISTINCT
                         av.oid,
                         av_ns.nspname,
                         av.relname,
                         pg_catalog.pg_get_userbyid(av.relowner),
                         pg_catalog.pg_has_role(current_user, av.relowner, ''USAGE'')
                     FROM ${flyway:defaultSchema}."EntityAlternateBaseView" abv
                     JOIN ${flyway:defaultSchema}."Entity" e ON e."ID" = abv."EntityID"
                     LEFT JOIN ${flyway:defaultSchema}."EntityAlternateBaseView" pabv ON pabv."ID" = abv."ParentID"
                     JOIN pg_catalog.pg_namespace av_ns ON av_ns.nspname = COALESCE(abv."SchemaName", e."SchemaName")
                     JOIN pg_catalog.pg_class av
                       ON av.relnamespace = av_ns.oid
                      AND av.relname = abv."ViewName"
                      AND av.relkind = ''v''
                     JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = av.oid
                     JOIN pg_catalog.pg_depend d
                       ON d.classid = ''pg_catalog.pg_rewrite''::regclass
                      AND d.objid = rw.oid
                      AND d.refclassid = ''pg_catalog.pg_class''::regclass
                      AND d.deptype = ''n''
                      AND d.refobjid <> av.oid
                     JOIN pg_catalog.pg_class iv ON iv.oid = d.refobjid AND iv.relkind = ''v''
                     JOIN pg_catalog.pg_namespace iv_ns ON iv_ns.oid = iv.relnamespace
                     WHERE av_ns.nspname NOT IN (''pg_catalog'', ''information_schema'')
                       AND av.relname NOT ILIKE ''%_Unfiltered''
                       AND iv.relname NOT ILIKE ''%_Unfiltered''
                       AND (
                           (iv_ns.nspname = e."SchemaName" AND iv.relname = e."BaseView")
                           OR (
                               e."GeneratedBaseViewName" IS NOT NULL
                               AND btrim(e."GeneratedBaseViewName") <> ''''
                               AND iv_ns.nspname = e."SchemaName"
                               AND iv.relname = e."GeneratedBaseViewName"
                           )
                           OR (
                               pabv."ID" IS NOT NULL
                               AND iv_ns.nspname = COALESCE(pabv."SchemaName", e."SchemaName")
                               AND iv.relname = pabv."ViewName"
                           )
                       )
                       AND (
                           EXISTS (
                               SELECT 1
                               FROM unnest(COALESCE(iv.reloptions, ARRAY[]::text[])) AS opt
                               WHERE lower(opt) IN (''security_invoker=true'', ''security_invoker=on'', ''security_invoker=1'')
                           )
                           OR EXISTS (
                               SELECT 1
                               FROM _reassert_rls_views rv
                               WHERE rv.view_oid = iv.oid
                                 AND rv.can_alter = TRUE
                           )
                       )
                       AND (
                           NOT EXISTS (
                               SELECT 1
                               FROM unnest(COALESCE(av.reloptions, ARRAY[]::text[])) AS opt
                               WHERE lower(opt) IN (''security_invoker=true'', ''security_invoker=on'', ''security_invoker=1'')
                           )
                           OR NOT EXISTS (
                               SELECT 1
                               FROM unnest(COALESCE(av.reloptions, ARRAY[]::text[])) AS opt
                               WHERE lower(opt) IN (''security_barrier=true'', ''security_barrier=on'', ''security_barrier=1'')
                           )
                       )
                     ON CONFLICT (view_oid) DO NOTHING';
                GET DIAGNOSTICS v_added_count = ROW_COUNT;
                EXIT WHEN v_added_count = 0;
            END LOOP;
        END IF;
    END IF;

    -- 1. Re-assert security_invoker and security_barrier on every alterable view.
    FOR v_rec IN
        SELECT view_oid, schema_name, view_name
        FROM _reassert_rls_views
        WHERE can_alter = TRUE
        ORDER BY schema_name, view_name
    LOOP
        EXECUTE format(
            'ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)',
            v_rec.schema_name,
            v_rec.view_name
        );
        v_repaired_count := v_repaired_count + 1;
    END LOOP;

    -- 2. For repaired entity base views (and alternate base views whose entity's
    --    primary BaseView carries security_invoker), grant missing cdp_* SELECT
    --    on the entity's own BaseTable (matching CodeGen's primary-view guard).
    IF v_repaired_count > 0 AND to_regclass(v_entity_table) IS NOT NULL THEN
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
             WHERE rv.can_alter = TRUE
               AND pg_catalog.pg_has_role(current_user, bt.relowner, ''USAGE'')'
            || CASE
                WHEN to_regclass(v_alt_view_table) IS NOT NULL THEN
                    ' UNION
                      SELECT DISTINCT rv.view_oid, bt_ns.nspname AS table_schema, bt.relname AS table_name, bt.oid AS table_oid
                      FROM _reassert_rls_views rv
                      JOIN ${flyway:defaultSchema}."EntityAlternateBaseView" abv
                        ON abv."ViewName" = rv.view_name
                      JOIN ${flyway:defaultSchema}."Entity" e
                        ON e."ID" = abv."EntityID"
                       AND COALESCE(abv."SchemaName", e."SchemaName") = rv.schema_name
                      JOIN pg_catalog.pg_namespace pv_ns ON pv_ns.nspname = e."SchemaName"
                      JOIN pg_catalog.pg_class pv
                        ON pv.relnamespace = pv_ns.oid
                       AND pv.relname = e."BaseView"
                       AND pv.relkind = ''v''
                      JOIN pg_catalog.pg_namespace bt_ns ON bt_ns.nspname = e."SchemaName"
                      JOIN pg_catalog.pg_class bt
                        ON bt.relnamespace = bt_ns.oid
                       AND bt.relname = e."BaseTable"
                       AND bt.relkind IN (''r'', ''p'')
                      WHERE rv.can_alter = TRUE
                        AND pg_catalog.pg_has_role(current_user, bt.relowner, ''USAGE'')
                        AND EXISTS (
                            SELECT 1
                            FROM unnest(COALESCE(pv.reloptions, ARRAY[]::text[])) AS opt
                            WHERE lower(opt) IN (''security_invoker=true'', ''security_invoker=on'', ''security_invoker=1'')
                        )'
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

    SELECT
        count(*)::int,
        string_agg(format('%I.%I (owner %I)', schema_name, view_name, owner_name), ', ' ORDER BY schema_name, view_name)
    INTO v_skipped_count, v_skipped_list
    FROM _reassert_rls_views
    WHERE can_alter = FALSE;

    DROP TABLE pg_temp._reassert_rls_views;

    IF v_repaired_count > 0 THEN
        RAISE NOTICE 'Re-asserted security_invoker and security_barrier on % PostgreSQL view(s).', v_repaired_count;
    END IF;

    IF v_skipped_count > 0 THEN
        RAISE WARNING 'Skipped % PostgreSQL view(s) missing security_invoker/security_barrier because current_user (%) lacks USAGE on owner: %',
            v_skipped_count, current_user, v_skipped_list;
    END IF;
END $mj_reassert_layered_rls_reloptions$;
