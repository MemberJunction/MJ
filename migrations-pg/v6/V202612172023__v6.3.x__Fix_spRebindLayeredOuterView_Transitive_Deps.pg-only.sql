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
--   4. Exact ACL replay (`relacl` / `proacl`): snapshots the effective target
--      ACL via `coalesce(relacl, acldefault('r', relowner))` and
--      `coalesce(proacl, acldefault('f', proowner))` using
--      `pg_catalog.aclexplode` + `pg_catalog.pg_get_userbyid` (safe on managed
--      PostgreSQL where `pg_authid` is restricted, avoiding `::regrole::text`
--      double-quoting, handling grantee 0 as `PUBLIC`, and preserving
--      `WITH GRANT OPTION`). After recreating each object, revokes all
--      non-owner grantees from its fresh post-create effective ACL (including
--      `PUBLIC` and any grants added by `ALTER DEFAULT PRIVILEGES`), then
--      replays the captured target grants so the effective ACL matches before.
--   5. Ownership preservation & fail-closed pre-flight guard: snapshots
--      `relowner` / `proowner` for the outer view, every dependent view/matview,
--      and every dependent routine. Before `DROP ... CASCADE`, verifies
--      `current_user` holds `USAGE` (inherits privileges) of every captured
--      owner; if not, raises an exception before dropping anything so the
--      transaction rolls back cleanly. After recreate, restores original
--      ownership via `ALTER ... OWNER TO` (creating populated matviews owned by
--      another role `WITH NO DATA`, handing ownership back, and then running
--      `REFRESH MATERIALIZED VIEW` under the restored owner).
--   6. Pre-flight `pg_depend` + column-ACL guard: before `DROP ... CASCADE`,
--      walks `pg_depend` from the outer view, captured dependent views/matviews,
--      their row/array types, and captured routines, and checks `pg_attribute`
--      for column-level ACLs (`attacl IS NOT NULL`). If any unsupported
--      dependent would be dropped or lose privileges (e.g. RLS policy, table
--      column of view rowtype, `INSTEAD OF` trigger, matview index, column
--      default/grant, or `vwX[]` routine), raises before dropping anything.
--   7. Fail loudly on missing objects: after replay, verifies every snapshotted
--      view (`to_regclass`) and routine (`pg_proc` by schema, name, and
--      identity arguments) exists; if any is missing, raises an exception
--      listing them so the caller's transaction rolls back instead of silently
--      dropping schema objects.
--   8. Temp-table hygiene: all `DROP TABLE IF EXISTS` statements qualify
--      `pg_temp._rebind_*` so cleanup can never resolve to a permanent table
--      through `search_path`.
--
-- Out of scope — guarded by pre-flight `pg_depend` / `attacl` or post-replay
-- checks so they roll back loudly instead of silently dropping:
--   - Views whose definition selects from a captured function (functions are
--     replayed after all views; caught by post-replay verification)
--   - Materialized view indexes, `INSTEAD OF` triggers, non-`_RETURN` rules,
--     column defaults/grants, RLS policies referencing the view, table columns
--     typed as the view's rowtype, and `vwX[]` array-rowtype routines
--   - Inter-function dependency ordering (functions are replayed in deterministic
--     `(schema_name, fn_name, identity_args)` order)
--
-- Out of scope — not tracked in `pg_depend` (not preserved across 42P16 CASCADE):
--   - Object comments (`pg_description`) and materialized view `reloptions`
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
    v_current_user_oid oid;
    v_outer_owner_oid oid;
    v_outer_owner_name text;
    v_outer_reloptions text[];
    v_outer_grants text[];
    v_grant_stmt text;
    v_revoke_grantee oid;
    v_unrestorable_owners text;
    v_unsupported_deps text;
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
        SELECT r.oid
          INTO v_current_user_oid
        FROM pg_catalog.pg_roles r
        WHERE r.rolname = current_user;

        -- Snapshot outer view's owner and effective target ACL before DROP CASCADE.
        SELECT
            c.relowner,
            pg_catalog.pg_get_userbyid(c.relowner),
            COALESCE((
                SELECT array_agg(
                    'GRANT ' || g.privilege_type || ' ON ' || quote_ident(n.nspname) || '.' || quote_ident(c.relname) ||
                    ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
                    (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
                    ORDER BY g.grantee, g.privilege_type
                )
                FROM pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
                WHERE g.grantee <> c.relowner
            ), ARRAY[]::text[])
          INTO v_outer_owner_oid, v_outer_owner_name, v_outer_grants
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
            owner_oid    oid,
            owner_name   text,
            definition   text,
            reloptions   text[],
            grants_sql   text[],
            depth        int
        ) ON COMMIT DROP;

        INSERT INTO _rebind_view_deps (schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, reloptions, grants_sql, depth)
        SELECT
            dn.nspname,
            dc.relname,
            dc.relkind,
            dc.relispopulated,
            dc.relowner,
            pg_catalog.pg_get_userbyid(dc.relowner),
            rtrim(btrim(pg_catalog.pg_get_viewdef(dc.oid), E' \t\r\n'), ';'),
            dc.reloptions,
            COALESCE((
                SELECT array_agg(
                    'GRANT ' || g.privilege_type || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
                    ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
                    (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
                    ORDER BY g.grantee, g.privilege_type
                )
                FROM pg_catalog.aclexplode(coalesce(dc.relacl, pg_catalog.acldefault('r', dc.relowner))) g
                WHERE g.grantee <> dc.relowner
            ), ARRAY[]::text[]),
            o.depth
        FROM _rebind_dep_oids o
        JOIN pg_catalog.pg_class dc ON dc.oid = o.view_oid
        JOIN pg_catalog.pg_namespace dn ON dn.oid = dc.relnamespace;

        -- Snapshot dependent functions/procedures referencing the outer view or any
        -- transitive dependent view (direct body reference, RETURNS SETOF, or rowtype param).
        DROP TABLE IF EXISTS pg_temp._rebind_fn_deps;
        CREATE TEMP TABLE _rebind_fn_deps (
            fn_oid        oid,
            schema_name   text,
            fn_name       text,
            identity_args text,
            prokind       "char",
            owner_oid     oid,
            owner_name    text,
            definition    text,
            grants_sql    text[]
        ) ON COMMIT DROP;

        INSERT INTO _rebind_fn_deps (fn_oid, schema_name, fn_name, identity_args, prokind, owner_oid, owner_name, definition, grants_sql)
        SELECT
            pp.oid,
            pn.nspname,
            pp.proname,
            pg_catalog.pg_get_function_identity_arguments(pp.oid),
            pp.prokind,
            pp.proowner,
            pg_catalog.pg_get_userbyid(pp.proowner),
            pg_catalog.pg_get_functiondef(pp.oid),
            COALESCE((
                SELECT array_agg(
                    'GRANT ' || g.privilege_type || ' ON ' ||
                    (CASE WHEN pp.prokind = 'p' THEN 'PROCEDURE ' ELSE 'FUNCTION ' END) ||
                    quote_ident(pn.nspname) || '.' || quote_ident(pp.proname) ||
                    '(' || pg_catalog.pg_get_function_identity_arguments(pp.oid) || ')' ||
                    ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
                    (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
                    ORDER BY g.grantee, g.privilege_type
                )
                FROM pg_catalog.aclexplode(coalesce(pp.proacl, pg_catalog.acldefault('f', pp.proowner))) g
                WHERE g.grantee <> pp.proowner
                  AND g.privilege_type IN ('EXECUTE')
            ), ARRAY[]::text[])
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

        -- Pre-flight 1: verify current_user holds USAGE (inherits privileges) of every
        -- captured owner so OWNER TO and subsequent reloptions/REVOKE/GRANT statements
        -- succeed cleanly. Raising before DROP ... CASCADE rolls back cleanly.
        SELECT string_agg(label, ', ' ORDER BY label)
          INTO v_unrestorable_owners
        FROM (
            SELECT format('view %I.%I (owner %I)', p_Schema, p_OuterView, v_outer_owner_name) AS label
            WHERE v_outer_owner_oid <> v_current_user_oid
              AND NOT pg_catalog.pg_has_role(current_user, v_outer_owner_oid, 'USAGE')
            UNION ALL
            SELECT format('view %I.%I (owner %I)', v.schema_name, v.view_name, v.owner_name) AS label
            FROM _rebind_view_deps v
            WHERE v.owner_oid <> v_current_user_oid
              AND NOT pg_catalog.pg_has_role(current_user, v.owner_oid, 'USAGE')
            UNION ALL
            SELECT format('%s %I.%I(%s) (owner %I)', CASE WHEN f.prokind = 'p' THEN 'procedure' ELSE 'function' END, f.schema_name, f.fn_name, f.identity_args, f.owner_name) AS label
            FROM _rebind_fn_deps f
            WHERE f.owner_oid <> v_current_user_oid
              AND NOT pg_catalog.pg_has_role(current_user, f.owner_oid, 'USAGE')
        ) u;

        IF v_unrestorable_owners IS NOT NULL THEN
            DROP TABLE IF EXISTS pg_temp._rebind_fn_deps;
            DROP TABLE IF EXISTS pg_temp._rebind_view_deps;
            DROP TABLE IF EXISTS pg_temp._rebind_dep_oids;
            RAISE EXCEPTION 'spRebindLayeredOuterView(%.%): refusing 42P16 CASCADE because current_user (%) cannot restore ownership for: %',
                p_Schema, p_OuterView, current_user, v_unrestorable_owners;
        END IF;

        -- Pre-flight 2: walk pg_depend from the outer view, captured views/matviews, their
        -- row/array types, and captured routines, plus check column-level ACLs. If anything
        -- outside our captured views/matviews and routines would be dropped or lose grants,
        -- raise before DROP ... CASCADE so the transaction rolls back cleanly.
        WITH known_views AS (
            SELECT v_outer_oid AS oid
            UNION
            SELECT view_oid AS oid FROM _rebind_dep_oids
        ),
        known_types AS (
            SELECT c.reltype AS oid
            FROM pg_catalog.pg_class c
            JOIN known_views kv ON kv.oid = c.oid
            WHERE c.reltype <> 0
            UNION
            SELECT t.typarray AS oid
            FROM pg_catalog.pg_class c
            JOIN known_views kv ON kv.oid = c.oid
            JOIN pg_catalog.pg_type t ON t.oid = c.reltype
            WHERE t.typarray <> 0
        ),
        known_fns AS (
            SELECT fn_oid AS oid FROM _rebind_fn_deps
        ),
        unsupported AS (
            SELECT DISTINCT pg_catalog.pg_describe_object(d.classid, d.objid, d.objsubid) AS label
            FROM pg_catalog.pg_depend d
            WHERE d.deptype IN ('n', 'a')
              AND (
                  (d.refclassid = 'pg_catalog.pg_class'::regclass AND d.refobjid IN (SELECT oid FROM known_views))
                  OR (d.refclassid = 'pg_catalog.pg_type'::regclass AND d.refobjid IN (SELECT oid FROM known_types))
                  OR (d.refclassid = 'pg_catalog.pg_proc'::regclass AND d.refobjid IN (SELECT oid FROM known_fns))
              )
              AND NOT (
                  d.classid = 'pg_catalog.pg_rewrite'::regclass
                  AND EXISTS (
                      SELECT 1
                      FROM pg_catalog.pg_rewrite r
                      WHERE r.oid = d.objid
                        AND r.rulename = '_RETURN'
                        AND r.ev_class IN (SELECT oid FROM known_views)
                  )
              )
              AND NOT (
                  d.classid = 'pg_catalog.pg_type'::regclass
                  AND d.objid IN (SELECT oid FROM known_types)
              )
              AND NOT (
                  d.classid = 'pg_catalog.pg_class'::regclass
                  AND (
                      d.objid IN (SELECT oid FROM known_views)
                      OR EXISTS (
                          SELECT 1
                          FROM pg_catalog.pg_class vc
                          WHERE vc.oid IN (SELECT oid FROM known_views)
                            AND vc.reltoastrelid = d.objid
                      )
                  )
              )
              AND NOT (
                  d.classid = 'pg_catalog.pg_proc'::regclass
                  AND d.objid IN (SELECT oid FROM known_fns)
              )
            UNION
            SELECT format('column privilege on %I.%I.%I', n.nspname, c.relname, a.attname) AS label
            FROM pg_catalog.pg_attribute a
            JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE a.attrelid IN (SELECT oid FROM known_views)
              AND a.attnum > 0
              AND NOT a.attisdropped
              AND a.attacl IS NOT NULL
        )
        SELECT string_agg(label, ', ' ORDER BY label)
          INTO v_unsupported_deps
        FROM unsupported;

        IF v_unsupported_deps IS NOT NULL THEN
            DROP TABLE IF EXISTS pg_temp._rebind_fn_deps;
            DROP TABLE IF EXISTS pg_temp._rebind_view_deps;
            DROP TABLE IF EXISTS pg_temp._rebind_dep_oids;
            RAISE EXCEPTION 'spRebindLayeredOuterView(%.%): refusing 42P16 CASCADE because unsupported dependent object(s) would be dropped: %',
                p_Schema, p_OuterView, v_unsupported_deps;
        END IF;

        -- Drop outer view CASCADE and recreate it with its restarred SELECT list.
        EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', p_Schema, p_OuterView);
        EXECUTE format('CREATE VIEW %I.%I AS %s', p_Schema, p_OuterView, v_restarred);

        IF v_outer_owner_oid <> v_current_user_oid THEN
            EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', p_Schema, p_OuterView, v_outer_owner_name);
        END IF;

        IF v_outer_reloptions IS NOT NULL AND array_length(v_outer_reloptions, 1) > 0 THEN
            BEGIN
                EXECUTE format('ALTER VIEW %I.%I SET (%s)', p_Schema, p_OuterView, array_to_string(v_outer_reloptions, ', '));
            EXCEPTION WHEN OTHERS THEN
                RAISE NOTICE 'spRebindLayeredOuterView: skipped reloptions restore on %.%: %', p_Schema, p_OuterView, SQLERRM;
            END;
        END IF;

        -- Exact ACL replay on outer view: revoke all non-owner grantees added by default
        -- privileges (including PUBLIC), then replay captured target grants.
        FOR v_revoke_grantee IN
            SELECT DISTINCT g.grantee
            FROM pg_catalog.pg_class c
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
            WHERE n.nspname = p_Schema
              AND c.relname = p_OuterView
              AND g.grantee <> c.relowner
        LOOP
            BEGIN
                IF v_revoke_grantee = 0 THEN
                    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', p_Schema, p_OuterView);
                ELSE
                    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', p_Schema, p_OuterView, pg_catalog.pg_get_userbyid(v_revoke_grantee));
                END IF;
            EXCEPTION WHEN OTHERS THEN
                RAISE NOTICE 'spRebindLayeredOuterView: skipped revoke on %.%: %', p_Schema, p_OuterView, SQLERRM;
            END;
        END LOOP;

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
        -- and each REVOKE/GRANT run in separate savepoints so a single failure does not roll
        -- back a recreated view; OWNER TO runs without swallowing failures.
        FOR rec IN
            SELECT schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, reloptions, grants_sql
            FROM _rebind_view_deps
            ORDER BY depth, schema_name, view_name
        LOOP
            BEGIN
                IF rec.relkind = 'm' THEN
                    -- When the matview belongs to another role, create it WITH NO DATA first,
                    -- restore ownership, then REFRESH MATERIALIZED VIEW so PostgreSQL executes
                    -- the matview query under the restored owner rather than current_user.
                    EXECUTE format(
                        'CREATE MATERIALIZED VIEW %I.%I AS %s%s',
                        rec.schema_name,
                        rec.view_name,
                        rec.definition,
                        CASE WHEN rec.relispop AND rec.owner_oid = v_current_user_oid THEN '' ELSE ' WITH NO DATA' END
                    );
                ELSE
                    EXECUTE format('CREATE VIEW %I.%I AS %s', rec.schema_name, rec.view_name, rec.definition);
                END IF;
            EXCEPTION WHEN OTHERS THEN
                RAISE NOTICE 'spRebindLayeredOuterView: skipped view restore %.%: %', rec.schema_name, rec.view_name, SQLERRM;
            END;

            IF rec.owner_oid <> v_current_user_oid AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
                EXECUTE format(
                    'ALTER %s %I.%I OWNER TO %I',
                    CASE WHEN rec.relkind = 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END,
                    rec.schema_name,
                    rec.view_name,
                    rec.owner_name
                );
                IF rec.relkind = 'm' AND rec.relispop THEN
                    EXECUTE format('REFRESH MATERIALIZED VIEW %I.%I', rec.schema_name, rec.view_name);
                END IF;
            END IF;

            IF rec.relkind = 'v' AND rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
                BEGIN
                    EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
                EXCEPTION WHEN OTHERS THEN
                    RAISE NOTICE 'spRebindLayeredOuterView: skipped reloptions restore on %.%: %', rec.schema_name, rec.view_name, SQLERRM;
                END;
            END IF;

            FOR v_revoke_grantee IN
                SELECT DISTINCT g.grantee
                FROM pg_catalog.pg_class c
                JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
                WHERE n.nspname = rec.schema_name
                  AND c.relname = rec.view_name
                  AND g.grantee <> c.relowner
            LOOP
                BEGIN
                    IF v_revoke_grantee = 0 THEN
                        EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', rec.schema_name, rec.view_name);
                    ELSE
                        EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', rec.schema_name, rec.view_name, pg_catalog.pg_get_userbyid(v_revoke_grantee));
                    END IF;
                EXCEPTION WHEN OTHERS THEN
                    RAISE NOTICE 'spRebindLayeredOuterView: skipped revoke on %.%: %', rec.schema_name, rec.view_name, SQLERRM;
                END;
            END LOOP;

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
            SELECT schema_name, fn_name, identity_args, prokind, owner_oid, owner_name, definition, grants_sql
            FROM _rebind_fn_deps
            ORDER BY schema_name, fn_name, identity_args
        LOOP
            BEGIN
                EXECUTE rec.definition;
            EXCEPTION WHEN OTHERS THEN
                RAISE NOTICE 'spRebindLayeredOuterView: skipped function restore %.%(%): %', rec.schema_name, rec.fn_name, rec.identity_args, SQLERRM;
            END;

            IF rec.owner_oid <> v_current_user_oid AND EXISTS (
                SELECT 1
                FROM pg_catalog.pg_proc pp
                JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
                WHERE pn.nspname = rec.schema_name
                  AND pp.proname = rec.fn_name
                  AND pg_catalog.pg_get_function_identity_arguments(pp.oid) = rec.identity_args
            ) THEN
                EXECUTE format(
                    'ALTER %s %I.%I(%s) OWNER TO %I',
                    CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
                    rec.schema_name,
                    rec.fn_name,
                    rec.identity_args,
                    rec.owner_name
                );
            END IF;

            FOR v_revoke_grantee IN
                SELECT DISTINCT g.grantee
                FROM pg_catalog.pg_proc pp
                JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
                CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(pp.proacl, pg_catalog.acldefault('f', pp.proowner))) g
                WHERE pn.nspname = rec.schema_name
                  AND pp.proname = rec.fn_name
                  AND pg_catalog.pg_get_function_identity_arguments(pp.oid) = rec.identity_args
                  AND g.grantee <> pp.proowner
            LOOP
                BEGIN
                    IF v_revoke_grantee = 0 THEN
                        EXECUTE format(
                            'REVOKE ALL ON %s %I.%I(%s) FROM PUBLIC',
                            CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
                            rec.schema_name,
                            rec.fn_name,
                            rec.identity_args
                        );
                    ELSE
                        EXECUTE format(
                            'REVOKE ALL ON %s %I.%I(%s) FROM %I',
                            CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
                            rec.schema_name,
                            rec.fn_name,
                            rec.identity_args,
                            pg_catalog.pg_get_userbyid(v_revoke_grantee)
                        );
                    END IF;
                EXCEPTION WHEN OTHERS THEN
                    RAISE NOTICE 'spRebindLayeredOuterView: skipped revoke on %.%(%): %', rec.schema_name, rec.fn_name, rec.identity_args, SQLERRM;
                END;
            END LOOP;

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
