-- ============================================================================
-- Restore missing PostgreSQL base-table SELECT grants for every role permitted
-- by EntityPermission metadata on entities whose primary BaseView carries
-- security_invoker = true (and registered alternate base views over them).
-- ============================================================================
--
-- Scope:
--   1. Targets non-virtual entities in `${flyway:defaultSchema}."Entity"` whose
--      primary `BaseView` carries `security_invoker = true` (plus registered
--      `EntityAlternateBaseView` rows carrying `security_invoker = true` whose
--      entity's primary `BaseView` also carries `security_invoker = true`).
--   2. Resolves each entity's allowed SQL roles using the same Allow-minus-Deny
--      rule as `PostgreSQLCodeGenProvider.partitionRolesByPermission`:
--        - `EntityPermission."CanRead" = TRUE` with non-Deny `Type`
--          (`lower(btrim(coalesce("Type", 'Allow'))) <> 'deny'`), joined to
--          `${flyway:defaultSchema}."Role"` where `btrim("SQLName") <> ''` and
--          `lower(btrim("SQLName")) <> 'public'`;
--        - minus any role (matched case-insensitively on `SQLName`) that has a
--          Deny row (`lower(btrim(coalesce("Type", 'Allow'))) = 'deny'`) with
--          `"CanRead" = TRUE` for the same entity.
--      Never touches `PUBLIC`, and never grants based solely on ad-hoc view
--      privileges outside `EntityPermission`.
--   3. For each allowed role present in `pg_catalog.pg_roles` that holds
--      `SELECT` on the entity's primary `BaseView` and does not already hold
--      `SELECT` on the entity's `BaseTable` (and where `current_user` holds
--      `USAGE` on the table owner), executes:
--        GRANT SELECT ON TABLE <schema>.<table> TO <role>;
--      Requiring `SELECT` on the primary `BaseView` ensures roles whose view
--      and table privileges were explicitly revoked on sensitive entities are
--      never re-granted direct base-table reads.
--   4. Skips missing tables, missing roles, and tables whose owner
--      `current_user` does not inherit (`USAGE`), reporting them via
--      `RAISE WARNING`, and logs the granted count via `RAISE NOTICE`.
--
-- Idempotent and safe on managed PostgreSQL (uses `pg_roles` / `pg_has_role`,
-- never queries `pg_authid`, and runs cleanly when `EntityAlternateBaseView`
-- or core metadata tables are absent).
-- PostgreSQL-only: SQL Server has no `security_invoker` view reloption.
-- ============================================================================

DO $mj_restore_secinv_base_table_grants$
DECLARE
    v_rec RECORD;
    v_granted_count int := 0;
    v_skipped_count int := 0;
    v_skipped_list text;
    v_entity_table text := '${flyway:defaultSchema}."Entity"';
    v_perm_table text := '${flyway:defaultSchema}."EntityPermission"';
    v_role_table text := '${flyway:defaultSchema}."Role"';
    v_alt_view_table text := '${flyway:defaultSchema}."EntityAlternateBaseView"';
