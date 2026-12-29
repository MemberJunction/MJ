-- ============================================================================
-- Restore PostgreSQL runtime role schema usage, default privileges, and
-- EntityPermission-aligned view/base-table/sequence/introspection grants for
-- cdp_Developer, cdp_Integration, and cdp_UI.
--
-- Idempotent and safe on managed PostgreSQL (uses pg_catalog.pg_roles and
-- pg_has_role, never pg_authid, and handles non-superuser database owners).
-- Restores SELECT for Read-allowed roles on ungranted (relacl IS NULL) entity
-- BaseViews, and on the generated view behind a BaseView the role can read.
-- Gates every base-table grant on both
-- EntityPermission (Allow minus Deny) and existing BaseView / CRUD routine
-- privileges. Sensitive entities whose views and routines were revoked stay
-- closed; lookup tables whose security_invoker views remain readable by those
-- roles (such as UserConnectedAccountType) deliberately receive base-table
-- SELECT so those views succeed for non-owner runtime logins.
-- ============================================================================

DO $mj_restore_runtime_role_grants$
DECLARE
    v_schema CONSTANT text := '${flyway:defaultSchema}';
    v_schema_oid oid;
    v_schema_owner oid;
    v_role text;
    v_rec RECORD;
    v_seq_grants int := 0;
    v_view_grants int := 0;
    v_table_grants int := 0;
    v_support_grants int := 0;
    v_has_metadata boolean := FALSE;
    v_has_gen_view_col boolean := FALSE;
    v_has_deleted_at boolean := FALSE;
