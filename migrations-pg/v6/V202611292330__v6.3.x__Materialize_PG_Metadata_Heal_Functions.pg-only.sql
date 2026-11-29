-- ============================================================================
-- PostgreSQL-only: Ship materialized metadata-heal functions for migrations-only DBs
-- ============================================================================
--
-- WHY THIS MIGRATION EXISTS
-- -------------------------
-- CodeGen's PostgreSQL provider (`packages/CodeGenLib/src/Database/providers/postgresql/
-- metadataSupportObjects.ts`) already emits the materialized, ANALYZE'd, create-once +
-- TRUNCATE versions of the metadata-heal routines (including `spUpdateExistingEntityFieldsFromSchema`,
-- which runs in ~85ms). Previously those routines were only installed when `mj codegen` ran.
--
-- However, Open App install/upgrade (`packages/OpenApp/Engine/src/install/
-- open-app-metadata-refresh.ts`) invokes `spUpdateExistingEntitiesFromSchema`,
-- `spUpdateSchemaInfoFromDatabase`, `spUpdateExistingEntityFieldsFromSchema`, and
-- `spSetDefaultColumnWidthWhereNeeded` directly on migrations-only PostgreSQL databases
-- (both in CI's deterministic PostgreSQL integration lane and for every production user
-- running `mj migrate` + `mj app install` without running `mj codegen`).
--
-- On a migrations-only database, PostgreSQL still held the v5.46 baseline
-- `spUpdateExistingEntityFieldsFromSchema`, which joined four live pg_catalog views
-- directly (`vwSQLColumnsAndEntityFields`, `vwForeignKeys`, `vwTablePrimaryKeys`,
-- `vwTableUniqueKeys`) with no `SET LOCAL enable_nestloop = off` and no temp-table
-- materialization/ANALYZE — causing nested-loop catalog re-scans that took ~2-5+ minutes
-- per call and exhausted the 300s integration budget in `open-app-local-source.OLS1` (IT178).
--
-- This migration brings a migrations-only PostgreSQL database in sync with the emitter's
-- definitions for:
--   0. `vwSQLColumnsAndEntityFields` (dropped before helper recreation, then recreated)
--   1. `fnSafePGGetExpr`, `fnNormalizeDefaultValue`, `fnMapPGDefaultToMJ`
--   2. `vwSQLColumnsAndEntityFields` (with #6511 generated-column guard + `fnSafePGGetExpr`)
--   3. `spUpdateExistingEntityFieldsFromSchema` (materialized catalog temp tables + ANALYZE +
--      `SET LOCAL enable_nestloop = off` + create-once/TRUNCATE + detoast + soft-PK/FK/IS-A
--      /single-column-IsUnique/composite-FK guards + `p_IncludedSchemaNames`)
--   4. `spUpdateExistingEntitiesFromSchema` (materialized `_ues_tables` + ANALYZE +
--      create-once/TRUNCATE + detoast + `p_IncludedSchemaNames`)
--   5. `spSetDefaultColumnWidthWhereNeeded` (`p_IncludedSchemaNames`)
--   6. `spUpdateSchemaInfoFromDatabase` (create-once/TRUNCATE + `p_IncludedSchemaNames`)
--
-- Idempotent: safe to re-apply cleanly on both fresh installs and existing upgraded DBs.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Drop vwSQLColumnsAndEntityFields first — it depends on fnMapPGDefaultToMJ
--    and fnSafePGGetExpr, so helper DROPs below would otherwise fail.
-- ----------------------------------------------------------------------------
DROP VIEW IF EXISTS ${flyway:defaultSchema}."vwSQLColumnsAndEntityFields";

-- ----------------------------------------------------------------------------
-- 1. Default-value helpers
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS ${flyway:defaultSchema}."fnSafePGGetExpr"(pg_node_tree, oid);
CREATE OR REPLACE FUNCTION ${flyway:defaultSchema}."fnSafePGGetExpr"(p_expr pg_node_tree, p_relid oid)
RETURNS TEXT
LANGUAGE plpgsql STABLE STRICT AS $$
BEGIN
  RETURN pg_get_expr(p_expr, p_relid);
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

DROP FUNCTION IF EXISTS ${flyway:defaultSchema}."fnNormalizeDefaultValue"(TEXT);
CREATE OR REPLACE FUNCTION ${flyway:defaultSchema}."fnNormalizeDefaultValue"(v TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $$
SELECT CASE WHEN v IS NULL THEN NULL ELSE
  regexp_replace(
    translate(
      regexp_replace(
        regexp_replace(
          regexp_replace(
            regexp_replace(
              regexp_replace(lower(trim(v)),
                '\s*::[a-z_ ]+(\([0-9, ]*\))?', '', 'g'),
              'n''', '''', 'g'),
            '(gen_random_uuid|uuid_generate_v4|newsequentialid|newid)\(\)', 'newid', 'g'),
          '(now\(\)\s+at\s+time\s+zone\s+''utc''|getutcdate\(\)|getdate\(\)|sysdatetimeoffset\(\)|sysutcdatetime\(\)|current_timestamp|now\(\))', 'now', 'g'),
        '(user_name\(\)|suser_name\(\)|suser_sname\(\)|current_user|session_user)', 'user', 'g'),
      '()''', ''),
    '^\s*(-?[0-9]+)\.0+\s*$', '\1')
END
$$;

DROP FUNCTION IF EXISTS ${flyway:defaultSchema}."fnMapPGDefaultToMJ"(TEXT);
CREATE OR REPLACE FUNCTION ${flyway:defaultSchema}."fnMapPGDefaultToMJ"(v TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $$
SELECT CASE
  WHEN v IS NULL THEN NULL
  WHEN v ~* 'now\(\)\s+at\s+time\s+zone\s+''utc''' THEN '(getutcdate())'
  WHEN lower(trim(v)) IN ('now()', 'current_timestamp', 'transaction_timestamp()', 'statement_timestamp()') THEN '(sysdatetimeoffset())'
  WHEN lower(trim(v)) IN ('gen_random_uuid()', 'uuid_generate_v4()') THEN '(newsequentialid())'
  WHEN lower(trim(v)) = 'true'  THEN '((1))'
  WHEN lower(trim(v)) = 'false' THEN '((0))'
  WHEN trim(v) ~ '^-?[0-9]+(\.[0-9]+)?$' THEN '((' || trim(v) || '))'
  WHEN trim(v) ~* '^''[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}''::uuid$'
    THEN '(''' || upper(substring(trim(v) from '^''(.*)''::')) || ''')'
  WHEN trim(v) ~ '^''.*''::[a-z_ ]+(\([0-9, ]*\))?$'
    THEN '(N''' || substring(trim(v) from '^''(.*)''::') || ''')'
  ELSE v
END
$$;

-- ----------------------------------------------------------------------------
-- 2. Recreate vwSQLColumnsAndEntityFields
-- ----------------------------------------------------------------------------
CREATE VIEW ${flyway:defaultSchema}."vwSQLColumnsAndEntityFields" AS
SELECT
  e."EntityID",
  e."EntityName" AS "Entity",
  e."SchemaName",
  e."TableName",
  ef."ID" AS "EntityFieldID",
  ef."Sequence" AS "EntityFieldSequence",
  ef."Name" AS "EntityFieldName",
  a.attnum AS "Sequence",
  bt_a.attnum AS "BaseTableSequence",
  a.attname AS "FieldName",
  CASE COALESCE(base_t.typname, t.typname)
    WHEN 'varchar'     THEN 'nvarchar'
    WHEN 'text'        THEN 'nvarchar'
    WHEN 'bpchar'      THEN 'nchar'
    WHEN 'char'        THEN 'nchar'
    WHEN 'uuid'        THEN 'uniqueidentifier'
    WHEN 'bool'        THEN 'bit'
    WHEN 'timestamptz' THEN 'datetimeoffset'
    WHEN 'timestamp'   THEN 'datetime'
    WHEN 'int4'        THEN 'int'
    WHEN 'int2'        THEN 'smallint'
    WHEN 'int8'        THEN 'bigint'
    WHEN 'numeric'     THEN 'decimal'
    WHEN 'float8'      THEN 'float'
    WHEN 'float4'      THEN 'real'
    WHEN 'bytea'       THEN 'varbinary'
    WHEN 'jsonb'       THEN 'nvarchar'
    WHEN 'json'        THEN 'nvarchar'
    ELSE COALESCE(base_t.typname, t.typname)::text
  END AS "Type",
  CASE WHEN t.typtype = 'd' THEN t.typname::text ELSE NULL END AS "UserDefinedType",
  CASE
    WHEN COALESCE(base_t.typname, t.typname) IN ('varchar', 'bpchar', 'char') THEN
      CASE WHEN a.atttypmod = -1 THEN -1 ELSE (a.atttypmod - 4) * 2 END
    WHEN COALESCE(base_t.typname, t.typname) IN ('text', 'bytea', 'jsonb', 'json') THEN -1
    WHEN COALESCE(base_t.typname, t.typname) = 'uuid'        THEN 16
    WHEN COALESCE(base_t.typname, t.typname) = 'bool'        THEN 1
    WHEN COALESCE(base_t.typname, t.typname) = 'timestamptz' THEN 10
    WHEN COALESCE(base_t.typname, t.typname) = 'timestamp'   THEN 8
    WHEN COALESCE(base_t.typname, t.typname) = 'numeric' THEN
      CASE
        WHEN a.atttypmod = -1 THEN 17
        WHEN (((a.atttypmod - 4) >> 16) & 65535) <= 9  THEN 5
        WHEN (((a.atttypmod - 4) >> 16) & 65535) <= 19 THEN 9
        WHEN (((a.atttypmod - 4) >> 16) & 65535) <= 28 THEN 13
        ELSE 17
      END
    ELSE a.attlen::integer
  END AS "Length",
  CASE
    WHEN COALESCE(base_t.typname, t.typname) = 'numeric' AND a.atttypmod <> -1 THEN ((a.atttypmod - 4) >> 16) & 65535
    WHEN COALESCE(base_t.typname, t.typname) = 'numeric'     THEN 38
    WHEN COALESCE(base_t.typname, t.typname) = 'int4'        THEN 10
    WHEN COALESCE(base_t.typname, t.typname) = 'int2'        THEN 5
    WHEN COALESCE(base_t.typname, t.typname) = 'int8'        THEN 19
    WHEN COALESCE(base_t.typname, t.typname) = 'timestamptz' THEN 34
    WHEN COALESCE(base_t.typname, t.typname) = 'timestamp'   THEN 23
    WHEN COALESCE(base_t.typname, t.typname) = 'bool'        THEN 1
    WHEN COALESCE(base_t.typname, t.typname) = 'float8'      THEN 53
    WHEN COALESCE(base_t.typname, t.typname) = 'float4'      THEN 24
    ELSE 0
  END AS "Precision",
  CASE
    WHEN COALESCE(base_t.typname, t.typname) = 'numeric' AND a.atttypmod <> -1 THEN (a.atttypmod - 4) & 65535
    WHEN COALESCE(base_t.typname, t.typname) = 'timestamptz' THEN 7
    WHEN COALESCE(base_t.typname, t.typname) = 'timestamp'   THEN 3
    ELSE 0
  END AS "Scale",
  CASE WHEN bt_a.attnum IS NOT NULL THEN NOT bt_a.attnotnull ELSE NOT a.attnotnull END AS "AllowsNull",
  CASE WHEN COALESCE(bt_a.attidentity, '') IN ('a', 'd') THEN 1 ELSE 0 END AS "AutoIncrement",
  a.attnum AS column_id,
  CASE WHEN bt_a.attnum IS NULL THEN 1 ELSE 0 END AS "IsVirtual",
  CASE WHEN COALESCE(bt_a.attgenerated, '') <> '' THEN 1 ELSE 0 END AS "IsComputed",
  src_cls.oid AS object_id,
  NULL::text AS "DefaultConstraintName",
  CASE WHEN COALESCE(bt_a.attgenerated, '') <> '' THEN NULL
       ELSE ${flyway:defaultSchema}."fnMapPGDefaultToMJ"(${flyway:defaultSchema}."fnSafePGGetExpr"(ad.adbin, ad.adrelid)) END AS "DefaultValue",
  CASE WHEN COALESCE(bt_a.attgenerated, '') <> '' THEN ${flyway:defaultSchema}."fnSafePGGetExpr"(ad.adbin, ad.adrelid) ELSE NULL END AS "ComputedColumnDefinition",
  COALESCE(col_description(src_cls.oid, a.attnum::integer), col_description(bt_cls.oid, bt_a.attnum::integer)) AS "Description",
  col_description(src_cls.oid, a.attnum::integer) AS "ViewColumnDescription",
  CASE WHEN bt_a.attnum IS NOT NULL THEN col_description(bt_cls.oid, bt_a.attnum::integer) ELSE NULL END AS "TableColumnDescription"
FROM ${flyway:defaultSchema}."vwSQLTablesAndEntities" e
  JOIN pg_class src_cls ON src_cls.oid = COALESCE(e.view_object_id, e.object_id)
  JOIN pg_attribute a ON a.attrelid = src_cls.oid AND a.attnum > 0 AND NOT a.attisdropped
  JOIN pg_type t ON a.atttypid = t.oid
  LEFT JOIN pg_type base_t ON t.typbasetype = base_t.oid AND t.typtype = 'd'
  JOIN pg_class bt_cls ON bt_cls.oid = e.object_id
  LEFT JOIN pg_attribute bt_a ON bt_a.attrelid = bt_cls.oid AND bt_a.attname = a.attname AND bt_a.attnum > 0 AND NOT bt_a.attisdropped
  LEFT JOIN pg_attrdef ad ON ad.adrelid = bt_cls.oid AND ad.adnum = bt_a.attnum
  LEFT JOIN ${flyway:defaultSchema}."EntityField" ef ON e."EntityID" = ef."EntityID" AND a.attname = ef."Name"::text;

DO $$ BEGIN GRANT SELECT ON ${flyway:defaultSchema}."vwSQLColumnsAndEntityFields" TO "cdp_UI";          EXCEPTION WHEN undefined_object THEN NULL; END $$;
DO $$ BEGIN GRANT SELECT ON ${flyway:defaultSchema}."vwSQLColumnsAndEntityFields" TO "cdp_Developer";   EXCEPTION WHEN undefined_object THEN NULL; END $$;
DO $$ BEGIN GRANT SELECT ON ${flyway:defaultSchema}."vwSQLColumnsAndEntityFields" TO "cdp_Integration"; EXCEPTION WHEN undefined_object THEN NULL; END $$;

-- ----------------------------------------------------------------------------
-- 3. spUpdateExistingEntityFieldsFromSchema (materialized catalog views + ANALYZE)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS ${flyway:defaultSchema}."spUpdateExistingEntityFieldsFromSchema"(TEXT);
DROP FUNCTION IF EXISTS ${flyway:defaultSchema}."spUpdateExistingEntityFieldsFromSchema"(TEXT, TEXT);
DROP FUNCTION IF EXISTS ${flyway:defaultSchema}."spUpdateExistingEntityFieldsFromSchema"(TEXT, TEXT, TEXT);
CREATE OR REPLACE FUNCTION ${flyway:defaultSchema}."spUpdateExistingEntityFieldsFromSchema"(
  p_ExcludedSchemaNames TEXT,
  p_EntityIDs TEXT DEFAULT NULL,
  p_IncludedSchemaNames TEXT DEFAULT NULL
)
RETURNS TABLE(
  "EntityID" UUID,
  "EntityName" TEXT,
  "EntityFieldID" UUID,
  "EntityFieldName" TEXT,
  "AutoUpdateDescription" BOOLEAN,
  "ExistingDescription" TEXT,
  "SQLDescription" TEXT,
  "Type" TEXT,
  "Length" INTEGER,
  "Precision" INTEGER,
  "Scale" INTEGER,
  "AllowsNull" BOOLEAN,
  "DefaultValue" TEXT,
  "AutoIncrement" BOOLEAN,
  "IsVirtual" BOOLEAN,
  "IsComputed" BOOLEAN,
  "Sequence" INTEGER,
  "RelatedEntityID" UUID,
  "RelatedEntityFieldName" TEXT,
  "IsPrimaryKey" BOOLEAN,
  "IsUnique" BOOLEAN,
  "IsMaterialChange" BOOLEAN,
  "ChangeReasons" TEXT
)
LANGUAGE plpgsql AS $func$
DECLARE
  v_is_scoped BOOLEAN := FALSE;
  v_has_include BOOLEAN := FALSE;
BEGIN
  SET LOCAL enable_nestloop = off;

  CREATE TEMP TABLE IF NOT EXISTS _uef_excluded (schema_name TEXT);
  TRUNCATE _uef_excluded;
  INSERT INTO _uef_excluded (schema_name)
    SELECT TRIM(s)
    FROM unnest(string_to_array(COALESCE(p_ExcludedSchemaNames, ''), ',')) AS s
    WHERE TRIM(s) <> '';

  CREATE TEMP TABLE IF NOT EXISTS _uef_included (schema_name TEXT);
  TRUNCATE _uef_included;
  INSERT INTO _uef_included (schema_name)
    SELECT TRIM(s)
    FROM unnest(string_to_array(COALESCE(p_IncludedSchemaNames, ''), ',')) AS s
    WHERE TRIM(s) <> '';
  v_has_include := EXISTS (SELECT 1 FROM _uef_included);

  CREATE TEMP TABLE IF NOT EXISTS _uef_scope (entity_id UUID);
  TRUNCATE _uef_scope;
  INSERT INTO _uef_scope (entity_id)
    SELECT DISTINCT TRIM(v)::uuid
    FROM unnest(string_to_array(COALESCE(p_EntityIDs, ''), ',')) AS v
    WHERE TRIM(v) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_is_scoped := EXISTS (SELECT 1 FROM _uef_scope);

  CREATE TEMP TABLE IF NOT EXISTS _uef_cols AS SELECT * FROM ${flyway:defaultSchema}."vwSQLColumnsAndEntityFields" WITH NO DATA;
  TRUNCATE _uef_cols;
  INSERT INTO _uef_cols SELECT * FROM ${flyway:defaultSchema}."vwSQLColumnsAndEntityFields";
  ANALYZE _uef_cols;

  CREATE TEMP TABLE IF NOT EXISTS _uef_fk AS SELECT * FROM ${flyway:defaultSchema}."vwForeignKeys" WITH NO DATA;
  TRUNCATE _uef_fk;
  INSERT INTO _uef_fk SELECT * FROM ${flyway:defaultSchema}."vwForeignKeys";
  ANALYZE _uef_fk;

  CREATE TEMP TABLE IF NOT EXISTS _uef_pk AS
    SELECT p.*, COUNT(*) OVER (PARTITION BY p."SchemaName", p."TableName") AS "KeyColumnCount"
    FROM ${flyway:defaultSchema}."vwTablePrimaryKeys" p
    WITH NO DATA;
  TRUNCATE _uef_pk;
  INSERT INTO _uef_pk SELECT p.*, COUNT(*) OVER (PARTITION BY p."SchemaName", p."TableName") AS "KeyColumnCount"
    FROM ${flyway:defaultSchema}."vwTablePrimaryKeys" p;
  ANALYZE _uef_pk;

  CREATE TEMP TABLE IF NOT EXISTS _uef_uk AS
    SELECT DISTINCT u."SchemaName", u."TableName", u."ColumnName"
    FROM ${flyway:defaultSchema}."vwTableUniqueKeys" u
    WITH NO DATA;
  TRUNCATE _uef_uk;
  INSERT INTO _uef_uk SELECT DISTINCT u."SchemaName", u."TableName", u."ColumnName"
    FROM ${flyway:defaultSchema}."vwTableUniqueKeys" u
    WHERE u."KeyColumnCount" = 1
      AND NOT u."IsFiltered";
  ANALYZE _uef_uk;

  DELETE FROM _uef_fk fk
  WHERE EXISTS (
          SELECT 1 FROM _uef_fk sibling
          WHERE sibling."FK_NAME" = fk."FK_NAME" AND sibling.schema_name = fk.schema_name
            AND sibling."table" = fk."table" AND sibling."column" <> fk."column"
        )
    AND NOT EXISTS (
          SELECT 1 FROM _uef_pk pk
          WHERE pk."SchemaName"::text = fk.referenced_schema::text AND pk."TableName"::text = fk.referenced_table::text
            AND pk."ColumnName"::text = fk.referenced_column::text AND pk."KeyColumnCount" = 1
        )
    AND NOT EXISTS (
          SELECT 1 FROM _uef_uk uk
          WHERE uk."SchemaName"::text = fk.referenced_schema::text AND uk."TableName"::text = fk.referenced_table::text
            AND uk."ColumnName"::text = fk.referenced_column::text
        );

  UPDATE ${flyway:defaultSchema}."EntityField" tgt SET
    "Sequence" = mx.max_sequence + o.rn
  FROM (
    SELECT ef."ID" AS field_id, ef."EntityID" AS entity_id,
           ROW_NUMBER() OVER (PARTITION BY ef."EntityID" ORDER BY ef."Sequence", ef."Name") AS rn
    FROM ${flyway:defaultSchema}."EntityField" ef
    INNER JOIN ${flyway:defaultSchema}."Entity" e ON e."ID" = ef."EntityID"
    INNER JOIN (SELECT c."EntityID", MAX(c."Sequence") AS live_max FROM _uef_cols c GROUP BY c."EntityID") lm
      ON lm."EntityID" = ef."EntityID"
    LEFT JOIN _uef_excluded ex ON e."SchemaName"::text = ex.schema_name
    WHERE e."VirtualEntity" = FALSE
      AND ex.schema_name IS NULL
      AND (NOT v_has_include OR e."SchemaName"::text IN (SELECT i.schema_name FROM _uef_included i))
      AND (NOT v_is_scoped OR e."ID" IN (SELECT s.entity_id FROM _uef_scope s))
      AND ef."Sequence" <= lm.live_max
      AND NOT EXISTS (
        SELECT 1 FROM _uef_cols c
        WHERE c."EntityID" = ef."EntityID" AND c."FieldName"::text = ef."Name"::text
      )
  ) o
  INNER JOIN (SELECT f."EntityID", MAX(f."Sequence") AS max_sequence FROM ${flyway:defaultSchema}."EntityField" f GROUP BY f."EntityID") mx
    ON mx."EntityID" = o.entity_id
  WHERE tgt."ID" = o.field_id;

  CREATE TEMP TABLE IF NOT EXISTS _uef_filtered (
    entity_id                 UUID,
    entity_name               TEXT,
    entity_field_id           UUID,
    entity_field_name         TEXT,
    auto_update_description   BOOLEAN,
    existing_description      TEXT,
    sql_description           TEXT,
    new_type                  TEXT,
    new_length                INTEGER,
    new_precision             INTEGER,
    new_scale                 INTEGER,
    new_allows_null           BOOLEAN,
    new_default_value         TEXT,
    new_auto_increment        BOOLEAN,
    new_is_virtual            BOOLEAN,
    new_is_computed           BOOLEAN,
    new_sequence              INTEGER,
    related_entity_id         UUID,
    related_entity_field_name TEXT,
    new_is_primary_key        BOOLEAN,
    new_is_unique             BOOLEAN,
    is_isa_inherited          BOOLEAN,
    is_material_change        BOOLEAN,
    change_reasons            TEXT,
    is_sequence_change        BOOLEAN
  );
  TRUNCATE _uef_filtered;
  INSERT INTO _uef_filtered
  SELECT * FROM (
  SELECT
    e."ID"   AS entity_id,
    e."Name" AS entity_name,
    ef."ID"  AS entity_field_id,
    ef."Name" AS entity_field_name,
    ef."AutoUpdateDescription" AS auto_update_description,
    ef."Description" AS existing_description,
    sq."Description" AS sql_description,
    CASE WHEN ef."Type" = 'numeric' AND sq."Type" = 'decimal' THEN ef."Type" ELSE sq."Type" END AS new_type,
    sq."Length"    AS new_length,
    sq."Precision" AS new_precision,
    sq."Scale"     AS new_scale,
    sq."AllowsNull" AS new_allows_null,
    CASE WHEN ${flyway:defaultSchema}."fnNormalizeDefaultValue"(ef."DefaultValue") IS NOT DISTINCT FROM ${flyway:defaultSchema}."fnNormalizeDefaultValue"(sq."DefaultValue")
         THEN ef."DefaultValue" ELSE sq."DefaultValue" END AS new_default_value,
    (sq."AutoIncrement" <> 0) AS new_auto_increment,
    (sq."IsVirtual" <> 0)     AS new_is_virtual,
    (sq."IsComputed" <> 0)    AS new_is_computed,
    sq."Sequence" AS new_sequence,
    re."ID" AS related_entity_id,
    fk."referenced_column"::text AS related_entity_field_name,
    (pk."ColumnName" IS NOT NULL) AS new_is_primary_key,
    ((pk."ColumnName" IS NOT NULL AND pk."KeyColumnCount" = 1) OR uk."ColumnName" IS NOT NULL) AS new_is_unique,
    (e."ParentID" IS NOT NULL AND ef."IsVirtual" AND ef."AllowUpdateAPI") AS is_isa_inherited,
    (
         COALESCE(TRIM(ef."Description"), '') <>
           COALESCE(TRIM(CASE WHEN ef."AutoUpdateDescription" THEN sq."Description" ELSE ef."Description" END), '')
      OR (sq."IsVirtual" = 0 AND (
              (ef."Type" <> sq."Type" AND NOT (ef."Type" = 'numeric' AND sq."Type" = 'decimal'))
           OR ef."Length" <> sq."Length"
           OR ef."Precision" <> sq."Precision"
           OR ef."Scale" <> sq."Scale"
           OR ef."AllowsNull" <> sq."AllowsNull"
         ))
      OR ${flyway:defaultSchema}."fnNormalizeDefaultValue"(ef."DefaultValue") IS DISTINCT FROM ${flyway:defaultSchema}."fnNormalizeDefaultValue"(sq."DefaultValue")
      OR ef."AutoIncrement" <> (sq."AutoIncrement" <> 0)
      OR ef."IsVirtual" <> (sq."IsVirtual" <> 0)
      OR (ef."AutoUpdateRelatedEntityInfo" AND NOT ef."IsSoftForeignKey"
          AND NOT (e."ParentID" IS NOT NULL AND ef."IsVirtual" AND ef."AllowUpdateAPI") AND (
            COALESCE(ef."RelatedEntityID", '00000000-0000-0000-0000-000000000000'::uuid) <>
            COALESCE(re."ID", '00000000-0000-0000-0000-000000000000'::uuid)
         OR COALESCE(TRIM(ef."RelatedEntityFieldName"), '') <> COALESCE(TRIM(fk."referenced_column"::text), '')
      ))
      OR (NOT ef."IsSoftPrimaryKey" AND ef."IsPrimaryKey" <> (pk."ColumnName" IS NOT NULL))
      OR (NOT ef."IsSoftPrimaryKey" AND ef."IsUnique" <> ((pk."ColumnName" IS NOT NULL AND pk."KeyColumnCount" = 1) OR uk."ColumnName" IS NOT NULL))
      OR (ef."AllowUpdateAPI" = TRUE AND sq."IsVirtual" <> 0 AND ef."IsVirtual" = FALSE)
    ) AS is_material_change,
    concat_ws(',',
      CASE WHEN COALESCE(TRIM(ef."Description"), '') <> COALESCE(TRIM(CASE WHEN ef."AutoUpdateDescription" THEN sq."Description" ELSE ef."Description" END), '') THEN 'Description' END,
      CASE WHEN (sq."IsVirtual" = 0 AND (ef."Type" <> sq."Type" AND NOT (ef."Type" = 'numeric' AND sq."Type" = 'decimal'))) THEN 'Type' END,
      CASE WHEN (sq."IsVirtual" = 0 AND ef."Length" <> sq."Length") THEN 'Length' END,
      CASE WHEN (sq."IsVirtual" = 0 AND ef."Precision" <> sq."Precision") THEN 'Precision' END,
      CASE WHEN (sq."IsVirtual" = 0 AND ef."Scale" <> sq."Scale") THEN 'Scale' END,
      CASE WHEN (sq."IsVirtual" = 0 AND ef."AllowsNull" <> sq."AllowsNull") THEN 'AllowsNull' END,
      CASE WHEN ${flyway:defaultSchema}."fnNormalizeDefaultValue"(ef."DefaultValue") IS DISTINCT FROM ${flyway:defaultSchema}."fnNormalizeDefaultValue"(sq."DefaultValue") THEN 'DefaultValue' END,
      CASE WHEN ef."AutoIncrement" <> (sq."AutoIncrement" <> 0) THEN 'AutoIncrement' END,
      CASE WHEN ef."IsVirtual" <> (sq."IsVirtual" <> 0) THEN 'IsVirtual' END,
      CASE WHEN ef."IsComputed" <> (sq."IsComputed" <> 0) THEN 'IsComputed' END,
      CASE WHEN NOT (e."ParentID" IS NOT NULL AND ef."IsVirtual" AND ef."AllowUpdateAPI")
                AND COALESCE(ef."RelatedEntityID", '00000000-0000-0000-0000-000000000000'::uuid) <> COALESCE(re."ID", '00000000-0000-0000-0000-000000000000'::uuid) THEN 'RelatedEntityID' END,
      CASE WHEN NOT (e."ParentID" IS NOT NULL AND ef."IsVirtual" AND ef."AllowUpdateAPI")
                AND COALESCE(TRIM(ef."RelatedEntityFieldName"), '') <> COALESCE(TRIM(fk."referenced_column"::text), '') THEN 'RelatedEntityFieldName' END,
      CASE WHEN (NOT ef."IsSoftPrimaryKey" AND ef."IsPrimaryKey" <> (pk."ColumnName" IS NOT NULL)) THEN 'IsPrimaryKey' END,
      CASE WHEN (NOT ef."IsSoftPrimaryKey" AND ef."IsUnique" <> ((pk."ColumnName" IS NOT NULL AND pk."KeyColumnCount" = 1) OR uk."ColumnName" IS NOT NULL)) THEN 'IsUnique' END,
      CASE WHEN (ef."AllowUpdateAPI" = TRUE AND sq."IsVirtual" <> 0 AND ef."IsVirtual" = FALSE) THEN 'AllowUpdateAPI' END,
      CASE WHEN (ef."Sequence" <> sq."Sequence") THEN 'Sequence' END
    ) AS change_reasons,
    (ef."Sequence" <> sq."Sequence") AS is_sequence_change
  FROM ${flyway:defaultSchema}."EntityField" ef
  INNER JOIN _uef_cols sq
    ON ef."EntityID" = sq."EntityID" AND ef."Name"::text = sq."FieldName"::text
  INNER JOIN ${flyway:defaultSchema}."Entity" e ON ef."EntityID" = e."ID"
  LEFT JOIN _uef_fk fk
    ON ef."Name"::text = fk."column"::text AND e."BaseTable"::text = fk."table"::text AND e."SchemaName"::text = fk."schema_name"::text
  LEFT JOIN ${flyway:defaultSchema}."Entity" re
    ON re."BaseTable"::text = fk."referenced_table"::text AND re."SchemaName"::text = fk."referenced_schema"::text
  LEFT JOIN _uef_pk pk
    ON e."BaseTable"::text = pk."TableName"::text AND ef."Name"::text = pk."ColumnName"::text AND e."SchemaName"::text = pk."SchemaName"::text
  LEFT JOIN _uef_uk uk
    ON e."BaseTable"::text = uk."TableName"::text AND ef."Name"::text = uk."ColumnName"::text AND e."SchemaName"::text = uk."SchemaName"::text
  LEFT JOIN _uef_excluded ex ON e."SchemaName"::text = ex.schema_name
  WHERE e."VirtualEntity" = FALSE
    AND ex.schema_name IS NULL
    AND (NOT v_has_include OR e."SchemaName"::text IN (SELECT i.schema_name FROM _uef_included i))
    AND (NOT v_is_scoped OR e."ID" IN (SELECT s.entity_id FROM _uef_scope s))
  ) chg
  WHERE chg.is_material_change OR chg.is_sequence_change;

  UPDATE ${flyway:defaultSchema}."EntityField" tgt SET
    "Sequence" = tgt."Sequence" + 1000000
  FROM _uef_filtered fr
  WHERE tgt."ID" = fr.entity_field_id
    AND tgt."Sequence" IS DISTINCT FROM fr.new_sequence;

  UPDATE ${flyway:defaultSchema}."EntityField" tgt SET
    "Description"   = CASE WHEN fr.auto_update_description THEN fr.sql_description ELSE tgt."Description" END,
    "Type"          = CASE WHEN fr.new_is_virtual THEN tgt."Type"       ELSE fr.new_type       END,
    "Length"        = CASE WHEN fr.new_is_virtual THEN tgt."Length"     ELSE fr.new_length     END,
    "Precision"     = CASE WHEN fr.new_is_virtual THEN tgt."Precision"  ELSE fr.new_precision  END,
    "Scale"         = CASE WHEN fr.new_is_virtual THEN tgt."Scale"      ELSE fr.new_scale      END,
    "AllowsNull"    = CASE WHEN fr.new_is_virtual THEN tgt."AllowsNull" ELSE fr.new_allows_null END,
    "DefaultValue"  = fr.new_default_value,
    "AutoIncrement" = fr.new_auto_increment,
    "IsVirtual"     = fr.new_is_virtual,
    "IsComputed"    = fr.new_is_computed,
    "Sequence"      = fr.new_sequence,
    "RelatedEntityID"        = CASE WHEN tgt."AutoUpdateRelatedEntityInfo" AND NOT tgt."IsSoftForeignKey" AND NOT fr.is_isa_inherited THEN fr.related_entity_id ELSE tgt."RelatedEntityID" END,
    "RelatedEntityFieldName" = CASE WHEN tgt."AutoUpdateRelatedEntityInfo" AND NOT tgt."IsSoftForeignKey" AND NOT fr.is_isa_inherited THEN fr.related_entity_field_name ELSE tgt."RelatedEntityFieldName" END,
    "IsPrimaryKey"  = CASE WHEN tgt."IsSoftPrimaryKey" THEN tgt."IsPrimaryKey" ELSE fr.new_is_primary_key END,
    "IsUnique"      = CASE WHEN tgt."IsSoftPrimaryKey" THEN tgt."IsUnique"     ELSE fr.new_is_unique     END,
    "AllowUpdateAPI" = CASE WHEN fr.new_is_virtual AND NOT tgt."IsVirtual" THEN FALSE ELSE tgt."AllowUpdateAPI" END,
    "__mj_UpdatedAt" = now()
  FROM _uef_filtered fr
  WHERE tgt."ID" = fr.entity_field_id;

  RETURN QUERY
  SELECT
    fr.entity_id, (fr.entity_name || '')::text, fr.entity_field_id, (fr.entity_field_name || '')::text,
    fr.auto_update_description, (fr.existing_description || '')::text, (fr.sql_description || '')::text,
    (fr.new_type || '')::text, fr.new_length::integer, fr.new_precision::integer, fr.new_scale::integer,
    fr.new_allows_null, (fr.new_default_value || '')::text, fr.new_auto_increment,
    fr.new_is_virtual, fr.new_is_computed, fr.new_sequence::integer,
    fr.related_entity_id, (fr.related_entity_field_name || '')::text,
    fr.new_is_primary_key, fr.new_is_unique,
    fr.is_material_change, (fr.change_reasons || '')::text
  FROM _uef_filtered fr
  WHERE fr.is_material_change;

  TRUNCATE _uef_filtered;
  TRUNCATE _uef_cols;
  TRUNCATE _uef_fk;
  TRUNCATE _uef_pk;
  TRUNCATE _uef_uk;
  TRUNCATE _uef_scope;
  TRUNCATE _uef_excluded;
  TRUNCATE _uef_included;
END;
$func$;

DO $$ BEGIN GRANT EXECUTE ON FUNCTION ${flyway:defaultSchema}."spUpdateExistingEntityFieldsFromSchema"(TEXT, TEXT, TEXT) TO "cdp_Developer";   EXCEPTION WHEN undefined_object THEN NULL; END $$;
DO $$ BEGIN GRANT EXECUTE ON FUNCTION ${flyway:defaultSchema}."spUpdateExistingEntityFieldsFromSchema"(TEXT, TEXT, TEXT) TO "cdp_Integration"; EXCEPTION WHEN undefined_object THEN NULL; END $$;

-- ----------------------------------------------------------------------------
-- 4. spUpdateExistingEntitiesFromSchema (materialized _ues_tables + ANALYZE)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS ${flyway:defaultSchema}."spUpdateExistingEntitiesFromSchema"(TEXT);
DROP FUNCTION IF EXISTS ${flyway:defaultSchema}."spUpdateExistingEntitiesFromSchema"(TEXT, TEXT);
CREATE OR REPLACE FUNCTION ${flyway:defaultSchema}."spUpdateExistingEntitiesFromSchema"(
  p_ExcludedSchemaNames TEXT,
  p_IncludedSchemaNames TEXT DEFAULT NULL
)
RETURNS TABLE(
  "ID" UUID,
  "Name" TEXT,
  "CurrentDescription" TEXT,
  "NewDescription" TEXT,
  "EntityDescription" TEXT,
  "SchemaName" TEXT
)
LANGUAGE plpgsql AS $func$
DECLARE
  v_has_include BOOLEAN := FALSE;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS _ues_included (schema_name TEXT);
  TRUNCATE _ues_included;
  INSERT INTO _ues_included (schema_name)
    SELECT TRIM(s)
    FROM unnest(string_to_array(COALESCE(p_IncludedSchemaNames, ''), ',')) AS s
    WHERE TRIM(s) <> '';
  v_has_include := EXISTS (SELECT 1 FROM _ues_included);

  CREATE TEMP TABLE IF NOT EXISTS _ues_tables AS SELECT * FROM ${flyway:defaultSchema}."vwSQLTablesAndEntities" WITH NO DATA;
  TRUNCATE _ues_tables;
  INSERT INTO _ues_tables SELECT * FROM ${flyway:defaultSchema}."vwSQLTablesAndEntities";
  ANALYZE _ues_tables;

  CREATE TEMP TABLE IF NOT EXISTS _ues_filtered (
    entity_id UUID,
    entity_name TEXT,
    current_description TEXT,
    new_description TEXT,
    entity_description TEXT,
    schema_name TEXT
  );
  TRUNCATE _ues_filtered;
  INSERT INTO _ues_filtered (entity_id, entity_name, current_description, new_description, entity_description, schema_name)
  SELECT
    e."ID",
    e."Name",
    e."Description",
    CASE WHEN e."AutoUpdateDescription" THEN sq."EntityDescription" ELSE e."Description" END,
    sq."EntityDescription",
    sq."SchemaName"::text
  FROM ${flyway:defaultSchema}."Entity" e
  INNER JOIN _ues_tables sq ON e."ID" = sq."EntityID"
  LEFT JOIN unnest(string_to_array(COALESCE(p_ExcludedSchemaNames, ''), ',')) AS ex(v)
    ON sq."SchemaName"::text = TRIM(ex.v)
  WHERE e."VirtualEntity" = FALSE
    AND ex.v IS NULL
    AND (NOT v_has_include OR sq."SchemaName"::text IN (SELECT i.schema_name FROM _ues_included i))
    AND COALESCE(CASE WHEN e."AutoUpdateDescription" THEN sq."EntityDescription" ELSE e."Description" END, '')
        <> COALESCE(e."Description", '');
  ANALYZE _ues_filtered;

  UPDATE ${flyway:defaultSchema}."Entity" tgt SET
    "Description" = fr.new_description,
    "__mj_UpdatedAt" = now()
  FROM _ues_filtered fr
  WHERE tgt."ID" = fr.entity_id;

  RETURN QUERY
  SELECT fr.entity_id, (fr.entity_name || '')::text, (fr.current_description || '')::text,
         (fr.new_description || '')::text, (fr.entity_description || '')::text, (fr.schema_name || '')::text
  FROM _ues_filtered fr;

  TRUNCATE _ues_filtered;
  TRUNCATE _ues_tables;
  TRUNCATE _ues_included;
END;
$func$;

DO $$ BEGIN GRANT EXECUTE ON FUNCTION ${flyway:defaultSchema}."spUpdateExistingEntitiesFromSchema"(TEXT, TEXT) TO "cdp_Developer";   EXCEPTION WHEN undefined_object THEN NULL; END $$;
DO $$ BEGIN GRANT EXECUTE ON FUNCTION ${flyway:defaultSchema}."spUpdateExistingEntitiesFromSchema"(TEXT, TEXT) TO "cdp_Integration"; EXCEPTION WHEN undefined_object THEN NULL; END $$;

-- ----------------------------------------------------------------------------
-- 5. spSetDefaultColumnWidthWhereNeeded
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS ${flyway:defaultSchema}."spSetDefaultColumnWidthWhereNeeded"(TEXT);
DROP FUNCTION IF EXISTS ${flyway:defaultSchema}."spSetDefaultColumnWidthWhereNeeded"(TEXT, TEXT);
CREATE OR REPLACE FUNCTION ${flyway:defaultSchema}."spSetDefaultColumnWidthWhereNeeded"(
  p_ExcludedSchemaNames TEXT,
  p_IncludedSchemaNames TEXT DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql AS $func$
BEGIN
  UPDATE ${flyway:defaultSchema}."EntityField" ef SET
    "DefaultColumnWidth" =
      CASE ef."Type"
        WHEN 'int'            THEN 50
        WHEN 'datetimeoffset' THEN 100
        WHEN 'money'          THEN 100
        WHEN 'nchar'          THEN 75
        ELSE 150
      END,
    "__mj_UpdatedAt" = now()
  FROM ${flyway:defaultSchema}."Entity" e
  LEFT JOIN unnest(string_to_array(COALESCE(p_ExcludedSchemaNames, ''), ',')) AS ex(v)
    ON e."SchemaName"::text = TRIM(ex.v)
  WHERE ef."EntityID" = e."ID"
    AND ef."DefaultColumnWidth" IS NULL
    AND ex.v IS NULL
    AND (
      COALESCE(p_IncludedSchemaNames, '') = ''
      OR e."SchemaName"::text IN (
        SELECT TRIM(s) FROM unnest(string_to_array(p_IncludedSchemaNames, ',')) AS s WHERE TRIM(s) <> ''
      )
    );
END;
$func$;

DO $$ BEGIN GRANT EXECUTE ON FUNCTION ${flyway:defaultSchema}."spSetDefaultColumnWidthWhereNeeded"(TEXT, TEXT) TO "cdp_Developer";   EXCEPTION WHEN undefined_object THEN NULL; END $$;
DO $$ BEGIN GRANT EXECUTE ON FUNCTION ${flyway:defaultSchema}."spSetDefaultColumnWidthWhereNeeded"(TEXT, TEXT) TO "cdp_Integration"; EXCEPTION WHEN undefined_object THEN NULL; END $$;

-- ----------------------------------------------------------------------------
-- 6. spUpdateSchemaInfoFromDatabase (create-once + TRUNCATE)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS ${flyway:defaultSchema}."spUpdateSchemaInfoFromDatabase"(TEXT);
DROP FUNCTION IF EXISTS ${flyway:defaultSchema}."spUpdateSchemaInfoFromDatabase"(TEXT, TEXT);
CREATE OR REPLACE FUNCTION ${flyway:defaultSchema}."spUpdateSchemaInfoFromDatabase"(
  p_ExcludedSchemaNames TEXT DEFAULT NULL,
  p_IncludedSchemaNames TEXT DEFAULT NULL
)
RETURNS SETOF ${flyway:defaultSchema}."SchemaInfo"
LANGUAGE plpgsql AS $func$
DECLARE
  v_has_include BOOLEAN := FALSE;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS _usi_excluded (schema_name TEXT);
  TRUNCATE _usi_excluded;
  INSERT INTO _usi_excluded (schema_name)
    SELECT TRIM(s)
    FROM unnest(string_to_array(COALESCE(p_ExcludedSchemaNames, ''), ',')) AS s
    WHERE TRIM(s) <> '';

  CREATE TEMP TABLE IF NOT EXISTS _usi_included (schema_name TEXT);
  TRUNCATE _usi_included;
  INSERT INTO _usi_included (schema_name)
    SELECT TRIM(s)
    FROM unnest(string_to_array(COALESCE(p_IncludedSchemaNames, ''), ',')) AS s
    WHERE TRIM(s) <> '';
  v_has_include := EXISTS (SELECT 1 FROM _usi_included);

  UPDATE ${flyway:defaultSchema}."SchemaInfo" si SET
    "Description" = ss."SchemaDescription",
    "__mj_UpdatedAt" = now()
  FROM ${flyway:defaultSchema}."vwSQLSchemas" ss
  WHERE si."SchemaName" = ss."SchemaName"
    AND (si."Description" IS NULL OR si."Description" <> COALESCE(ss."SchemaDescription", ''))
    AND ss."SchemaName" NOT IN (SELECT x.schema_name FROM _usi_excluded x)
    AND (NOT v_has_include OR ss."SchemaName" IN (SELECT i.schema_name FROM _usi_included i));

  INSERT INTO ${flyway:defaultSchema}."SchemaInfo" ("SchemaName", "EntityIDMin", "EntityIDMax", "Comments", "Description")
  SELECT
    ss."SchemaName",
    1,
    999999999,
    'Auto-created by CodeGen. Please update EntityIDMin and EntityIDMax to appropriate values for this schema.',
    ss."SchemaDescription"
  FROM ${flyway:defaultSchema}."vwSQLSchemas" ss
  LEFT JOIN ${flyway:defaultSchema}."SchemaInfo" si ON ss."SchemaName" = si."SchemaName"
  WHERE si."ID" IS NULL
    AND ss."SchemaName" NOT IN (SELECT x.schema_name FROM _usi_excluded x)
    AND (NOT v_has_include OR ss."SchemaName" IN (SELECT i.schema_name FROM _usi_included i));

  UPDATE ${flyway:defaultSchema}."SchemaInfo" si SET
    "CanonicalSchemaName" = app."SchemaName",
    "__mj_UpdatedAt" = now()
  FROM ${flyway:defaultSchema}."OpenApp" app
  WHERE LOWER(si."SchemaName") = LOWER(app."SchemaName")
    AND si."CanonicalSchemaName" IS NULL
    AND app."SchemaName" IS NOT NULL
    AND si."SchemaName" NOT IN (SELECT x.schema_name FROM _usi_excluded x)
    AND (NOT v_has_include OR si."SchemaName" IN (SELECT i.schema_name FROM _usi_included i));

  RETURN QUERY
  SELECT si.*
  FROM ${flyway:defaultSchema}."SchemaInfo" si
  INNER JOIN ${flyway:defaultSchema}."vwSQLSchemas" ss ON si."SchemaName" = ss."SchemaName"
  WHERE ss."SchemaName" NOT IN (SELECT x.schema_name FROM _usi_excluded x)
    AND (NOT v_has_include OR ss."SchemaName" IN (SELECT i.schema_name FROM _usi_included i));

  TRUNCATE _usi_excluded;
  TRUNCATE _usi_included;
END;
$func$;

DO $$ BEGIN GRANT EXECUTE ON FUNCTION ${flyway:defaultSchema}."spUpdateSchemaInfoFromDatabase"(TEXT, TEXT) TO "cdp_Developer";   EXCEPTION WHEN undefined_object THEN NULL; END $$;
DO $$ BEGIN GRANT EXECUTE ON FUNCTION ${flyway:defaultSchema}."spUpdateSchemaInfoFromDatabase"(TEXT, TEXT) TO "cdp_Integration"; EXCEPTION WHEN undefined_object THEN NULL; END $$;
