-- ============================================================================
-- Fix: spRebindLayeredOuterView must preserve transitive dependent views,
--      dependent routines, reloptions (both normal and 42P16 paths), and ACL
--      grants on 42P16 CASCADE, and fail loudly if any object cannot be
--      restored.
-- ============================================================================
--
-- Based directly on V202612142200__v6.3.x__Fix_spRebindLayeredOuterView_Quoted_InnerView.pg-only.sql
-- (preserving its double-quoted inner-view alias parse, multiline FROM strip,
-- and explicit-whitespace btrim calls).
--
-- When an inner generated base view (vw<Entity>Generated) gains a column and
-- the app-owned outer view (vw<Entity>) appends computed columns after `g.*`
-- (or `<alias>.*`), re-expanding the star shifts the trailing column's ordinal
-- position. PostgreSQL rejects `CREATE OR REPLACE VIEW` with SQLSTATE 42P16
-- (`invalid_table_definition`).
--
-- Defects fixed relative to V202612142200:
--   1. Transitive dependent views & materialized views: V202612142200's 42P16
--      handler ran `DROP VIEW ... CASCADE` and captured ONLY direct `pg_proc`
--      dependents of `v_outer_oid`. It now traverses `pg_depend` + `pg_rewrite`
--      recursively (ordered by `MAX(depth)`, filtered by `refclassid`) to
--      capture and restore every transitive dependent view and materialized
--      view (stripping trailing `;` so unpopulated materialized views restore
--      with `WITH NO DATA`).
--   2. Dependent routines: captures `pg_proc` (`prokind IN ('f', 'p')`)
--      referencing `v_outer_oid` or any transitive dependent view via
--      `prorettype = c.reltype` or `pg_depend` (filtered by `refclassid` for
--      `pg_class` and `pg_type`, covering `RETURNS SETOF`, direct references,
--      and rowtype parameters).
--   3. `reloptions` (`security_invoker`, `security_barrier`): verified on
--      PostgreSQL 17 that `CREATE OR REPLACE VIEW` clears existing `reloptions`
--      even on the normal (non-42P16) path. Both paths now snapshot
--      `v_outer_reloptions` before executing DDL and re-assert them afterward.
--      Dependent views' `reloptions` are also restored, each in its own
--      savepoint separate from `CREATE VIEW`.
--   4. ACL grants (`relacl` / `proacl`): snapshots and replays grants on the
--      outer view, every restored dependent view/matview, and every restored
--      routine using `pg_catalog.aclexplode` + `pg_catalog.pg_get_userbyid`
--      (safe on managed PostgreSQL where `pg_authid` is restricted, avoiding
--      `::regrole::text` double-quoting, handling grantee 0 as `PUBLIC`, and
--      preserving `WITH GRANT OPTION`). When an object's original ACL was
--      non-null and excluded `PUBLIC`, prefixes `REVOKE ALL ... FROM PUBLIC`
--      (using schema-qualified `pg_get_function_identity_arguments` for
--      routines) so restored routines do not fall back to PostgreSQL's default
--      `PUBLIC EXECUTE`. Each grant statement runs in its own savepoint.
--   5. Fail loudly on missing objects: after replay, verifies every snapshotted
--      view (`to_regclass`) and routine (`pg_proc` by schema, name, and
--      identity arguments) exists; if any is missing, raises an exception
--      listing them so the caller's transaction rolls back instead of silently
--      dropping schema objects.
--   6. Temp-table hygiene: all `DROP TABLE IF EXISTS` statements qualify
--      `pg_temp._rebind_*` so cleanup can never resolve to a permanent table
--      through `search_path`.
--
-- Out of scope (not captured here, and not captured by V202612142200 either):
--   - Views referencing the outer view's composite row type without `pg_rewrite`
--     dependency
--   - Views whose definition selects from a captured function (functions are
--     replayed after all views)
--   - Materialized view indexes and materialized view `reloptions`
--   - Object comments (`pg_description`), `INSTEAD OF` triggers, and rules
--   - Object ownership (`relowner` / `proowner`) when the caller is not the
--     original owner
--   - Functions with array-typed view rowtype arguments (e.g. `vwFoo[]`) and
--     aggregate/window routines (`prokind IN ('a', 'w')`)
--   - Inter-function dependency ordering (functions are replayed in deterministic
--     `(schema_name, fn_name, identity_args)` order)
--   - Note: the post-replay verification ensures that if any unsupported dependency
--     prevents a snapshotted view or routine from being restored, the rebind
--     aborts with a clear error instead of silently leaving it absent.
--
-- Shipped as a NEW `.pg-only.sql` migration (matching V202608252300 and
-- V202612142200) because Skyway skips already-applied versions.
-- ============================================================================