BEGIN
    IF to_regclass(v_entity_table) IS NULL
       OR to_regclass(v_perm_table) IS NULL
       OR to_regclass(v_role_table) IS NULL THEN
        RETURN;
    END IF;

    CREATE TEMP TABLE _restore_secinv_targets (
        entity_id        uuid PRIMARY KEY,
        table_schema     text NOT NULL,
        table_name       text NOT NULL,
        primary_view_oid oid  NOT NULL
    ) ON COMMIT DROP;

    CREATE TEMP TABLE _restore_secinv_skipped (
        label text PRIMARY KEY
    ) ON COMMIT DROP;

    -- Collect non-virtual entities whose primary BaseView carries security_invoker
    -- (plus registered alternate base views carrying security_invoker whose entity's
    -- primary BaseView also carries security_invoker).
    EXECUTE
        'INSERT INTO _restore_secinv_targets (entity_id, table_schema, table_name, primary_view_oid)
         SELECT DISTINCT e."ID", e."SchemaName", e."BaseTable", pv.oid
         FROM ${flyway:defaultSchema}."Entity" e
         JOIN pg_catalog.pg_namespace pv_ns ON pv_ns.nspname = e."SchemaName"
         JOIN pg_catalog.pg_class pv
           ON pv.relnamespace = pv_ns.oid
          AND pv.relname = e."BaseView"
          AND pv.relkind = ''v''
         WHERE coalesce(e."VirtualEntity", FALSE) = FALSE
           AND btrim(coalesce(e."BaseTable", '''')) <> ''''
           AND EXISTS (
               SELECT 1
               FROM unnest(COALESCE(pv.reloptions, ARRAY[]::text[])) AS opt
               WHERE lower(opt) IN (''security_invoker=true'', ''security_invoker=on'', ''security_invoker=1'')
           )'
        || CASE
            WHEN to_regclass(v_alt_view_table) IS NOT NULL THEN
                ' UNION
                  SELECT DISTINCT e."ID", e."SchemaName", e."BaseTable", pv.oid
                  FROM ${flyway:defaultSchema}."EntityAlternateBaseView" abv
                  JOIN ${flyway:defaultSchema}."Entity" e ON e."ID" = abv."EntityID"
                  JOIN pg_catalog.pg_namespace av_ns ON av_ns.nspname = coalesce(abv."SchemaName", e."SchemaName")
                  JOIN pg_catalog.pg_class av
                    ON av.relnamespace = av_ns.oid
                   AND av.relname = abv."ViewName"
                   AND av.relkind = ''v''
                  JOIN pg_catalog.pg_namespace pv_ns ON pv_ns.nspname = e."SchemaName"
                  JOIN pg_catalog.pg_class pv
                    ON pv.relnamespace = pv_ns.oid
                   AND pv.relname = e."BaseView"
                   AND pv.relkind = ''v''
                  WHERE coalesce(e."VirtualEntity", FALSE) = FALSE
                    AND btrim(coalesce(e."BaseTable", '''')) <> ''''
                    AND EXISTS (
                        SELECT 1
                        FROM unnest(COALESCE(av.reloptions, ARRAY[]::text[])) AS opt
                        WHERE lower(opt) IN (''security_invoker=true'', ''security_invoker=on'', ''security_invoker=1'')
                    )
                    AND EXISTS (
                        SELECT 1
                        FROM unnest(COALESCE(pv.reloptions, ARRAY[]::text[])) AS opt
                        WHERE lower(opt) IN (''security_invoker=true'', ''security_invoker=on'', ''security_invoker=1'')
                    )'
            ELSE ''
           END
        || ' ON CONFLICT (entity_id) DO NOTHING';

    -- Evaluate each (target entity, CodeGen-allowed SQL role) pair.
    FOR v_rec IN EXECUTE
        'WITH allowed_roles AS (
             SELECT DISTINCT ON (t.entity_id, lower(btrim(r."SQLName")))
                 t.entity_id,
                 t.table_schema,
                 t.table_name,
                 t.primary_view_oid,
                 btrim(r."SQLName") AS role_sql_name
             FROM _restore_secinv_targets t
             JOIN ${flyway:defaultSchema}."EntityPermission" ep
               ON ep."EntityID" = t.entity_id
              AND ep."CanRead" = TRUE
              AND lower(btrim(coalesce(ep."Type", ''Allow''))) <> ''deny''
             JOIN ${flyway:defaultSchema}."Role" r ON r."ID" = ep."RoleID"
             WHERE btrim(coalesce(r."SQLName", '''')) <> ''''
               AND lower(btrim(r."SQLName")) <> ''public''
               AND NOT EXISTS (
                   SELECT 1
                   FROM ${flyway:defaultSchema}."EntityPermission" dep
                   JOIN ${flyway:defaultSchema}."Role" dr ON dr."ID" = dep."RoleID"
                   WHERE dep."EntityID" = t.entity_id
                     AND dep."CanRead" = TRUE
                     AND lower(btrim(coalesce(dep."Type", ''Allow''))) = ''deny''
                     AND lower(btrim(coalesce(dr."SQLName", ''''))) = lower(btrim(r."SQLName"))
               )
             ORDER BY t.entity_id, lower(btrim(r."SQLName")), btrim(r."SQLName")
         )
         SELECT
             ar.table_schema,
             ar.table_name,
             ar.primary_view_oid,
             ar.role_sql_name,
             bt.oid AS table_oid,
             CASE WHEN bt.oid IS NOT NULL THEN pg_catalog.pg_get_userbyid(bt.relowner) ELSE NULL END AS table_owner,
             CASE WHEN bt.oid IS NOT NULL THEN pg_catalog.pg_has_role(current_user, bt.relowner, ''USAGE'') ELSE FALSE END AS can_grant_table,
             pr.oid AS pg_role_oid,
             pr.rolname AS pg_role_name
         FROM allowed_roles ar
         LEFT JOIN pg_catalog.pg_namespace bt_ns ON bt_ns.nspname = ar.table_schema
         LEFT JOIN pg_catalog.pg_class bt
           ON bt.relnamespace = bt_ns.oid
          AND bt.relname = ar.table_name
          AND bt.relkind IN (''r'', ''p'')
         LEFT JOIN pg_catalog.pg_roles pr ON pr.rolname = ar.role_sql_name
         ORDER BY ar.table_schema, ar.table_name, ar.role_sql_name'
    LOOP
        IF v_rec.table_oid IS NULL THEN
            INSERT INTO _restore_secinv_skipped (label)
            VALUES (format('missing table %I.%I', v_rec.table_schema, v_rec.table_name))
            ON CONFLICT (label) DO NOTHING;
            CONTINUE;
        END IF;

        IF NOT v_rec.can_grant_table THEN
            INSERT INTO _restore_secinv_skipped (label)
            VALUES (format('table %I.%I (owner %I)', v_rec.table_schema, v_rec.table_name, v_rec.table_owner))
            ON CONFLICT (label) DO NOTHING;
            CONTINUE;
        END IF;

        IF v_rec.pg_role_oid IS NULL THEN
            INSERT INTO _restore_secinv_skipped (label)
            VALUES (format('missing role %I for %I.%I', v_rec.role_sql_name, v_rec.table_schema, v_rec.table_name))
            ON CONFLICT (label) DO NOTHING;
            CONTINUE;
        END IF;

        IF NOT pg_catalog.has_table_privilege(v_rec.pg_role_oid, v_rec.primary_view_oid, 'SELECT') THEN
            CONTINUE;
        END IF;

        IF NOT pg_catalog.has_table_privilege(v_rec.pg_role_oid, v_rec.table_oid, 'SELECT') THEN
            EXECUTE format(
                'GRANT SELECT ON TABLE %I.%I TO %I',
                v_rec.table_schema,
                v_rec.table_name,
                v_rec.pg_role_name
            );
            v_granted_count := v_granted_count + 1;
        END IF;
    END LOOP;

    SELECT
        count(*)::int,
        string_agg(label, ', ' ORDER BY label)
    INTO v_skipped_count, v_skipped_list
    FROM _restore_secinv_skipped;

    DROP TABLE pg_temp._restore_secinv_skipped;
    DROP TABLE pg_temp._restore_secinv_targets;

    RAISE NOTICE 'Restored SELECT on % PostgreSQL base-table role grant(s) for security_invoker views.', v_granted_count;

    IF v_skipped_count > 0 THEN
        RAISE WARNING 'Skipped % base-table grant target(s) because role/table was missing or current_user (%) lacks USAGE on owner: %',
            v_skipped_count, current_user, v_skipped_list;
    END IF;
END $mj_restore_secinv_base_table_grants$;