BEGIN
    -- 1. Ensure standard MJ runtime roles exist (non-fatal if current_user lacks CREATEROLE).
    FOREACH v_role IN ARRAY ARRAY['cdp_Developer', 'cdp_Integration', 'cdp_UI'] LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = v_role) THEN
            BEGIN
                EXECUTE format('CREATE ROLE %I NOLOGIN', v_role);
            EXCEPTION
                WHEN duplicate_object THEN NULL;
                WHEN insufficient_privilege THEN
                    RAISE WARNING 'Cannot create missing role % as %: insufficient privilege', v_role, current_user;
            END;
        END IF;
    END LOOP;

    SELECT oid, nspowner
      INTO v_schema_oid, v_schema_owner
      FROM pg_catalog.pg_namespace
     WHERE nspname = v_schema;

    IF v_schema_oid IS NULL THEN
        RETURN;
    END IF;

    -- 2. Grant schema USAGE and configure ALTER DEFAULT PRIVILEGES for future objects.
    FOREACH v_role IN ARRAY ARRAY['cdp_Developer', 'cdp_Integration', 'cdp_UI'] LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = v_role) THEN
            CONTINUE;
        END IF;

        IF pg_catalog.pg_has_role(current_user, v_schema_owner, 'USAGE') THEN
            EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', v_schema, v_role);
        END IF;

        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT ON TABLES TO %I', v_schema, v_role);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT USAGE, SELECT ON SEQUENCES TO %I', v_schema, v_role);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT EXECUTE ON FUNCTIONS TO %I', v_schema, v_role);

        IF v_role IN ('cdp_Developer', 'cdp_Integration') THEN
            EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT INSERT, UPDATE, DELETE ON TABLES TO %I', v_schema, v_role);
        END IF;
    END LOOP;

    -- 3. Grant USAGE, SELECT on existing sequences in the core schema.
    FOR v_rec IN
        SELECT c.oid AS seq_oid, c.relname AS seq_name, pr.oid AS role_oid, pr.rolname AS role_name
          FROM pg_catalog.pg_class c
          CROSS JOIN pg_catalog.pg_roles pr
         WHERE c.relnamespace = v_schema_oid
           AND c.relkind = 'S'
           AND pg_catalog.pg_has_role(current_user, c.relowner, 'USAGE')
           AND pr.rolname IN ('cdp_Developer', 'cdp_Integration', 'cdp_UI')
         ORDER BY c.relname, pr.rolname
    LOOP
        IF NOT (
            pg_catalog.has_sequence_privilege(v_rec.role_oid, v_rec.seq_oid, 'USAGE')
            AND pg_catalog.has_sequence_privilege(v_rec.role_oid, v_rec.seq_oid, 'SELECT')
        ) THEN
            EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %I.%I TO %I', v_schema, v_rec.seq_name, v_rec.role_name);
            v_seq_grants := v_seq_grants + 1;
        END IF;
    END LOOP;

    -- 4. Grant SELECT on non-entity metadata introspection views and EXECUTE on metadata sync functions.
    FOR v_rec IN
        SELECT c.oid AS view_oid, c.relname AS view_name, pr.oid AS role_oid, pr.rolname AS role_name
          FROM pg_catalog.pg_class c
          CROSS JOIN pg_catalog.pg_roles pr
         WHERE c.relnamespace = v_schema_oid
           AND c.relkind = 'v'
           AND c.relname IN (
               'vwSQLTablesAndEntities',
               'vwSQLColumnsAndEntityFields',
               'vwForeignKeys',
               'vwTablePrimaryKeys',
               'vwTableUniqueKeys'
           )
           AND pg_catalog.pg_has_role(current_user, c.relowner, 'USAGE')
           AND pr.rolname IN ('cdp_Developer', 'cdp_Integration', 'cdp_UI')
         ORDER BY c.relname, pr.rolname
    LOOP
        IF NOT pg_catalog.has_table_privilege(v_rec.role_oid, v_rec.view_oid, 'SELECT') THEN
            EXECUTE format('GRANT SELECT ON %I.%I TO %I', v_schema, v_rec.view_name, v_rec.role_name);
            v_support_grants := v_support_grants + 1;
        END IF;
    END LOOP;

    FOR v_rec IN
        SELECT p.oid AS proc_oid, p.oid::regprocedure AS proc_sig, pr.oid AS role_oid, pr.rolname AS role_name
          FROM pg_catalog.pg_proc p
          CROSS JOIN pg_catalog.pg_roles pr
         WHERE p.pronamespace = v_schema_oid
           AND p.proname IN (
               'spUpdateExistingEntitiesFromSchema',
               'spUpdateSchemaInfoFromDatabase',
               'spDeleteUnneededEntityFields',
               'spUpdateExistingEntityFieldsFromSchema',
               'spSetDefaultColumnWidthWhereNeeded',
               'spRecompileAllViews'
           )
           AND pg_catalog.pg_has_role(current_user, p.proowner, 'USAGE')
           AND pr.rolname IN ('cdp_Developer', 'cdp_Integration')
         ORDER BY p.proname, pr.rolname
    LOOP
        IF NOT pg_catalog.has_function_privilege(v_rec.role_oid, v_rec.proc_oid, 'EXECUTE') THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', v_rec.proc_sig, v_rec.role_name);
            v_support_grants := v_support_grants + 1;
        END IF;
    END LOOP;

    -- 4b. Grant SELECT to Read-allowed roles on the views that upgraded databases cover through
    --     default privileges:
    --       * an entity BaseView whose relacl IS NULL (e.g. vwLatestFeatureValues). A BaseView with
    --         any ACL is left alone, because a revoked role leaves no trace in it. The exception is
    --         vwLatestFeatureValues: no migration revokes it, but it can hold an mj_rls_bypass grant.
    --       * an entity GeneratedBaseViewName (e.g. vwRubricEvaluationsGenerated) when the role can
    --         read the BaseView in front of it. Its own ACL does not decide: it can already hold a
    --         grant to another role, such as mj_rls_bypass.
    v_has_metadata := (
        to_regclass(format('%I."Entity"', v_schema)) IS NOT NULL
        AND to_regclass(format('%I."EntityPermission"', v_schema)) IS NOT NULL
        AND to_regclass(format('%I."Role"', v_schema)) IS NOT NULL
    );

    IF v_has_metadata THEN
        SELECT EXISTS (
            SELECT 1
              FROM pg_catalog.pg_attribute a
              JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
             WHERE c.relnamespace = v_schema_oid
               AND c.relname = 'Entity'
               AND a.attname = 'GeneratedBaseViewName'
               AND a.attnum > 0
               AND NOT a.attisdropped
        ) INTO v_has_gen_view_col;

        FOR v_rec IN EXECUTE format(
            $q$
            WITH target_roles AS (
                SELECT pr.oid AS role_oid, pr.rolname AS role_name
                  FROM pg_catalog.pg_roles pr
                 WHERE pr.rolname IN ('cdp_Developer', 'cdp_Integration', 'cdp_UI')
            ),
            entity_views AS (
                SELECT e."ID" AS entity_id, e."BaseView" AS view_name, e."BaseView" AS base_view_name, FALSE AS is_generated
                  FROM %I."Entity" e
                 WHERE e."SchemaName" = %L
                   AND btrim(COALESCE(e."BaseView", '')) <> ''
                UNION
                SELECT e."ID" AS entity_id, %s AS view_name, e."BaseView" AS base_view_name, TRUE AS is_generated
                  FROM %I."Entity" e
                 WHERE e."SchemaName" = %L
                   AND btrim(COALESCE(%s, '')) <> ''
            ),
            candidate_views AS (
                SELECT DISTINCT
                    ev.entity_id,
                    v.oid AS view_oid,
                    v.relname AS view_name,
                    bv.oid AS base_view_oid,
                    bv.relacl IS NULL AS base_view_ungranted
                  FROM entity_views ev
                  JOIN pg_catalog.pg_class v
                    ON v.relnamespace = %L::oid
                   AND v.relname = ev.view_name
                   AND v.relkind = 'v'
                   AND (ev.is_generated OR v.relacl IS NULL OR v.relname = 'vwLatestFeatureValues')
                   AND pg_catalog.pg_has_role(current_user, v.relowner, 'USAGE')
                  JOIN pg_catalog.pg_class bv
                    ON bv.relnamespace = %L::oid
                   AND bv.relname = ev.base_view_name
                   AND bv.relkind = 'v'
            )
            SELECT
                cv.view_oid,
                cv.view_name,
                tr.role_oid,
                tr.role_name
              FROM candidate_views cv
              JOIN %I."EntityPermission" ep ON ep."EntityID" = cv.entity_id
              JOIN %I."Role" r ON r."ID" = ep."RoleID"
              JOIN target_roles tr ON lower(btrim(r."SQLName")) = lower(tr.role_name)
             WHERE cv.base_view_ungranted
                OR cv.view_oid = cv.base_view_oid
                OR pg_catalog.has_table_privilege(tr.role_oid, cv.base_view_oid, 'SELECT')
             GROUP BY cv.view_oid, cv.view_name, tr.role_oid, tr.role_name
            HAVING BOOL_OR(ep."CanRead" = TRUE AND lower(btrim(COALESCE(ep."Type", 'Allow'))) <> 'deny')
               AND NOT BOOL_OR(ep."CanRead" = TRUE AND lower(btrim(COALESCE(ep."Type", 'Allow'))) = 'deny')
             ORDER BY cv.view_name, tr.role_name
            $q$,
            v_schema, v_schema,
            CASE WHEN v_has_gen_view_col THEN 'e."GeneratedBaseViewName"' ELSE 'NULL::text' END,
            v_schema, v_schema,
            CASE WHEN v_has_gen_view_col THEN 'e."GeneratedBaseViewName"' ELSE 'NULL::text' END,
            v_schema_oid, v_schema_oid,
            v_schema, v_schema
        ) LOOP
            IF NOT pg_catalog.has_table_privilege(v_rec.role_oid, v_rec.view_oid, 'SELECT') THEN
                EXECUTE format('GRANT SELECT ON %I.%I TO %I', v_schema, v_rec.view_name, v_rec.role_name);
                v_view_grants := v_view_grants + 1;
            END IF;
        END LOOP;
    END IF;

    -- 5. Restore missing base-table privileges strictly for registered non-virtual entities,
    --    dual-gated on EntityPermission (Allow minus Deny) AND existing BaseView / CRUD routine
    --    privileges so sensitive entities whose views/routines were revoked (and internal
    --    non-entity tables such as UserEffectivePrincipal) are never re-granted.
    IF v_has_metadata THEN
        FOR v_rec IN EXECUTE format(
            $q$
            WITH target_roles AS (
                SELECT pr.oid AS role_oid, pr.rolname AS role_name
                  FROM pg_catalog.pg_roles pr
                 WHERE pr.rolname IN ('cdp_Developer', 'cdp_Integration', 'cdp_UI')
            ),
            effective_perms AS (
                SELECT
                    e."ID" AS entity_id,
                    e."BaseTable" AS table_name,
                    e."BaseView" AS view_name,
                    COALESCE(NULLIF(btrim(e."spCreate"), ''), 'spCreate' || e."BaseTable") AS sp_create_name,
                    COALESCE(NULLIF(btrim(e."spUpdate"), ''), 'spUpdate' || e."BaseTable") AS sp_update_name,
                    COALESCE(NULLIF(btrim(e."spDelete"), ''), 'spDelete' || e."BaseTable") AS sp_delete_name,
                    COALESCE(NULLIF(btrim(e."DeleteType"), ''), 'Hard') AS delete_type,
                    tr.role_oid,
                    tr.role_name,
                    (
                        BOOL_OR(ep."CanRead" = TRUE AND lower(btrim(COALESCE(ep."Type", 'Allow'))) <> 'deny')
                        AND NOT BOOL_OR(ep."CanRead" = TRUE AND lower(btrim(COALESCE(ep."Type", 'Allow'))) = 'deny')
                    ) AS can_read,
                    (
                        BOOL_OR(ep."CanCreate" = TRUE AND lower(btrim(COALESCE(ep."Type", 'Allow'))) <> 'deny')
                        AND NOT BOOL_OR(ep."CanCreate" = TRUE AND lower(btrim(COALESCE(ep."Type", 'Allow'))) = 'deny')
                    ) AS can_create,
                    (
                        BOOL_OR(ep."CanUpdate" = TRUE AND lower(btrim(COALESCE(ep."Type", 'Allow'))) <> 'deny')
                        AND NOT BOOL_OR(ep."CanUpdate" = TRUE AND lower(btrim(COALESCE(ep."Type", 'Allow'))) = 'deny')
                    ) AS can_update,
                    (
                        BOOL_OR(ep."CanDelete" = TRUE AND lower(btrim(COALESCE(ep."Type", 'Allow'))) <> 'deny')
                        AND NOT BOOL_OR(ep."CanDelete" = TRUE AND lower(btrim(COALESCE(ep."Type", 'Allow'))) = 'deny')
                    ) AS can_delete
                FROM %I."Entity" e
                JOIN %I."EntityPermission" ep ON ep."EntityID" = e."ID"
                JOIN %I."Role" r ON r."ID" = ep."RoleID"
                JOIN target_roles tr ON lower(btrim(r."SQLName")) = lower(tr.role_name)
                WHERE e."SchemaName" = %L
                  AND COALESCE(e."VirtualEntity", FALSE) = FALSE
                  AND btrim(COALESCE(e."BaseTable", '')) <> ''
                GROUP BY
                    e."ID", e."BaseTable", e."BaseView",
                    e."spCreate", e."spUpdate", e."spDelete", e."DeleteType",
                    tr.role_oid, tr.role_name
            )
            SELECT
                ep.table_name,
                ep.delete_type,
                ep.role_oid,
                ep.role_name,
                bt.oid AS table_oid,
                (
                    ep.can_read
                    AND bv.oid IS NOT NULL
                    AND pg_catalog.has_table_privilege(ep.role_oid, bv.oid, 'SELECT')
                ) AS grant_select,
                (
                    ep.can_create
                    AND EXISTS (
                        SELECT 1 FROM pg_catalog.pg_proc p
                         WHERE p.pronamespace = %L::oid
                           AND p.proname = ep.sp_create_name
                           AND pg_catalog.has_function_privilege(ep.role_oid, p.oid, 'EXECUTE')
                    )
                    AND NOT EXISTS (
                        SELECT 1 FROM pg_catalog.pg_proc p
                         WHERE p.pronamespace = %L::oid
                           AND p.proname = ep.sp_create_name
                           AND NOT pg_catalog.has_function_privilege(ep.role_oid, p.oid, 'EXECUTE')
                    )
                ) AS grant_insert,
                (
                    ep.can_update
                    AND EXISTS (
                        SELECT 1 FROM pg_catalog.pg_proc p
                         WHERE p.pronamespace = %L::oid
                           AND p.proname = ep.sp_update_name
                           AND pg_catalog.has_function_privilege(ep.role_oid, p.oid, 'EXECUTE')
                    )
                    AND NOT EXISTS (
                        SELECT 1 FROM pg_catalog.pg_proc p
                         WHERE p.pronamespace = %L::oid
                           AND p.proname = ep.sp_update_name
                           AND NOT pg_catalog.has_function_privilege(ep.role_oid, p.oid, 'EXECUTE')
                    )
                ) AS grant_update,
                (
                    ep.can_delete
                    AND EXISTS (
                        SELECT 1 FROM pg_catalog.pg_proc p
                         WHERE p.pronamespace = %L::oid
                           AND p.proname = ep.sp_delete_name
                           AND pg_catalog.has_function_privilege(ep.role_oid, p.oid, 'EXECUTE')
                    )
                    AND NOT EXISTS (
                        SELECT 1 FROM pg_catalog.pg_proc p
                         WHERE p.pronamespace = %L::oid
                           AND p.proname = ep.sp_delete_name
                           AND NOT pg_catalog.has_function_privilege(ep.role_oid, p.oid, 'EXECUTE')
                    )
                ) AS grant_delete
            FROM effective_perms ep
            JOIN pg_catalog.pg_class bt
              ON bt.relnamespace = %L::oid
             AND bt.relname = ep.table_name
             AND bt.relkind IN ('r', 'p')
             AND pg_catalog.pg_has_role(current_user, bt.relowner, 'USAGE')
            LEFT JOIN pg_catalog.pg_class bv
              ON bv.relnamespace = %L::oid
             AND bv.relname = ep.view_name
             AND bv.relkind = 'v'
            ORDER BY ep.table_name, ep.role_name
            $q$,
            v_schema, v_schema, v_schema, v_schema,
            v_schema_oid, v_schema_oid,
            v_schema_oid, v_schema_oid,
            v_schema_oid, v_schema_oid,
            v_schema_oid, v_schema_oid
        ) LOOP
            IF v_rec.grant_select AND NOT pg_catalog.has_table_privilege(v_rec.role_oid, v_rec.table_oid, 'SELECT') THEN
                EXECUTE format('GRANT SELECT ON TABLE %I.%I TO %I', v_schema, v_rec.table_name, v_rec.role_name);
                v_table_grants := v_table_grants + 1;
            END IF;

            IF v_rec.grant_insert AND NOT pg_catalog.has_table_privilege(v_rec.role_oid, v_rec.table_oid, 'INSERT') THEN
                EXECUTE format('GRANT INSERT ON TABLE %I.%I TO %I', v_schema, v_rec.table_name, v_rec.role_name);
                v_table_grants := v_table_grants + 1;
            END IF;

            IF v_rec.grant_update AND NOT pg_catalog.has_table_privilege(v_rec.role_oid, v_rec.table_oid, 'UPDATE') THEN
                EXECUTE format('GRANT UPDATE ON TABLE %I.%I TO %I', v_schema, v_rec.table_name, v_rec.role_name);
                v_table_grants := v_table_grants + 1;
            END IF;

            IF v_rec.grant_delete THEN
                IF v_rec.delete_type <> 'Hard' THEN
                    SELECT EXISTS (
                        SELECT 1
                          FROM pg_catalog.pg_attribute a
                         WHERE a.attrelid = v_rec.table_oid
                           AND a.attname = '__mj_DeletedAt'
                           AND a.attnum > 0
                           AND NOT a.attisdropped
                    ) INTO v_has_deleted_at;

                    IF v_has_deleted_at THEN
                        IF NOT pg_catalog.has_column_privilege(v_rec.role_oid, v_rec.table_oid, '__mj_DeletedAt', 'UPDATE') THEN
                            EXECUTE format('GRANT UPDATE ("__mj_DeletedAt") ON TABLE %I.%I TO %I', v_schema, v_rec.table_name, v_rec.role_name);
                            v_table_grants := v_table_grants + 1;
                        END IF;
                    ELSIF NOT pg_catalog.has_table_privilege(v_rec.role_oid, v_rec.table_oid, 'DELETE') THEN
                        EXECUTE format('GRANT DELETE ON TABLE %I.%I TO %I', v_schema, v_rec.table_name, v_rec.role_name);
                        v_table_grants := v_table_grants + 1;
                    END IF;
                ELSIF NOT pg_catalog.has_table_privilege(v_rec.role_oid, v_rec.table_oid, 'DELETE') THEN
                    EXECUTE format('GRANT DELETE ON TABLE %I.%I TO %I', v_schema, v_rec.table_name, v_rec.role_name);
                    v_table_grants := v_table_grants + 1;
                END IF;
            END IF;
        END LOOP;
    END IF;

    RAISE NOTICE 'Restored PostgreSQL runtime role grants on schema %: % view grant(s), % table grant(s), % sequence grant(s), % metadata support grant(s).',
        v_schema, v_view_grants, v_table_grants, v_seq_grants, v_support_grants;
END $mj_restore_runtime_role_grants$;