CREATE OR REPLACE FUNCTION ${flyway:defaultSchema}."spRebindLayeredOuterView"(
    p_Schema text,
    p_OuterView text,
    p_InnerView text
)
RETURNS void
LANGUAGE plpgsql
AS $fn$
DECLARE
    v_outer_oid oid;
    v_inner_oid oid;
    v_outer_reloptions text[];
    v_outer_grants text[];
    v_grant_stmt text;
    v_missing_objs text;
    v_def text;
    v_from_pos int;
    v_select_list text;
    v_rest text;
    v_alias text := 'g';
    v_items text[];
    v_item text;
    v_extras text := '';
    v_consumed int := 0;
    v_inner_cols text[];
    v_col text;
    v_restarred text;
    v_create text;
    v_i int;
    v_depth int;
    v_ch text;
    v_q text;
    v_start int;
    rec RECORD;
BEGIN
    v_outer_oid := to_regclass(format('%I.%I', p_Schema, p_OuterView));
    v_inner_oid := to_regclass(format('%I.%I', p_Schema, p_InnerView));
    IF v_outer_oid IS NULL OR v_inner_oid IS NULL THEN
        RETURN;
    END IF;

    SELECT array_agg(a.attname ORDER BY a.attnum)
      INTO v_inner_cols
    FROM pg_attribute a
    WHERE a.attrelid = v_inner_oid
      AND a.attnum > 0
      AND NOT a.attisdropped;

    IF v_inner_cols IS NULL OR array_length(v_inner_cols, 1) IS NULL THEN
        RETURN;
    END IF;

    v_def := btrim(pg_get_viewdef(v_outer_oid, true), E' \t\r\n');
    IF right(v_def, 1) = ';' THEN
        v_def := btrim(left(v_def, length(v_def) - 1), E' \t\r\n');
    END IF;
    IF v_def !~* '^select\y' THEN
        RAISE NOTICE 'spRebindLayeredOuterView: %I.%I definition is not a SELECT', p_Schema, p_OuterView;
        RETURN;
    END IF;

    -- Top-level FROM
    v_depth := 0;
    v_from_pos := 0;
    v_i := 1;
    WHILE v_i <= length(v_def) LOOP
        v_ch := substr(v_def, v_i, 1);
        IF v_ch IN ('''', '"') THEN
            v_q := v_ch;
            v_i := v_i + 1;
            WHILE v_i <= length(v_def) LOOP
                IF substr(v_def, v_i, 1) = v_q THEN
                    IF substr(v_def, v_i + 1, 1) = v_q THEN
                        v_i := v_i + 2;
                        CONTINUE;
                    END IF;
                    v_i := v_i + 1;
                    EXIT;
                END IF;
                v_i := v_i + 1;
            END LOOP;
            CONTINUE;
        END IF;
        IF v_ch = '(' THEN
            v_depth := v_depth + 1;
            v_i := v_i + 1;
            CONTINUE;
        END IF;
        IF v_ch = ')' THEN
            v_depth := v_depth - 1;
            v_i := v_i + 1;
            CONTINUE;
        END IF;
        IF v_depth = 0 AND lower(substr(v_def, v_i, 4)) = 'from'
           AND (v_i = 1 OR substr(v_def, v_i - 1, 1) !~ '[[:alnum:]_$]')
           AND (v_i + 4 > length(v_def) OR substr(v_def, v_i + 4, 1) !~ '[[:alnum:]_$]') THEN
            v_from_pos := v_i;
            EXIT;
        END IF;
        v_i := v_i + 1;
    END LOOP;

    IF v_from_pos = 0 THEN
        RAISE NOTICE 'spRebindLayeredOuterView: no FROM in %I.%I', p_Schema, p_OuterView;
        RETURN;
    END IF;

    v_select_list := btrim(substr(v_def, 1, v_from_pos - 1), E' \t\r\n');
    v_select_list := btrim(regexp_replace(v_select_list, '^select\y', '', 'i'), E' \t\r\n');
    v_rest := btrim(substr(v_def, v_from_pos), E' \t\r\n');

    -- Alias after FROM <qual."inner"> [AS] alias (handles optional double-quotes and multiline WHERE)
    IF v_rest ~* ('^from[[:space:]].*' || p_InnerView || '"?[[:space:]]+(as[[:space:]]+)?') THEN
        v_alias := btrim(regexp_replace(
            regexp_replace(v_rest, '^from[[:space:]]+\S+[[:space:]]+(as[[:space:]]+)?', '', 'i'),
            '[[:space:]][\s\S]*$',
            ''
        ), E' \t\r\n');
        v_alias := trim(both '"' from v_alias);
        IF v_alias IS NULL OR v_alias = '' OR lower(v_alias) IN ('where', 'join', 'left', 'right', 'inner', 'full', 'cross', 'group', 'order', 'limit', 'offset') THEN
            v_alias := 'g';
        END IF;
    END IF;

    -- Split SELECT list on top-level commas
    v_items := ARRAY[]::text[];
    v_depth := 0;
    v_start := 1;
    v_i := 1;
    WHILE v_i <= length(v_select_list) LOOP
        v_ch := substr(v_select_list, v_i, 1);
        IF v_ch IN ('''', '"') THEN
            v_q := v_ch;
            v_i := v_i + 1;
            WHILE v_i <= length(v_select_list) LOOP
                IF substr(v_select_list, v_i, 1) = v_q THEN
                    IF substr(v_select_list, v_i + 1, 1) = v_q THEN
                        v_i := v_i + 2;
                        CONTINUE;
                    END IF;
                    v_i := v_i + 1;
                    EXIT;
                END IF;
                v_i := v_i + 1;
            END LOOP;
            CONTINUE;
        END IF;
        IF v_ch = '(' THEN
            v_depth := v_depth + 1;
        ELSIF v_ch = ')' THEN
            v_depth := v_depth - 1;
        ELSIF v_ch = ',' AND v_depth = 0 THEN
            v_items := array_append(v_items, btrim(substr(v_select_list, v_start, v_i - v_start), E' \t\r\n'));
            v_start := v_i + 1;
        END IF;
        v_i := v_i + 1;
    END LOOP;
    v_items := array_append(v_items, btrim(substr(v_select_list, v_start), E' \t\r\n'));

    IF v_items[1] ~ ('^"?' || v_alias || '"?\.\*$') OR btrim(v_items[1], E' \t\r\n') = '*' THEN
        v_consumed := 1;
    ELSE
        FOREACH v_item IN ARRAY v_items LOOP
            v_item := btrim(v_item, E' \t\r\n');
            v_item := regexp_replace(v_item, '::[[:alnum:]_."[:space:]()]+$', '');
            v_item := btrim(v_item, E' \t\r\n');
            v_item := regexp_replace(v_item, '[[:space:]]+[Aa][Ss][[:space:]]+"?[A-Za-z_][A-Za-z0-9_$]*"?$', '');
            -- strip alias.
            IF v_item ~ ('^"?' || v_alias || '"?\.') THEN
                v_item := regexp_replace(v_item, '^"?[A-Za-z_][A-Za-z0-9_$]*"?\.', '');
            END IF;
            v_col := trim(both '"' from v_item);
            IF v_col = ANY (v_inner_cols) THEN
                v_consumed := v_consumed + 1;
            ELSE
                EXIT;
            END IF;
        END LOOP;
    END IF;

    IF v_consumed = 0 THEN
        RAISE NOTICE 'spRebindLayeredOuterView: %I.%I is not a g.* wrapper over %I', p_Schema, p_OuterView, p_InnerView;
        RETURN;
    END IF;

    IF v_consumed < coalesce(array_length(v_items, 1), 0) THEN
        v_extras := array_to_string(v_items[v_consumed + 1 : array_length(v_items, 1)], E',\n    ');
    END IF;

    IF v_extras IS NULL OR btrim(v_extras, E' \t\r\n') = '' THEN
        v_restarred := format('SELECT %I.*%s%s', v_alias, E'\n', v_rest);
    ELSE
        v_restarred := format('SELECT %I.*,%s    %s%s%s', v_alias, E'\n', v_extras, E'\n', v_rest);
    END IF;

    v_create := format('CREATE OR REPLACE VIEW %I.%I AS %s', p_Schema, p_OuterView, v_restarred);

    -- Capture outer view reloptions before CREATE OR REPLACE (PostgreSQL clears
    -- reloptions such as security_invoker / security_barrier on CREATE OR REPLACE VIEW).
    SELECT c.reloptions
      INTO v_outer_reloptions
    FROM pg_catalog.pg_class c
    WHERE c.oid = v_outer_oid;

    BEGIN
        EXECUTE v_create;
        IF v_outer_reloptions IS NOT NULL AND array_length(v_outer_reloptions, 1) > 0 THEN
            EXECUTE format('ALTER VIEW %I.%I SET (%s)', p_Schema, p_OuterView, array_to_string(v_outer_reloptions, ', '));
        END IF;
    EXCEPTION WHEN invalid_table_definition THEN
        -- Snapshot outer view's relacl before DROP CASCADE.
        SELECT
            CASE
                WHEN c.relacl IS NULL THEN NULL
                ELSE (
                    CASE
                        WHEN NOT EXISTS (SELECT 1 FROM pg_catalog.aclexplode(c.relacl) g0 WHERE g0.grantee = 0)
                        THEN ARRAY[format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', n.nspname, c.relname)]
                        ELSE ARRAY[]::text[]
                    END
                    || COALESCE((
                        SELECT array_agg(
                            'GRANT ' || g.privilege_type || ' ON ' || quote_ident(n.nspname) || '.' || quote_ident(c.relname) ||
                            ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
                            (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
                            ORDER BY g.grantee, g.privilege_type
                        )
                        FROM pg_catalog.aclexplode(c.relacl) g
                        WHERE g.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')
                    ), ARRAY[]::text[])
                )
            END
          INTO v_outer_grants
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE c.oid = v_outer_oid;

        -- Snapshot all transitive dependent views / materialized views, keyed by
        -- longest dependency depth so replay creates each view after every view it reads.
        DROP TABLE IF EXISTS pg_temp._rebind_dep_oids;
        CREATE TEMP TABLE _rebind_dep_oids (
            view_oid oid,
            depth    int
        ) ON COMMIT DROP;

        INSERT INTO _rebind_dep_oids (view_oid, depth)
        WITH RECURSIVE deps(view_oid, depth) AS (
            SELECT DISTINCT dc.oid, 1
            FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_catalog.pg_rewrite'::regclass
            JOIN pg_catalog.pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
            WHERE d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.refobjid = v_outer_oid
              AND dc.oid <> v_outer_oid
          UNION
            SELECT dc.oid, deps.depth + 1
            FROM deps
            JOIN pg_catalog.pg_depend d
              ON d.refclassid = 'pg_catalog.pg_class'::regclass
             AND d.refobjid = deps.view_oid
            JOIN pg_catalog.pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_catalog.pg_rewrite'::regclass
            JOIN pg_catalog.pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
            WHERE dc.oid <> deps.view_oid
              AND deps.depth < 50
        )
        SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

        DROP TABLE IF EXISTS pg_temp._rebind_view_deps;
        CREATE TEMP TABLE _rebind_view_deps (
            schema_name  text,
            view_name    text,
            relkind      "char",
            relispop     boolean,
            definition   text,
            reloptions   text[],
            grants_sql   text[],
            depth        int
        ) ON COMMIT DROP;

        INSERT INTO _rebind_view_deps (schema_name, view_name, relkind, relispop, definition, reloptions, grants_sql, depth)
        SELECT
            dn.nspname,
            dc.relname,
            dc.relkind,
            dc.relispopulated,
            rtrim(btrim(pg_catalog.pg_get_viewdef(dc.oid), E' \t\r\n'), ';'),
            dc.reloptions,
            CASE
                WHEN dc.relacl IS NULL THEN NULL
                ELSE (
                    CASE
                        WHEN NOT EXISTS (SELECT 1 FROM pg_catalog.aclexplode(dc.relacl) g0 WHERE g0.grantee = 0)
                        THEN ARRAY[format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', dn.nspname, dc.relname)]
                        ELSE ARRAY[]::text[]
                    END
                    || COALESCE((
                        SELECT array_agg(
                            'GRANT ' || g.privilege_type || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
                            ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
                            (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
                            ORDER BY g.grantee, g.privilege_type
                        )
                        FROM pg_catalog.aclexplode(dc.relacl) g
                        WHERE g.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')
                    ), ARRAY[]::text[])
                )
            END,
            o.depth
        FROM _rebind_dep_oids o
        JOIN pg_catalog.pg_class dc ON dc.oid = o.view_oid
        JOIN pg_catalog.pg_namespace dn ON dn.oid = dc.relnamespace;

        -- Snapshot dependent functions/procedures referencing the outer view or any
        -- transitive dependent view (direct body reference, RETURNS SETOF, or rowtype param).
        DROP TABLE IF EXISTS pg_temp._rebind_fn_deps;
        CREATE TEMP TABLE _rebind_fn_deps (
            schema_name   text,
            fn_name       text,
            identity_args text,
            prokind       "char",
            definition    text,
            grants_sql    text[]
        ) ON COMMIT DROP;

        INSERT INTO _rebind_fn_deps (schema_name, fn_name, identity_args, prokind, definition, grants_sql)
        SELECT
            pn.nspname,
            pp.proname,
            pg_catalog.pg_get_function_identity_arguments(pp.oid),
            pp.prokind,
            pg_catalog.pg_get_functiondef(pp.oid),
            CASE
                WHEN pp.proacl IS NULL THEN NULL
                ELSE (
                    CASE
                        WHEN NOT EXISTS (SELECT 1 FROM pg_catalog.aclexplode(pp.proacl) g0 WHERE g0.grantee = 0)
                        THEN ARRAY[format(
                            'REVOKE ALL ON %s %I.%I(%s) FROM PUBLIC',
                            CASE WHEN pp.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
                            pn.nspname,
                            pp.proname,
                            pg_catalog.pg_get_function_identity_arguments(pp.oid)
                        )]
                        ELSE ARRAY[]::text[]
                    END
                    || COALESCE((
                        SELECT array_agg(
                            'GRANT ' || g.privilege_type || ' ON ' ||
                            (CASE WHEN pp.prokind = 'p' THEN 'PROCEDURE ' ELSE 'FUNCTION ' END) ||
                            quote_ident(pn.nspname) || '.' || quote_ident(pp.proname) ||
                            '(' || pg_catalog.pg_get_function_identity_arguments(pp.oid) || ')' ||
                            ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
                            (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
                            ORDER BY g.grantee, g.privilege_type
                        )
                        FROM pg_catalog.aclexplode(pp.proacl) g
                        WHERE g.privilege_type IN ('EXECUTE')
                    ), ARRAY[]::text[])
                )
            END
        FROM pg_catalog.pg_proc pp
        JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
        WHERE pp.prokind IN ('f', 'p')
          AND EXISTS (
              SELECT 1
              FROM pg_catalog.pg_class c
              WHERE (c.oid = v_outer_oid OR c.oid IN (SELECT view_oid FROM _rebind_dep_oids))
                AND (
                    pp.prorettype = c.reltype
                    OR EXISTS (
                        SELECT 1
                        FROM pg_catalog.pg_depend d
                        WHERE d.classid = 'pg_catalog.pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND (
                              (d.refclassid = 'pg_catalog.pg_class'::regclass AND d.refobjid = c.oid)
                              OR (d.refclassid = 'pg_catalog.pg_type'::regclass AND d.refobjid = c.reltype)
                          )
                    )
                )
          );

        -- Drop outer view CASCADE and recreate it with its restarred SELECT list.
        EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', p_Schema, p_OuterView);
        EXECUTE format('CREATE VIEW %I.%I AS %s', p_Schema, p_OuterView, v_restarred);

        IF v_outer_reloptions IS NOT NULL AND array_length(v_outer_reloptions, 1) > 0 THEN
            BEGIN
                EXECUTE format('ALTER VIEW %I.%I SET (%s)', p_Schema, p_OuterView, array_to_string(v_outer_reloptions, ', '));
            EXCEPTION WHEN OTHERS THEN
                RAISE NOTICE 'spRebindLayeredOuterView: skipped reloptions restore on %.%: %', p_Schema, p_OuterView, SQLERRM;
            END;
        END IF;

        IF v_outer_grants IS NOT NULL AND array_length(v_outer_grants, 1) > 0 THEN
            FOREACH v_grant_stmt IN ARRAY v_outer_grants LOOP
                BEGIN
                    EXECUTE v_grant_stmt;
                EXCEPTION WHEN OTHERS THEN
                    RAISE NOTICE 'spRebindLayeredOuterView: skipped grant restore on %.% (%): %', p_Schema, p_OuterView, v_grant_stmt, SQLERRM;
                END;
            END LOOP;
        END IF;

        -- Replay dependent views in topological depth order. CREATE, ALTER VIEW reloptions,
        -- and each GRANT run in separate savepoints so a single failure does not roll back
        -- a recreated view.
        FOR rec IN
            SELECT schema_name, view_name, relkind, relispop, definition, reloptions, grants_sql
            FROM _rebind_view_deps
            ORDER BY depth, schema_name, view_name
        LOOP
            BEGIN
                IF rec.relkind = 'm' THEN
                    EXECUTE format(
                        'CREATE MATERIALIZED VIEW %I.%I AS %s%s',
                        rec.schema_name,
                        rec.view_name,
                        rec.definition,
                        CASE WHEN rec.relispop THEN '' ELSE ' WITH NO DATA' END
                    );
                ELSE
                    EXECUTE format('CREATE VIEW %I.%I AS %s', rec.schema_name, rec.view_name, rec.definition);
                END IF;
            EXCEPTION WHEN OTHERS THEN
                RAISE NOTICE 'spRebindLayeredOuterView: skipped view restore %.%: %', rec.schema_name, rec.view_name, SQLERRM;
            END;

            IF rec.relkind = 'v' AND rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
                BEGIN
                    EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
                EXCEPTION WHEN OTHERS THEN
                    RAISE NOTICE 'spRebindLayeredOuterView: skipped reloptions restore on %.%: %', rec.schema_name, rec.view_name, SQLERRM;
                END;
            END IF;

            IF rec.grants_sql IS NOT NULL AND array_length(rec.grants_sql, 1) > 0 THEN
                FOREACH v_grant_stmt IN ARRAY rec.grants_sql LOOP
                    BEGIN
                        EXECUTE v_grant_stmt;
                    EXCEPTION WHEN OTHERS THEN
                        RAISE NOTICE 'spRebindLayeredOuterView: skipped grant restore on %.% (%): %', rec.schema_name, rec.view_name, v_grant_stmt, SQLERRM;
                    END;
                END LOOP;
            END IF;
        END LOOP;

        -- Replay dependent functions/procedures after all dependent views exist.
        FOR rec IN
            SELECT schema_name, fn_name, identity_args, definition, grants_sql
            FROM _rebind_fn_deps
            ORDER BY schema_name, fn_name, identity_args
        LOOP
            BEGIN
                EXECUTE rec.definition;
            EXCEPTION WHEN OTHERS THEN
                RAISE NOTICE 'spRebindLayeredOuterView: skipped function restore %.%(%): %', rec.schema_name, rec.fn_name, rec.identity_args, SQLERRM;
            END;

            IF rec.grants_sql IS NOT NULL AND array_length(rec.grants_sql, 1) > 0 THEN
                FOREACH v_grant_stmt IN ARRAY rec.grants_sql LOOP
                    BEGIN
                        EXECUTE v_grant_stmt;
                    EXCEPTION WHEN OTHERS THEN
                        RAISE NOTICE 'spRebindLayeredOuterView: skipped grant restore on %.%(%) (%): %', rec.schema_name, rec.fn_name, rec.identity_args, v_grant_stmt, SQLERRM;
                    END;
                END LOOP;
            END IF;
        END LOOP;

        -- Fail loudly if any snapshotted view or routine could not be restored, so
        -- the caller's transaction rolls back rather than silently losing objects.
        SELECT string_agg(label, ', ' ORDER BY label)
          INTO v_missing_objs
        FROM (
            SELECT format('view %I.%I', v.schema_name, v.view_name) AS label
            FROM _rebind_view_deps v
            WHERE to_regclass(format('%I.%I', v.schema_name, v.view_name)) IS NULL
            UNION ALL
            SELECT format('%s %I.%I(%s)', CASE WHEN f.prokind = 'p' THEN 'procedure' ELSE 'function' END, f.schema_name, f.fn_name, f.identity_args) AS label
            FROM _rebind_fn_deps f
            WHERE NOT EXISTS (
                SELECT 1
                FROM pg_catalog.pg_proc pp
                JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
                WHERE pn.nspname = f.schema_name
                  AND pp.proname = f.fn_name
                  AND pg_catalog.pg_get_function_identity_arguments(pp.oid) = f.identity_args
            )
        ) m;

        DROP TABLE IF EXISTS pg_temp._rebind_fn_deps;
        DROP TABLE IF EXISTS pg_temp._rebind_view_deps;
        DROP TABLE IF EXISTS pg_temp._rebind_dep_oids;

        IF v_missing_objs IS NOT NULL THEN
            RAISE EXCEPTION 'spRebindLayeredOuterView(%.%): failed to restore dependent object(s) after 42P16 CASCADE: %',
                p_Schema, p_OuterView, v_missing_objs;
        END IF;
    END;
END;
$fn$;
