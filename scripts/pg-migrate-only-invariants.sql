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

\echo 'PostgreSQL migrate-only invariants: all pass'
