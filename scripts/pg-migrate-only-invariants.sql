-- ============================================================================
-- Invariants of a PostgreSQL database brought up by `mj migrate` alone (no `mj codegen`).
--
-- Run with: psql -v ON_ERROR_STOP=1 -f scripts/pg-migrate-only-invariants.sql
-- Each block RAISEs an EXCEPTION naming what is wrong, so psql exits non-zero on the first failure.
-- Read-only: the field-sync idempotence check runs inside a transaction that is rolled back.
--
-- WHY. A migrate-only PostgreSQL install is the supported production path, and the only check
-- it had was "every migration applies". Each defect below applied cleanly and shipped (#6570):
--   1. EntityField rows parked at Sequence >= 100000 by CodeGen's baked "park, then insert" step,
--      which relies on R__RefreshMetadata to renumber. 37 entities were left in the wrong field order.
--   2. The field sync and its introspection view were the v5.46 baseline copies, so a generated
--      column's expression was reported as its default (#6511) and R__ could not heal anything else.
--   3. Unique indexes over nullable columns accepted duplicates that SQL Server refuses (#5194).
--   4. Alternate base views missed columns of their base view (#6539).
--   5. Anything else R__RefreshMetadata leaves for the next `mj codegen` to "fix" — the sync must
--      be a no-op right after a migrate, or migrate-only metadata differs from CodeGen'd metadata.
--   6. A fresh install skipped the default privileges that upgraded databases have, so a runtime
--      login could hold Read permission on an entity whose view, or a view or table behind it, it
--      could not select from.
--
-- The core schema is __mj, like every file in migrations-pg/v6.
-- ============================================================================
\set ON_ERROR_STOP 1

-- 1. No parked EntityField Sequence survives a migrate.
DO $$
DECLARE v_detail TEXT;
BEGIN
  SELECT string_agg(e."Name" || ' (' || n || ')', ', ' ORDER BY e."Name") INTO v_detail
  FROM (SELECT ef."EntityID", count(*) AS n FROM __mj."EntityField" ef WHERE ef."Sequence" >= 100000 GROUP BY ef."EntityID") p
  JOIN __mj."Entity" e ON e."ID" = p."EntityID";
  IF v_detail IS NOT NULL THEN
    RAISE EXCEPTION 'EntityField rows still parked at Sequence >= 100000 (R__RefreshMetadata did not renumber): %', v_detail;
  END IF;
END $$;

-- 2. The metadata support objects are CodeGen's current ones, not the v5.46 baseline copies.
--    spRecompileAllViews exists only in the current set, and the current view reports no default
--    for a generated column. Content equality with CodeGenLib is gated by
--    scripts/sync-pg-metadata-support-objects.mjs --check.
DO $$
BEGIN
  IF to_regprocedure('__mj."spRecompileAllViews"(text,text)') IS NULL THEN
    RAISE EXCEPTION 'spRecompileAllViews(text,text) is missing: R__RefreshMetadata did not install the CodeGen metadata support objects';
  END IF;
  IF pg_get_viewdef('__mj."vwSQLColumnsAndEntityFields"'::regclass) !~ 'WHEN \(COALESCE\(bt_a\.attgenerated[^)]*\) <> [^)]*\) THEN NULL::text' THEN
    RAISE EXCEPTION 'vwSQLColumnsAndEntityFields still reports a generated column''s expression as its DefaultValue (#6511)';
  END IF;
END $$;

-- 3. A unique index over a nullable column treats NULLs as equal, as SQL Server does, unless its
--    predicate already excludes the NULLs of every nullable key column. Only key columns count
--    (INCLUDE columns take no part in uniqueness). A predicate is trusted to exclude NULLs only
--    when it is an AND of terms, one of which is "col IS NOT NULL": under an OR, rows where the
--    column is NULL can still be indexed.
DO $$
DECLARE v_detail TEXT;
BEGIN
  SELECT string_agg(x.index_name || ' (' || x.nullable_cols || ')', ', ' ORDER BY x.index_name) INTO v_detail
  FROM (
    SELECT c.relname AS index_name,
           string_agg(a.attname, ',') AS nullable_cols
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_class t ON t.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN LATERAL unnest(i.indkey) WITH ORDINALITY k(attnum, ord) ON k.ord <= i.indnkeyatts
    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
    WHERE n.nspname = '__mj'
      AND i.indisunique AND NOT i.indisprimary AND NOT i.indnullsnotdistinct
      AND NOT a.attnotnull
      -- the predicate keeps only rows where this column is NOT NULL
      AND NOT (
            COALESCE(pg_get_expr(i.indpred, i.indrelid), '') !~* '\mOR\M'
        AND COALESCE(pg_get_expr(i.indpred, i.indrelid), '') ~ ('(\(' || quote_ident(a.attname) || ' IS NOT NULL\)|NOT \(' || quote_ident(a.attname) || ' IS NULL\))'))
    GROUP BY c.relname
  ) x;
  IF v_detail IS NOT NULL THEN
    RAISE EXCEPTION 'Unique indexes accept duplicates SQL Server refuses (NULLs distinct; add NULLS NOT DISTINCT): %', v_detail;
  END IF;
END $$;

-- 4. Every alternate base view has exactly its base view's columns: none missing, none extra.
DO $$
DECLARE v_detail TEXT;
BEGIN
  SELECT string_agg(abv."ViewName", ', ' ORDER BY abv."ViewName") INTO v_detail
  FROM __mj."EntityAlternateBaseView" abv
  JOIN __mj."Entity" e ON e."ID" = abv."EntityID"
  WHERE EXISTS (
          (SELECT c.column_name FROM information_schema.columns c WHERE c.table_schema = e."SchemaName" AND c.table_name = e."BaseView"
           EXCEPT
           SELECT c.column_name FROM information_schema.columns c WHERE c.table_schema = e."SchemaName" AND c.table_name = abv."ViewName")
          UNION ALL
          (SELECT c.column_name FROM information_schema.columns c WHERE c.table_schema = e."SchemaName" AND c.table_name = abv."ViewName"
           EXCEPT
           SELECT c.column_name FROM information_schema.columns c WHERE c.table_schema = e."SchemaName" AND c.table_name = e."BaseView"));
  IF v_detail IS NOT NULL THEN
    RAISE EXCEPTION 'Alternate base views differ in columns from their base view (#6539): %', v_detail;
  END IF;
END $$;

-- 5. Every non-virtual EntityField present on an entity's BaseTable is exposed by its BaseView (#3869).
DO $$
DECLARE v_detail TEXT;
BEGIN
  SELECT string_agg(e."Name" || '.' || ef."Name" || ' (view ' || e."BaseView" || ')', ', ' ORDER BY e."Name", ef."Name")
    INTO v_detail
  FROM __mj."EntityField" ef
  JOIN __mj."Entity" e ON e."ID" = ef."EntityID"
  WHERE ef."IsVirtual" = FALSE
    AND e."VirtualEntity" = FALSE
    AND e."BaseView" IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM information_schema.columns tc
      WHERE tc.table_schema = e."SchemaName"
        AND tc.table_name = e."BaseTable"
        AND tc.column_name = ef."Name")
    AND NOT EXISTS (
      SELECT 1 FROM information_schema.columns vc
      WHERE vc.table_schema = e."SchemaName"
        AND vc.table_name = e."BaseView"
        AND vc.column_name = ef."Name");
  IF v_detail IS NOT NULL THEN
    RAISE EXCEPTION 'Non-virtual EntityField columns missing from BaseView (#3869): %', left(v_detail, 2000);
  END IF;
END $$;

-- 6. The field sync has nothing left to do right after a migrate (rolled back either way).
BEGIN;
-- The columns below are every column spUpdateExistingEntityFieldsFromSchema writes. The DO block
-- after the sync is the assertion; the row count it returns is not, because it also lists
-- description-only candidates that the sync does not change.
CREATE TEMP TABLE _inv_ef_before ON COMMIT DROP AS SELECT "ID", "Sequence", "Description", "DefaultValue", "AllowsNull", "Type",
  "Length", "Precision", "Scale", "AutoIncrement", "IsVirtual", "IsComputed", "IsPrimaryKey", "IsUnique", "RelatedEntityID",
  "RelatedEntityFieldName", "AllowUpdateAPI"
  FROM __mj."EntityField";
SELECT count(*) AS "field sync rows returned (informational)" FROM __mj."spUpdateExistingEntityFieldsFromSchema"('sys,staging');
DO $$
DECLARE v_detail TEXT;
BEGIN
  SELECT string_agg(e."Name" || '.' || a."Name", ', ' ORDER BY e."Name", a."Name") INTO v_detail
  FROM _inv_ef_before b
  JOIN __mj."EntityField" a ON a."ID" = b."ID"
  JOIN __mj."Entity" e ON e."ID" = a."EntityID"
  WHERE (a."Sequence", a."Description", a."DefaultValue", a."AllowsNull", a."Type", a."Length", a."Precision", a."Scale",
         a."AutoIncrement", a."IsVirtual", a."IsComputed", a."IsPrimaryKey", a."IsUnique", a."RelatedEntityID",
         a."RelatedEntityFieldName", a."AllowUpdateAPI")
        IS DISTINCT FROM
        (b."Sequence", b."Description", b."DefaultValue", b."AllowsNull", b."Type", b."Length", b."Precision", b."Scale",
         b."AutoIncrement", b."IsVirtual", b."IsComputed", b."IsPrimaryKey", b."IsUnique", b."RelatedEntityID",
         b."RelatedEntityFieldName", b."AllowUpdateAPI");
  IF v_detail IS NOT NULL THEN
    RAISE EXCEPTION 'The EntityField sync still changes fields after a migrate (R__RefreshMetadata left drift): %', left(v_detail, 2000);
  END IF;
END $$;
ROLLBACK;

-- 6. A runtime login, which holds all three cdp_* roles, can read every entity those roles have
--    Read permission on. The exceptions are named: their base views are revoked on purpose, and an
--    ACL cannot show whether a missing grant is deliberate. The read fetches a row, because functions
--    a view calls run as the login and a zero-row query does not check them.
BEGIN;
CREATE ROLE _inv_runtime NOLOGIN IN ROLE "cdp_Developer", "cdp_Integration", "cdp_UI";
DO $$
DECLARE
  v_rec RECORD;
  v_failures TEXT[] := '{}';
  v_read INT := 0;
BEGIN
  FOR v_rec IN
    SELECT e."Name" AS entity_name, v.oid::regclass AS view_ref
    FROM __mj."Entity" e
    JOIN __mj."EntityPermission" ep ON ep."EntityID" = e."ID"
    JOIN __mj."Role" r ON r."ID" = ep."RoleID"
    JOIN pg_class v ON v.relnamespace = '__mj'::regnamespace AND v.relname = e."BaseView" AND v.relkind = 'v'
    WHERE e."SchemaName" = '__mj'
      AND btrim(r."SQLName") IN ('cdp_Developer', 'cdp_Integration', 'cdp_UI')
      -- revoked by V202612150620 (Reassert Sensitive Entity Database Role Grants)
      AND e."Name" NOT IN ('MJ: Communication Subscriptions')
    GROUP BY e."Name", v.oid
    HAVING bool_or(ep."CanRead" AND ep."Type" <> 'Deny') AND NOT bool_or(ep."CanRead" AND ep."Type" = 'Deny')
    ORDER BY e."Name"
  LOOP
    BEGIN
      SET LOCAL ROLE _inv_runtime;
      EXECUTE format('SELECT * FROM %s LIMIT 1', v_rec.view_ref);
      v_read := v_read + 1;
    EXCEPTION WHEN insufficient_privilege THEN
      v_failures := v_failures || format('%s (%s)', v_rec.entity_name, SQLERRM);
    END;
    RESET ROLE;
  END LOOP;
  RAISE NOTICE 'Runtime login read % entities', v_read;
  IF v_read = 0 THEN
    RAISE EXCEPTION 'The runtime login could not read any entity';
  END IF;
  IF cardinality(v_failures) > 0 THEN
    RAISE EXCEPTION 'The runtime login cannot read entities its roles have Read permission on: %', left(array_to_string(v_failures, '; '), 4000);
  END IF;
END $$;
ROLLBACK;

\echo 'PostgreSQL migrate-only invariants: all pass'
