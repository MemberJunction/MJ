-- ============================================================================
-- spRebindLayeredOuterView: alias of a quoted inner view, and dependents of a
-- rebuilt outer view.
-- ============================================================================
--
-- Alias. pg_get_viewdef quotes mixed-case names, so an outer view reads back as
--     FROM __mj."vwScheduledJobs" j
-- The alias test accepts an optional closing quote after the inner view name, and
-- the function restars the view as SELECT j.*.
--
-- Dependents. When CREATE OR REPLACE VIEW cannot change the outer view (a new inner
-- column moves the column order), the function drops the outer view with CASCADE
-- and creates it again. Before the drop it saves:
--   - the grants on the outer view,
--   - each view that depends on the outer view, at any depth, with its grants,
--   - each function that depends on the outer view or on one of those views.
-- After the outer view is created, it grants the outer view again, creates the
-- dependent views again in depth order with their grants, and restores the
-- functions. Example: vwScheduledJobsDueNow selects from vwScheduledJobsActive.
--
-- The body is V202608252300's, with these two changes only.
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
    v_outer_grants text;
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

    -- Alias after FROM <qual.inner> [AS] alias
    IF v_rest ~* ('^from[[:space:]].*' || p_InnerView || '"?[[:space:]]+(as[[:space:]]+)?') THEN
        v_alias := btrim(regexp_replace(
            regexp_replace(v_rest, '^from[[:space:]]+\S+[[:space:]]+(as[[:space:]]+)?', '', 'i'),
            '[[:space:]].*$',
            ''
        ));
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

    BEGIN
        EXECUTE v_create;
    EXCEPTION WHEN invalid_table_definition THEN
        -- Views that depend on the outer view, at any depth, with their grants.
        CREATE TEMP TABLE IF NOT EXISTS _rebind_view_deps (
            view_oid oid,
            depth int,
            schema_name text,
            view_name text,
            relkind "char",
            definition text,
            grants_sql text
        ) ON COMMIT DROP;
        DELETE FROM _rebind_view_deps;

        INSERT INTO _rebind_view_deps (view_oid, depth, schema_name, view_name, relkind, definition, grants_sql)
        WITH RECURSIVE deps(view_oid, depth) AS (
            SELECT DISTINCT r.ev_class, 1
            FROM pg_depend d
            JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
            WHERE d.refobjid = v_outer_oid
              AND r.ev_class <> v_outer_oid
            UNION
            SELECT DISTINCT r.ev_class, deps.depth + 1
            FROM deps
            JOIN pg_depend d ON d.refobjid = deps.view_oid
            JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
            WHERE r.ev_class <> deps.view_oid
        )
        SELECT c.oid,
               max(deps.depth),
               n.nspname,
               c.relname,
               c.relkind,
               regexp_replace(pg_get_viewdef(c.oid, true), ';[[:space:]]*$', ''),
               (SELECT string_agg(
                    format('GRANT %s ON %I.%I TO %s;', g.privilege_type, n.nspname, c.relname,
                           CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee)) END),
                    E'\n')
                FROM aclexplode(c.relacl) g
                WHERE g.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'))
        FROM deps
        JOIN pg_class c ON c.oid = deps.view_oid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        GROUP BY c.oid, n.nspname, c.relname, c.relkind;

        -- Grants on the outer view itself.
        SELECT string_agg(
                   format('GRANT %s ON %I.%I TO %s;', g.privilege_type, p_Schema, p_OuterView,
                          CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee)) END),
                   E'\n')
          INTO v_outer_grants
        FROM pg_class c, aclexplode(c.relacl) g
        WHERE c.oid = v_outer_oid
          AND g.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER');

        -- Functions that depend on the outer view or on a dependent view.
        CREATE TEMP TABLE IF NOT EXISTS _rebind_fn_deps (
            definition text
        ) ON COMMIT DROP;
        DELETE FROM _rebind_fn_deps;

        INSERT INTO _rebind_fn_deps (definition)
        SELECT DISTINCT pg_get_functiondef(pp.oid)
        FROM pg_depend d
        JOIN pg_proc pp ON pp.oid = d.objid AND d.classid = 'pg_proc'::regclass
        WHERE d.refobjid = v_outer_oid
           OR d.refobjid IN (SELECT view_oid FROM _rebind_view_deps)
        UNION
        SELECT DISTINCT pg_get_functiondef(pp.oid)
        FROM pg_proc pp
        JOIN pg_type pt ON pp.prorettype = pt.oid
        WHERE pt.typrelid = v_outer_oid
           OR pt.typrelid IN (SELECT view_oid FROM _rebind_view_deps);

        EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', p_Schema, p_OuterView);
        EXECUTE format('CREATE VIEW %I.%I AS %s', p_Schema, p_OuterView, v_restarred);
        IF v_outer_grants IS NOT NULL THEN
            EXECUTE v_outer_grants;
        END IF;

        -- A dependent view that cannot be created again fails the call, so no view is lost silently.
        FOR rec IN SELECT * FROM _rebind_view_deps ORDER BY depth, view_name LOOP
            IF rec.relkind = 'm' THEN
                EXECUTE format('CREATE MATERIALIZED VIEW %I.%I AS %s', rec.schema_name, rec.view_name, rec.definition);
            ELSE
                EXECUTE format('CREATE VIEW %I.%I AS %s', rec.schema_name, rec.view_name, rec.definition);
            END IF;
            IF rec.grants_sql IS NOT NULL THEN
                EXECUTE rec.grants_sql;
            END IF;
        END LOOP;

        FOR rec IN SELECT definition FROM _rebind_fn_deps LOOP
            BEGIN
                EXECUTE rec.definition;
            EXCEPTION WHEN OTHERS THEN
                RAISE NOTICE 'spRebindLayeredOuterView: skipped function restore: %', SQLERRM;
            END;
        END LOOP;
    END;
END;
$fn$;
