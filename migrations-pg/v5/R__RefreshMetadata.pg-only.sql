-- ============================================================================
-- R__RefreshMetadata (PostgreSQL) — repeatable EntityField metadata self-heal
--
-- The PostgreSQL analog of migrations/R__RefreshMetadata.sql. Repeatable migrations
-- run on EVERY `mj migrate` and are always included regardless of baseline; the
-- ${flyway:timestamp} below changes the checksum each run so Flyway always re-applies
-- it (matching the SQL Server file's mechanism). It runs AFTER all versioned/baseline
-- migrations, so it heals the final state of the whole migration set.
--
-- Why PostgreSQL needs this: Path C deploys via `mj migrate` ALONE (no `mj codegen`),
-- so the deploy-time schema-to-metadata sync that CodeGen performs is otherwise lost.
-- CodeGen's own migration SQL depends on it: a baked EntityField INSERT parks the
-- entity's existing fields at Sequence + 100000 and trusts "R__RefreshMetadata
-- renumber[s] every field" (CodeGenLib manage-metadata.ts). Before #6570 this file ran
-- only an AllowsNull update and the orphan prune, so 37 entities kept fields parked at
-- 100000+ and showed them in the wrong order, and column defaults, flags and foreign keys
-- added after the PG metadata was seeded never reached the metadata (#5650).
--
-- This file now does what SQL Server's does, in the same order:
--   1. installs CodeGen's metadata support objects (generated section below), keeping the
--      grants on them (sections 0 and 1b),
--   2. warns about stale base views (SQL Server recompiles them; PostgreSQL cannot),
--   3. syncs Entity descriptions, SchemaInfo, deletes orphaned EntityField rows, syncs
--      every existing EntityField from the schema (Sequence included), and sets default
--      column widths,
--   4. makes 25 unique indexes treat NULLs as equal, as SQL Server does (#5194).
--
-- Why the full refresh, on every migrate, and not only the Sequence renumber. Before #6570 this
-- file left the entity, field, schema-info and column-width syncs out, on the grounds that the
-- only thing they would change is Sequence, and that was cosmetic. Neither holds. CodeGen's own
-- migration SQL parks existing fields at Sequence + 100000 and relies on this file to renumber
-- them. And measured on a fresh migrate-only install of next at 6.3.0-edge.4 (in a transaction
-- that was rolled back), the field sync changes far more than Sequence: IsUnique on 329 columns,
-- each a correction (318 are only in composite unique keys, 5 only in filtered unique indexes and
-- 2 in no unique index, yet were marked unique; 4 have a plain unique index and were not), Type
-- on 76 (mostly PostgreSQL names such as UUID and TEXT where MJ stores uniqueidentifier and
-- nvarchar; 14 are lossy mappings CodeGen also writes, such as char to nchar), DefaultValue 11,
-- Length 17, Precision 8, Scale 3, IsVirtual 8, and RelatedEntityID on 4 MJ: Identity Claims
-- foreign keys that the metadata did not have. The other routines change 7 entity descriptions
-- and 1 SchemaInfo row, and fill 3,488 empty default column widths. All of that is what `mj codegen` writes, because CodeGen runs the same
-- routines; without them a migrate-only install has different metadata from a CodeGen'd one.
-- The scope is the one CodeGen and SQL Server's file use: every schema except sys and staging.
-- A schema with no MJ entity has no rows to change, and an Open App schema already gets these
-- routines from the Open App refresh.
--
-- The Open App refresh (packages/OpenApp/Engine/src/install/open-app-metadata-refresh.ts)
-- runs the same routines for an app schema. The two lists are kept in step by hand on
-- purpose: that package does not depend on CodeGenLib, and this file must stay plain SQL.
--
-- ${flyway:timestamp}
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Keep the grants on the objects section 1 recreates
--
-- Section 1 drops and recreates the view and functions, and a recreated object loses the grants
-- made on it. Without this, every migrate would take them away: V202612031300 gives
-- mj_rls_bypass SELECT on every __mj table and view, and v5.30-v5.33 installs granted the cdp_*
-- roles SELECT on the view and EXECUTE on the sync routines. So every __mj view and function is
-- recorded here with its OID and ACL, and section 1b copies the saved grants onto each object
-- section 1 created (an OID that was not here before).
--
-- A new object is not required to have the default ACL: where the migrating role has ALTER
-- DEFAULT PRIVILEGES in __mj (V202605040300 sets them), a new object comes back with those
-- grants, and the saved ones are added on top (GRANT is additive). A function takes the grants
-- of the saved function with the same name and arguments; if its arguments changed, of every
-- saved function with that name.
-- ----------------------------------------------------------------------------
DROP TABLE IF EXISTS pg_temp."_mj_saved_acl";
CREATE TEMP TABLE "_mj_saved_acl" AS
SELECT 'view'::text AS kind, c.oid AS obj_oid, c.relname::text AS name, ''::text AS args, c.relacl AS acl
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = '__mj' AND c.relkind = 'v'
UNION ALL
SELECT 'function', p.oid, p.proname::text, pg_get_function_identity_arguments(p.oid), p.proacl
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = '__mj';

-- ----------------------------------------------------------------------------
-- 1. CodeGen's metadata support objects
--
-- The vwSQLColumnsAndEntityFields introspection view and the field-sync routines were
-- refreshed only when `mj codegen` ran, so a migrate-only install kept the v5.46
-- baseline copies: a generated column's expression was reported as its default (#6511),
-- spRecompileAllViews did not exist, and the field sync lacked every later fix. Installing
-- them here, on every migrate, keeps a migrate-only database on the same routines as a
-- CodeGen'd one. The section is generated from CodeGenLib's BuildMetadataSupportObjectsSQL
-- by scripts/sync-pg-metadata-support-objects.mjs; the PostgreSQL migrations workflow runs
-- it with --check, so it cannot drift from CodeGen. Every statement is DROP IF EXISTS +
-- CREATE (OR REPLACE), as CodeGen runs it at the start of each run.
-- ----------------------------------------------------------------------------
-- >>> BEGIN GENERATED: CodeGen metadata support objects (scripts/sync-pg-metadata-support-objects.mjs) — do not edit by hand
-- ----------------------------------------------------------------------------
-- 0. Drop the view first — it depends on fnMapPGDefaultToMJ and fnSafePGGetExpr,
--    so on re-apply the helper DROPs below would otherwise fail with a
--    dependency error.
-- ----------------------------------------------------------------------------
DROP VIEW IF EXISTS __mj."vwSQLColumnsAndEntityFields";

-- ----------------------------------------------------------------------------
-- 1. Default-value helpers
-- ----------------------------------------------------------------------------

-- Crash-safe wrapper around pg_get_expr(). pg_get_expr() does not just read a
-- catalog row: it OPENS the relation named by adrelid so it can resolve column
-- references while rendering the expression. CodeGen races its OWN object
-- regeneration — a relation can be dropped between the catalog scan that
-- produced the row and the moment the expression is rendered — and the open
-- then fails with "could not open relation with OID <n>", which aborts the
-- whole statement and kills the entire CodeGen run. Of the four catalog views
-- this file's routines consume, only vwSQLColumnsAndEntityFields calls
-- pg_get_expr (the FK/PK/unique-key views do not), and col_description() cannot
-- raise this error because it only reads pg_description — so these two call
-- sites are the only place a mid-run DROP can abort the introspection.
--
-- STRICT IS LOAD-BEARING, DO NOT REMOVE IT. A STRICT function returns NULL for
-- a NULL argument WITHOUT ENTERING THE BODY. ad.adbin is NULL for every column
-- that has no default — the overwhelming majority — so those rows never reach
-- the EXCEPTION block and therefore never open a subtransaction. A non-STRICT
-- wrapper would open one subtransaction PER COLUMN (PL/pgSQL enters a
-- subtransaction whenever it executes a block with an EXCEPTION clause), which
-- is not an acceptable cost on the hot path of a procedure that is already
-- O(N^2) in schema size. The guard must also never blank out a legitimate
-- default: on success it returns pg_get_expr's own result unchanged, so a
-- healthy schema renders exactly the same DefaultValue set as before.
--
-- WHEN OTHERS is deliberately broad: the underlying failure is an elog() inside
-- relation_open, which carries the generic internal-error SQLSTATE (XX000), so a
-- narrower handler would buy nothing. PL/pgSQL's OTHERS still does not trap
-- query_canceled or assert_failure, so statement_timeout and cancellation
-- continue to propagate normally.
DROP FUNCTION IF EXISTS __mj."fnSafePGGetExpr"(pg_node_tree, oid);
CREATE OR REPLACE FUNCTION __mj."fnSafePGGetExpr"(p_expr pg_node_tree, p_relid oid)
RETURNS TEXT
LANGUAGE plpgsql STABLE STRICT AS $$
BEGIN
  RETURN pg_get_expr(p_expr, p_relid);
EXCEPTION WHEN OTHERS THEN
  -- The relation vanished mid-render (or is otherwise unreadable right now).
  -- A missing default is recoverable — the next CodeGen run re-reads it — but
  -- an aborted statement is not.
  RETURN NULL;
END;
$$;

-- Normalizer used ONLY for change detection. Collapses formatting variance
-- (paren wrapping, N-prefix, ::casts, current-timestamp function family, uuid
-- generator family, numeric trailing zeros) so cosmetic differences never
-- trigger metadata updates. Both sides of every comparison pass through this,
-- so lossy transforms are safe.
DROP FUNCTION IF EXISTS __mj."fnNormalizeDefaultValue"(TEXT);
CREATE OR REPLACE FUNCTION __mj."fnNormalizeDefaultValue"(v TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $$
SELECT CASE WHEN v IS NULL THEN NULL ELSE
  regexp_replace(                                            -- 1.0 / 0.000000 -> 1 / 0
    translate(                                               -- strip parens and quotes
      regexp_replace(                                        -- user-name family -> user
        regexp_replace(                                      -- timestamp family -> now
          regexp_replace(                                    -- uuid family -> newid
            regexp_replace(                                  -- N'x' -> 'x'
              regexp_replace(lower(trim(v)),                 -- strip ::casts
                '\s*::[a-z_ ]+(\([0-9, ]*\))?', '', 'g'),
              'n''', '''', 'g'),
            '(gen_random_uuid|uuid_generate_v4|newsequentialid|newid)\(\)', 'newid', 'g'),
          '(now\(\)\s+at\s+time\s+zone\s+''utc''|getutcdate\(\)|getdate\(\)|sysdatetimeoffset\(\)|sysutcdatetime\(\)|current_timestamp|now\(\))', 'now', 'g'),
        '(user_name\(\)|suser_name\(\)|suser_sname\(\)|current_user|session_user)', 'user', 'g'),
      '()''', ''),
    '^\s*(-?[0-9]+)\.0+\s*$', '\1')
END
$$;

-- Maps a pg_get_expr() default expression to MJ-canonical (SS-flavored) text
-- for storage/emission. Unmappable expressions pass through unchanged — the
-- normalizer above keeps them from churning metadata.
DROP FUNCTION IF EXISTS __mj."fnMapPGDefaultToMJ"(TEXT);
CREATE OR REPLACE FUNCTION __mj."fnMapPGDefaultToMJ"(v TEXT)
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

-- Lossless parser for schema/field list parameters passed to metadata routines.
-- Accepts JSON arrays (e.g. ["O'Brien,LLC","staging"]) so names containing commas or
-- leading brackets are never split, while keeping legacy CSV support for older callers.
DROP FUNCTION IF EXISTS __mj."fnParseRoutineListParam"(TEXT);
CREATE OR REPLACE FUNCTION __mj."fnParseRoutineListParam"(p_list TEXT)
RETURNS SETOF TEXT
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF p_list IS NULL OR TRIM(p_list) = '' THEN
    RETURN;
  END IF;
  IF LEFT(TRIM(p_list), 1) = '[' THEN
    BEGIN
      RETURN QUERY
        SELECT TRIM(elem)
        FROM jsonb_array_elements_text(p_list::jsonb) AS elem
        WHERE TRIM(elem) <> '';
      RETURN;
    EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value THEN
      -- Legacy non-JSON input starting with '[': fall back to comma splitting.
      NULL;
    END;
  END IF;
  RETURN QUERY
    SELECT TRIM(s)
    FROM unnest(string_to_array(p_list, ',')) AS s
    WHERE TRIM(s) <> '';
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Replace vwSQLColumnsAndEntityFields (column set changes: +IsComputed,
--    Type becomes text) — no dependent views exist on this view.
--    (dropped in section 0)
-- ----------------------------------------------------------------------------
CREATE VIEW __mj."vwSQLColumnsAndEntityFields" AS
WITH RECURSIVE domain_chain AS (
  SELECT
    t.oid AS orig_oid,
    t.oid AS cur_oid,
    t.typname AS orig_typname,
    t.typtype AS orig_typtype,
    t.typname AS cur_typname,
    t.typtype AS cur_typtype,
    t.typbasetype AS next_oid,
    t.typtypmod AS eff_typmod
  FROM pg_catalog.pg_type t
  UNION ALL
  SELECT
    dc.orig_oid,
    parent.oid AS cur_oid,
    dc.orig_typname,
    dc.orig_typtype,
    parent.typname AS cur_typname,
    parent.typtype AS cur_typtype,
    parent.typbasetype AS next_oid,
    COALESCE(NULLIF(dc.eff_typmod, -1), parent.typtypmod) AS eff_typmod
  FROM domain_chain dc
  JOIN pg_catalog.pg_type parent ON parent.oid = dc.next_oid
  WHERE dc.cur_typtype = 'd'
    AND dc.next_oid <> 0
),
resolved_types AS (
  SELECT
    orig_oid,
    orig_typname,
    orig_typtype,
    cur_typname AS base_typname,
    eff_typmod AS domain_typmod
  FROM domain_chain
  WHERE cur_typtype <> 'd' OR next_oid = 0
)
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
  -- MJ-canonical type vocabulary (matches EntityField.Type, which is shared
  -- with SQL Server installs). Unknown PG types pass through.
  CASE rt.base_typname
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
    ELSE rt.base_typname::text
  END AS "Type",
  CASE WHEN rt.orig_typtype = 'd' THEN rt.orig_typname::text ELSE NULL END AS "UserDefinedType",
  -- SS sys.columns max_length semantics: bytes (2x chars for n(var)char),
  -- -1 for MAX/unbounded, decimal storage bytes by precision band.
  CASE
    WHEN rt.base_typname IN ('varchar', 'bpchar', 'char') THEN
      CASE WHEN tm.eff_typmod = -1 THEN -1 ELSE (tm.eff_typmod - 4) * 2 END
    WHEN rt.base_typname IN ('text', 'bytea', 'jsonb', 'json') THEN -1
    WHEN rt.base_typname = 'uuid'        THEN 16
    WHEN rt.base_typname = 'bool'        THEN 1
    WHEN rt.base_typname = 'timestamptz' THEN 10
    WHEN rt.base_typname = 'timestamp'   THEN 8
    WHEN rt.base_typname = 'numeric' THEN
      CASE
        WHEN tm.eff_typmod = -1 THEN 17
        WHEN (((tm.eff_typmod - 4) >> 16) & 65535) <= 9  THEN 5
        WHEN (((tm.eff_typmod - 4) >> 16) & 65535) <= 19 THEN 9
        WHEN (((tm.eff_typmod - 4) >> 16) & 65535) <= 28 THEN 13
        ELSE 17
      END
    ELSE a.attlen::integer
  END AS "Length",
  CASE
    WHEN rt.base_typname = 'numeric' AND tm.eff_typmod <> -1 THEN ((tm.eff_typmod - 4) >> 16) & 65535
    WHEN rt.base_typname = 'numeric'     THEN 38
    WHEN rt.base_typname = 'int4'        THEN 10
    WHEN rt.base_typname = 'int2'        THEN 5
    WHEN rt.base_typname = 'int8'        THEN 19
    WHEN rt.base_typname = 'timestamptz' THEN 34
    WHEN rt.base_typname = 'timestamp'   THEN 23
    WHEN rt.base_typname = 'bool'        THEN 1
    WHEN rt.base_typname = 'float8'      THEN 53
    WHEN rt.base_typname = 'float4'      THEN 24
    ELSE 0
  END AS "Precision",
  CASE
    WHEN rt.base_typname = 'numeric' AND tm.eff_typmod <> -1 THEN
      CASE WHEN ((tm.eff_typmod - 4) & 2047) >= 1024
        THEN ((tm.eff_typmod - 4) & 2047) - 2048
        ELSE (tm.eff_typmod - 4) & 2047
      END
    WHEN rt.base_typname = 'timestamptz' THEN 7
    WHEN rt.base_typname = 'timestamp'   THEN 3
    ELSE 0
  END AS "Scale",
  -- Nullability must come from the BASE TABLE attribute when one exists: PG
  -- view columns never carry NOT NULL, which is exactly the bug the previous
  -- definition had. Virtual (view-only) fields fall back to the view attr.
  CASE WHEN bt_a.attnum IS NOT NULL THEN NOT bt_a.attnotnull ELSE NOT a.attnotnull END AS "AllowsNull",
  CASE WHEN COALESCE(bt_a.attidentity, '') IN ('a', 'd') THEN 1 ELSE 0 END AS "AutoIncrement",
  a.attnum AS column_id,
  CASE WHEN bt_a.attnum IS NULL OR COALESCE(bt_a.attgenerated, '') <> '' THEN 1 ELSE 0 END AS "IsVirtual",
  CASE WHEN COALESCE(bt_a.attgenerated, '') <> '' THEN 1 ELSE 0 END AS "IsComputed",
  src_cls.oid AS object_id,
  NULL::text AS "DefaultConstraintName",
  -- both expression renders go through fnSafePGGetExpr (see section 1): a relation
  -- dropped by CodeGen's own concurrent regeneration must yield NULL for that one
  -- column, not abort the statement and with it the run.
  -- A STORED generated column has no default: pg_attrdef holds its generation expression,
  -- which belongs in ComputedColumnDefinition only (as on SQL Server). Reporting it as the
  -- default wrote it into EntityField.DefaultValue (255 chars) and failed the refresh (#6511).
  CASE WHEN COALESCE(bt_a.attgenerated, '') <> '' THEN NULL
       ELSE __mj."fnMapPGDefaultToMJ"(__mj."fnSafePGGetExpr"(ad.adbin, ad.adrelid)) END AS "DefaultValue",
  CASE WHEN COALESCE(bt_a.attgenerated, '') <> '' THEN __mj."fnSafePGGetExpr"(ad.adbin, ad.adrelid) ELSE NULL END AS "ComputedColumnDefinition",
  COALESCE(col_description(src_cls.oid, a.attnum::integer), col_description(bt_cls.oid, bt_a.attnum::integer)) AS "Description",
  col_description(src_cls.oid, a.attnum::integer) AS "ViewColumnDescription",
  CASE WHEN bt_a.attnum IS NOT NULL THEN col_description(bt_cls.oid, bt_a.attnum::integer) ELSE NULL END AS "TableColumnDescription"
FROM __mj."vwSQLTablesAndEntities" e
  JOIN pg_class src_cls ON src_cls.oid = COALESCE(e.view_object_id, e.object_id)
  JOIN pg_attribute a ON a.attrelid = src_cls.oid AND a.attnum > 0 AND NOT a.attisdropped
  JOIN resolved_types rt ON rt.orig_oid = a.atttypid
  CROSS JOIN LATERAL (
    SELECT COALESCE(NULLIF(a.atttypmod, -1), rt.domain_typmod) AS eff_typmod
  ) tm
  JOIN pg_class bt_cls ON bt_cls.oid = e.object_id
  LEFT JOIN pg_attribute bt_a ON bt_a.attrelid = bt_cls.oid AND bt_a.attname = a.attname AND bt_a.attnum > 0 AND NOT bt_a.attisdropped
  LEFT JOIN pg_attrdef ad ON ad.adrelid = bt_cls.oid AND ad.adnum = bt_a.attnum
  LEFT JOIN __mj."EntityField" ef ON e."EntityID" = ef."EntityID" AND a.attname = ef."Name"::text;

-- ----------------------------------------------------------------------------
-- 3. spUpdateExistingEntityFieldsFromSchema
--    (port of the SQL Server proc of the same name; consumed by CodeGen's
--    manage-metadata step 3 which reads "EntityName" from the result rows)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS __mj."spUpdateExistingEntityFieldsFromSchema"(TEXT);
DROP FUNCTION IF EXISTS __mj."spUpdateExistingEntityFieldsFromSchema"(TEXT, TEXT);
DROP FUNCTION IF EXISTS __mj."spUpdateExistingEntityFieldsFromSchema"(TEXT, TEXT, TEXT);
CREATE OR REPLACE FUNCTION __mj."spUpdateExistingEntityFieldsFromSchema"(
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
  v_field RECORD;
  v_declared UUID[] := '{}';
  v_copied UUID[] := '{}';
BEGIN
  -- [Large Schema Series] Force hash/merge joins for the catalog-introspection
  -- reconciliation below. In the scoped Pass-2 codegen path this SP runs AFTER
  -- the SQL-generation phase has created thousands of base views + functions,
  -- when pg_catalog stats are stale and the introspection view is misestimated
  -- at rows=1 → nested-loop catalog re-scans. See the matching guard + rationale
  -- in spDeleteUnneededEntityFields. SET LOCAL scopes it to this call only and
  -- needs no ANALYZE privileges on pg_catalog.
  SET LOCAL enable_nestloop = off;

  -- ==========================================================================
  -- TEMP-TABLE LIFECYCLE: CREATE-ONCE + TRUNCATE. DO NOT REINTRODUCE
  -- "DROP TABLE IF EXISTS x; CREATE TEMP TABLE x AS ...".
  --
  -- PL/pgSQL plan-caches every static SQL statement in this body for the life
  -- of the SESSION, and those cached plans reference each temp table by its
  -- relation OID. Dropping a temp table at the end of a call and re-creating it
  -- on the next call through the SAME pooled connection hands the next call a
  -- cached plan pointing at the OID of a relation that no longer exists, and the
  -- routine dies with "could not open relation with OID <n>". It is intermittent
  -- precisely because it depends on whether the pool hands back a connection
  -- this routine has already run on.
  --
  -- Creating each table ONCE per session and TRUNCATE-ing it around each use
  -- keeps the OID stable forever, so no cached plan can ever go stale, while
  -- TRUNCATE still hands the storage back between calls. Crucially it leaves
  -- every downstream statement (the reconciliation join, both UPDATEs, the
  -- RETURN QUERY) textually unchanged, and — the reason dynamic SQL was
  -- rejected — it PRESERVES THE ANALYZE CALLS below, which are load-bearing for
  -- the planner in a routine that is already O(N^2) in schema size.
  -- ==========================================================================
  CREATE TEMP TABLE IF NOT EXISTS _uef_excluded (schema_name TEXT);
  TRUNCATE _uef_excluded;
  INSERT INTO _uef_excluded (schema_name)
    SELECT v FROM __mj."fnParseRoutineListParam"(p_ExcludedSchemaNames) AS v;

  CREATE TEMP TABLE IF NOT EXISTS _uef_included (schema_name TEXT);
  TRUNCATE _uef_included;
  INSERT INTO _uef_included (schema_name)
    SELECT v FROM __mj."fnParseRoutineListParam"(p_IncludedSchemaNames) AS v;
  v_has_include := EXISTS (SELECT 1 FROM _uef_included);

  CREATE TEMP TABLE IF NOT EXISTS _uef_scope (entity_id UUID);
  TRUNCATE _uef_scope;
  INSERT INTO _uef_scope (entity_id)
    SELECT DISTINCT TRIM(v)::uuid
    FROM unnest(string_to_array(COALESCE(p_EntityIDs, ''), ',')) AS v
    WHERE TRIM(v) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_is_scoped := EXISTS (SELECT 1 FROM _uef_scope);

  -- A view-only field keeps the type and nullability of its row, because a view column does not report
  -- them reliably. CodeGen composes a declared column itself and its expression can change type, so its
  -- field follows the view, and so does the type of a foreign-key name that copies it. The
  -- nullability of such a name comes from the key.
  -- Text that is not JSON holds no record. Whether it is can only be learned by trying the cast.
  FOR v_field IN SELECT ef."ID", ef."Configuration" FROM __mj."EntityField" ef WHERE ef."Configuration" LIKE '%"DeclaredColumn"%' LOOP
    BEGIN
      IF json_typeof(v_field."Configuration"::json #> '{DeclaredColumn,Declaration}') = 'object' THEN
        v_declared := v_declared || v_field."ID";
      ELSIF json_typeof(v_field."Configuration"::json #> '{DeclaredColumn,Sources}') = 'array' THEN
        v_copied := v_copied || v_field."ID";
      END IF;
    EXCEPTION
      WHEN invalid_text_representation THEN
        NULL;
      WHEN untranslatable_character THEN
        -- JSON with an escaped NUL in it, which PostgreSQL cannot look into. It may hold a declaration, so it counts as one.
        v_declared := v_declared || v_field."ID";
    END;
  END LOOP;

  -- [Large Schema Series] Materialize the catalog-introspection views into
  -- ANALYZE'd temp tables BEFORE the reconciliation join below. These views are
  -- function-based scans over pg_catalog (vwSQLColumnsAndEntityFields computes
  -- col_description/pg_get_expr/regex per column; the FK/PK/UK views scan
  -- pg_index/pg_constraint), so the planner has NO row statistics for them and
  -- defaults every join estimate to rows=1 → a cascade of nested loops that
  -- re-scan the whole catalog per outer row. Measured on a 600-table schema:
  -- one call to this function = ~78s, and it grows super-linearly (O(N^2)) as
  -- codegen adds objects mid-run. Materializing each view exactly once + ANALYZE
  -- gives the planner real cardinalities so the reconciliation join hash-joins
  -- instead of nested-looping.
  -- Shape comes from the view itself via WITH NO DATA (which plans the query for
  -- its column types but never runs it), so these four stay in lockstep with the
  -- views automatically. The ANALYZE after each load is the whole point of
  -- materializing and must survive any future rework of this block.
  CREATE TEMP TABLE IF NOT EXISTS _uef_cols AS SELECT * FROM __mj."vwSQLColumnsAndEntityFields" WITH NO DATA;
  TRUNCATE _uef_cols;
  INSERT INTO _uef_cols SELECT * FROM __mj."vwSQLColumnsAndEntityFields";
  ANALYZE _uef_cols;

  CREATE TEMP TABLE IF NOT EXISTS _uef_fk AS SELECT * FROM __mj."vwForeignKeys" WITH NO DATA;
  TRUNCATE _uef_fk;
  INSERT INTO _uef_fk SELECT * FROM __mj."vwForeignKeys";
  ANALYZE _uef_fk;

  -- "KeyColumnCount": a column of a composite primary key is not unique on its own (#4536).
  CREATE TEMP TABLE IF NOT EXISTS _uef_pk AS
    SELECT p.*, COUNT(*) OVER (PARTITION BY p."SchemaName", p."TableName") AS "KeyColumnCount"
    FROM __mj."vwTablePrimaryKeys" p
    WITH NO DATA;
  TRUNCATE _uef_pk;
  INSERT INTO _uef_pk SELECT p.*, COUNT(*) OVER (PARTITION BY p."SchemaName", p."TableName") AS "KeyColumnCount"
    FROM __mj."vwTablePrimaryKeys" p;
  ANALYZE _uef_pk;

  -- Only columns that are, alone, the key of a non-partial unique index or constraint (#4536).
  -- Composite unique keys are recorded as key sets in EntityUniqueKey, not on their columns.
  -- DISTINCT: a column can be the sole key of more than one index.
  CREATE TEMP TABLE IF NOT EXISTS _uef_uk AS
    SELECT DISTINCT u."SchemaName", u."TableName", u."ColumnName"
    FROM __mj."vwTableUniqueKeys" u
    WITH NO DATA;
  TRUNCATE _uef_uk;
  INSERT INTO _uef_uk SELECT DISTINCT u."SchemaName", u."TableName", u."ColumnName"
    FROM __mj."vwTableUniqueKeys" u
    WHERE u."KeyColumnCount" = 1
      AND NOT u."IsFiltered";
  ANALYZE _uef_uk;

  -- A column of a multi-column foreign key is a usable single-column reference only when the
  -- column it references is unique on its own. Joined alone, any other component matches many
  -- referenced rows and the base view's label join multiplies rows, so it gets no related entity.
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

  -- Orphan-tolerant renumber (#4050): an EntityField row whose column is no longer in the base
  -- view never joins _uef_cols below, so it is never renumbered and keeps its old Sequence. When
  -- that slot is inside the live column range, the live field that must move onto it collides on
  -- UQ_EntityField_EntityID_Sequence and the whole metadata pass fails. Park such orphans above
  -- the entity's current maximum first; the prune step deletes them later. Orphans already above
  -- the live range are left alone, so repeated runs do not keep moving them.
  UPDATE __mj."EntityField" tgt SET
    "Sequence" = mx.max_sequence + o.rn
  FROM (
    SELECT ef."ID" AS field_id, ef."EntityID" AS entity_id,
           ROW_NUMBER() OVER (PARTITION BY ef."EntityID" ORDER BY ef."Sequence", ef."Name") AS rn
    FROM __mj."EntityField" ef
    INNER JOIN __mj."Entity" e ON e."ID" = ef."EntityID"
    INNER JOIN (SELECT c."EntityID", MAX(c."Sequence") AS live_max FROM _uef_cols c GROUP BY c."EntityID") lm
      ON lm."EntityID" = ef."EntityID"
    LEFT JOIN _uef_excluded ex
      ON CASE
           WHEN POSITION('%' IN ex.schema_name) > 0
             THEN e."SchemaName"::text ILIKE REPLACE(REPLACE(ex.schema_name, E'\\', E'\\\\'), '_', E'\\_') ESCAPE E'\\'
           ELSE LOWER(e."SchemaName"::text) = LOWER(ex.schema_name)
         END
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
  INNER JOIN (SELECT f."EntityID", MAX(f."Sequence") AS max_sequence FROM __mj."EntityField" f GROUP BY f."EntityID") mx
    ON mx."EntityID" = o.entity_id
  WHERE tgt."ID" = o.field_id;

  -- _uef_filtered is the one temp table whose shape cannot be derived from a
  -- view, so it is declared explicitly rather than duplicating the ~110-line
  -- projection below purely to get its column types. The column list here is
  -- POSITIONAL against that projection: if you add, remove or reorder a column
  -- in the SELECT, change this DDL to match. A mismatch fails the INSERT loudly
  -- (wrong column count, or no assignment cast), it does not silently mis-map.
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
    is_sequence_change        BOOLEAN,
    takes_type                BOOLEAN,
    takes_nullability         BOOLEAN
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
    -- numeric/decimal are SS synonyms — keep whichever the metadata already has
    CASE WHEN ef."Type" = 'numeric' AND sq."Type" = 'decimal' THEN ef."Type" ELSE sq."Type" END AS new_type,
    sq."Length"    AS new_length,
    sq."Precision" AS new_precision,
    sq."Scale"     AS new_scale,
    sq."AllowsNull" AS new_allows_null,
    -- only rewrite a stored default when it differs SEMANTICALLY
    CASE WHEN __mj."fnNormalizeDefaultValue"(ef."DefaultValue") IS NOT DISTINCT FROM __mj."fnNormalizeDefaultValue"(sq."DefaultValue")
         THEN ef."DefaultValue" ELSE sq."DefaultValue" END AS new_default_value,
    (sq."AutoIncrement" <> 0) AS new_auto_increment,
    (sq."IsVirtual" <> 0)     AS new_is_virtual,
    (sq."IsComputed" <> 0)    AS new_is_computed,
    sq."Sequence" AS new_sequence,
    re."ID" AS related_entity_id,
    fk."referenced_column"::text AS related_entity_field_name,
    (pk."ColumnName" IS NOT NULL) AS new_is_primary_key,
    ((pk."ColumnName" IS NOT NULL AND pk."KeyColumnCount" = 1) OR uk."ColumnName" IS NOT NULL) AS new_is_unique,
    -- IS-A inherited row (#4569): a virtual, updatable field on a child entity, copied from its
    -- parent by manageParentEntityFields. The column lives in the parent's table, so the FK lookup
    -- above (keyed on the child's table) finds nothing; its RelatedEntity* values come from the
    -- parent field and must not be overwritten with NULL here.
    (e."ParentID" IS NOT NULL AND ef."IsVirtual" AND ef."AllowUpdateAPI") AS is_isa_inherited,
    -- is_material_change = a change that actually affects the generated view/sproc SQL. This is the
    -- SINGLE definition of "material" — the row filter (outer WHERE) and the modified-entity RETURN
    -- both derive from it, so there is no duplicated predicate to keep in sync. A pure Sequence
    -- renumber is deliberately excluded here (tracked as is_sequence_change): the renumber is still
    -- persisted by the UPDATE below, but must NOT flag its entity as "modified", or every fresh PG
    -- CodeGen run re-emits byte-identical views + sprocs for dozens of entities.
    (
         COALESCE(TRIM(ef."Description"), '') <>
           COALESCE(TRIM(CASE WHEN ef."AutoUpdateDescription" THEN sq."Description" ELSE ef."Description" END), '')
      OR (shape.takes_type AND (
              (ef."Type" <> sq."Type" AND NOT (ef."Type" = 'numeric' AND sq."Type" = 'decimal'))
           OR ef."Length" <> sq."Length"
           OR ef."Precision" <> sq."Precision"
           OR ef."Scale" <> sq."Scale"
         ))
      OR (shape.takes_nullability AND ef."AllowsNull" <> sq."AllowsNull")
      OR __mj."fnNormalizeDefaultValue"(ef."DefaultValue") IS DISTINCT FROM __mj."fnNormalizeDefaultValue"(sq."DefaultValue")
      OR ef."AutoIncrement" <> (sq."AutoIncrement" <> 0)
      OR ef."IsVirtual" <> (sq."IsVirtual" <> 0)
      OR ef."IsComputed" <> (sq."IsComputed" <> 0)
      -- Soft-FK guard: preserve soft FKs and respect AutoUpdateRelatedEntityInfo; IS-A inherited
      -- rows keep the relationship copied from the parent field
      OR (ef."AutoUpdateRelatedEntityInfo" AND NOT ef."IsSoftForeignKey"
          AND NOT (e."ParentID" IS NOT NULL AND ef."IsVirtual" AND ef."AllowUpdateAPI") AND (
            COALESCE(ef."RelatedEntityID", '00000000-0000-0000-0000-000000000000'::uuid) <>
            COALESCE(re."ID", '00000000-0000-0000-0000-000000000000'::uuid)
         OR COALESCE(TRIM(ef."RelatedEntityFieldName"), '') <> COALESCE(TRIM(fk."referenced_column"::text), '')
      ))
      -- U2 — soft-PK guard: a soft primary key (IsSoftPrimaryKey, set from additionalSchemaInfo)
      -- has NO physical PK/unique constraint, so the physical-schema comparison would flag it as
      -- "changed" on EVERY run and the UPDATE below would wipe it. Soft-PK rows are excluded from
      -- the PK/unique material-change predicate and their flags are frozen in the UPDATE.
      OR (NOT ef."IsSoftPrimaryKey" AND ef."IsPrimaryKey" <> (pk."ColumnName" IS NOT NULL))
      OR (NOT ef."IsSoftPrimaryKey" AND ef."IsUnique" <> ((pk."ColumnName" IS NOT NULL AND pk."KeyColumnCount" = 1) OR uk."ColumnName" IS NOT NULL))
      OR (ef."AllowUpdateAPI" = TRUE AND ((sq."IsVirtual" <> 0 AND ef."IsVirtual" = FALSE) OR sq."IsComputed" <> 0))
    ) AS is_material_change,
    concat_ws(',',
      CASE WHEN COALESCE(TRIM(ef."Description"), '') <> COALESCE(TRIM(CASE WHEN ef."AutoUpdateDescription" THEN sq."Description" ELSE ef."Description" END), '') THEN 'Description' END,
      CASE WHEN (shape.takes_type AND (ef."Type" <> sq."Type" AND NOT (ef."Type" = 'numeric' AND sq."Type" = 'decimal'))) THEN 'Type' END,
      CASE WHEN (shape.takes_type AND ef."Length" <> sq."Length") THEN 'Length' END,
      CASE WHEN (shape.takes_type AND ef."Precision" <> sq."Precision") THEN 'Precision' END,
      CASE WHEN (shape.takes_type AND ef."Scale" <> sq."Scale") THEN 'Scale' END,
      CASE WHEN (shape.takes_nullability AND ef."AllowsNull" <> sq."AllowsNull") THEN 'AllowsNull' END,
      CASE WHEN __mj."fnNormalizeDefaultValue"(ef."DefaultValue") IS DISTINCT FROM __mj."fnNormalizeDefaultValue"(sq."DefaultValue") THEN 'DefaultValue' END,
      CASE WHEN ef."AutoIncrement" <> (sq."AutoIncrement" <> 0) THEN 'AutoIncrement' END,
      CASE WHEN ef."IsVirtual" <> (sq."IsVirtual" <> 0) THEN 'IsVirtual' END,
      CASE WHEN ef."IsComputed" <> (sq."IsComputed" <> 0) THEN 'IsComputed' END,
      CASE WHEN NOT (e."ParentID" IS NOT NULL AND ef."IsVirtual" AND ef."AllowUpdateAPI")
                AND COALESCE(ef."RelatedEntityID", '00000000-0000-0000-0000-000000000000'::uuid) <> COALESCE(re."ID", '00000000-0000-0000-0000-000000000000'::uuid) THEN 'RelatedEntityID' END,
      CASE WHEN NOT (e."ParentID" IS NOT NULL AND ef."IsVirtual" AND ef."AllowUpdateAPI")
                AND COALESCE(TRIM(ef."RelatedEntityFieldName"), '') <> COALESCE(TRIM(fk."referenced_column"::text), '') THEN 'RelatedEntityFieldName' END,
      CASE WHEN (NOT ef."IsSoftPrimaryKey" AND ef."IsPrimaryKey" <> (pk."ColumnName" IS NOT NULL)) THEN 'IsPrimaryKey' END,
      CASE WHEN (NOT ef."IsSoftPrimaryKey" AND ef."IsUnique" <> ((pk."ColumnName" IS NOT NULL AND pk."KeyColumnCount" = 1) OR uk."ColumnName" IS NOT NULL)) THEN 'IsUnique' END,
      CASE WHEN (ef."AllowUpdateAPI" = TRUE AND ((sq."IsVirtual" <> 0 AND ef."IsVirtual" = FALSE) OR sq."IsComputed" <> 0)) THEN 'AllowUpdateAPI' END,
      CASE WHEN (ef."Sequence" <> sq."Sequence") THEN 'Sequence' END
    ) AS change_reasons,
    -- A pure Sequence renumber: persisted by the UPDATE below (renumbering is real) but NOT
    -- material for regeneration. Tracked as its own flag so the row filter is "material OR
    -- sequence" while the modified-entity RETURN stays material-only.
    (ef."Sequence" <> sq."Sequence") AS is_sequence_change,
    shape.takes_type AS takes_type,
    shape.takes_nullability AS takes_nullability
  FROM __mj."EntityField" ef
  -- [Large Schema Series] joins repointed from the catalog views to the ANALYZE'd
  -- temp tables materialized above (identical column sets via SELECT *).
  INNER JOIN _uef_cols sq
    ON ef."EntityID" = sq."EntityID" AND ef."Name"::text = sq."FieldName"::text
  CROSS JOIN LATERAL (SELECT
    (sq."IsVirtual" = 0 OR sq."IsComputed" <> 0 OR ef."ID" = ANY (v_declared || v_copied)),
    (sq."IsVirtual" = 0 OR sq."IsComputed" <> 0 OR ef."ID" = ANY (v_declared))
  ) shape(takes_type, takes_nullability)
  INNER JOIN __mj."Entity" e ON ef."EntityID" = e."ID"
  LEFT JOIN _uef_fk fk
    ON ef."Name"::text = fk."column"::text AND e."BaseTable"::text = fk."table"::text AND e."SchemaName"::text = fk."schema_name"::text
  LEFT JOIN __mj."Entity" re
    ON re."BaseTable"::text = fk."referenced_table"::text AND re."SchemaName"::text = fk."referenced_schema"::text
  LEFT JOIN _uef_pk pk
    ON e."BaseTable"::text = pk."TableName"::text AND ef."Name"::text = pk."ColumnName"::text AND e."SchemaName"::text = pk."SchemaName"::text
  LEFT JOIN _uef_uk uk
    ON e."BaseTable"::text = uk."TableName"::text AND ef."Name"::text = uk."ColumnName"::text AND e."SchemaName"::text = uk."SchemaName"::text
  LEFT JOIN _uef_excluded ex
      ON CASE
           WHEN POSITION('%' IN ex.schema_name) > 0
             THEN e."SchemaName"::text ILIKE REPLACE(REPLACE(ex.schema_name, E'\\', E'\\\\'), '_', E'\\_') ESCAPE E'\\'
           ELSE LOWER(e."SchemaName"::text) = LOWER(ex.schema_name)
         END
  WHERE e."VirtualEntity" = FALSE
    AND ex.schema_name IS NULL
    AND (NOT v_has_include OR e."SchemaName"::text IN (SELECT i.schema_name FROM _uef_included i))
    AND (NOT v_is_scoped OR e."ID" IN (SELECT s.entity_id FROM _uef_scope s))
  ) chg
  -- Single source of truth for "this row changed": derived from the two flag columns computed
  -- above (no duplicated predicate to drift). A material change OR a Sequence renumber makes the
  -- row eligible for the UPDATE below; only is_material_change feeds the modified-entity RETURN.
  WHERE chg.is_material_change OR chg.is_sequence_change;

  -- PG checks UNIQUE row-by-row (SQL Server checks at statement end), so an
  -- in-place renumber can transiently collide on UQ_EntityField_EntityID_Sequence.
  -- Park changing sequences in a collision-free zone first; the real values are
  -- assigned by the main UPDATE below.
  UPDATE __mj."EntityField" tgt SET
    "Sequence" = tgt."Sequence" + 1000000
  FROM _uef_filtered fr
  WHERE tgt."ID" = fr.entity_field_id
    AND tgt."Sequence" IS DISTINCT FROM fr.new_sequence;

  UPDATE __mj."EntityField" tgt SET
    "Description"   = CASE WHEN fr.auto_update_description THEN fr.sql_description ELSE tgt."Description" END,
    -- physical attributes frozen for view-only virtual fields, except those of declared columns
    "Type"          = CASE WHEN fr.takes_type THEN fr.new_type ELSE tgt."Type" END,
    "Length"        = CASE WHEN fr.takes_type THEN fr.new_length ELSE tgt."Length" END,
    "Precision"     = CASE WHEN fr.takes_type THEN fr.new_precision ELSE tgt."Precision" END,
    "Scale"         = CASE WHEN fr.takes_type THEN fr.new_scale ELSE tgt."Scale" END,
    "AllowsNull"    = CASE WHEN fr.takes_nullability THEN fr.new_allows_null ELSE tgt."AllowsNull" END,
    "DefaultValue"  = fr.new_default_value,
    "AutoIncrement" = fr.new_auto_increment,
    "IsVirtual"     = fr.new_is_virtual,
    "IsComputed"    = fr.new_is_computed,
    "Sequence"      = fr.new_sequence,
    "RelatedEntityID"        = CASE WHEN tgt."AutoUpdateRelatedEntityInfo" AND NOT tgt."IsSoftForeignKey" AND NOT fr.is_isa_inherited THEN fr.related_entity_id ELSE tgt."RelatedEntityID" END,
    "RelatedEntityFieldName" = CASE WHEN tgt."AutoUpdateRelatedEntityInfo" AND NOT tgt."IsSoftForeignKey" AND NOT fr.is_isa_inherited THEN fr.related_entity_field_name ELSE tgt."RelatedEntityFieldName" END,
    -- U2 — soft-PK guard: never let the physical-schema sync wipe a soft PK's flags
    "IsPrimaryKey"  = CASE WHEN tgt."IsSoftPrimaryKey" THEN tgt."IsPrimaryKey" ELSE fr.new_is_primary_key END,
    "IsUnique"      = CASE WHEN tgt."IsSoftPrimaryKey" THEN tgt."IsUnique"     ELSE fr.new_is_unique     END,
    -- when a field transitions to virtual or is computed it can no longer be written to
    "AllowUpdateAPI" = CASE WHEN (fr.new_is_virtual AND NOT tgt."IsVirtual") OR fr.new_is_computed THEN FALSE ELSE tgt."AllowUpdateAPI" END,
    "__mj_UpdatedAt" = now()
  FROM _uef_filtered fr
  WHERE tgt."ID" = fr.entity_field_id;

  -- M9: Compact any remaining non-view fields (such as protected baseViewExcludedFields parked
  -- above live_max earlier) contiguously right after live_max so EntityField sequences remain
  -- gap-free (1..live_max, live_max+1..) and pass entityFieldsSequenceCheck.
  UPDATE __mj."EntityField" tgt SET
    "Sequence" = tgt."Sequence" + 1000000
  FROM (
    SELECT ef."ID" AS field_id, lm.live_max,
           ROW_NUMBER() OVER (PARTITION BY ef."EntityID" ORDER BY ef."Sequence", ef."Name") AS rn
    FROM __mj."EntityField" ef
    INNER JOIN __mj."Entity" e ON e."ID" = ef."EntityID"
    INNER JOIN (SELECT c."EntityID", MAX(c."Sequence") AS live_max FROM _uef_cols c GROUP BY c."EntityID") lm
      ON lm."EntityID" = ef."EntityID"
    LEFT JOIN _uef_excluded ex
      ON CASE
           WHEN POSITION('%' IN ex.schema_name) > 0
             THEN e."SchemaName"::text ILIKE REPLACE(REPLACE(ex.schema_name, E'\\', E'\\\\'), '_', E'\\_') ESCAPE E'\\'
           ELSE LOWER(e."SchemaName"::text) = LOWER(ex.schema_name)
         END
    WHERE e."VirtualEntity" = FALSE
      AND ex.schema_name IS NULL
      AND (NOT v_has_include OR e."SchemaName"::text IN (SELECT i.schema_name FROM _uef_included i))
      AND (NOT v_is_scoped OR e."ID" IN (SELECT s.entity_id FROM _uef_scope s))
      AND NOT EXISTS (
        SELECT 1 FROM _uef_cols c
        WHERE c."EntityID" = ef."EntityID" AND c."FieldName"::text = ef."Name"::text
      )
  ) tail
  WHERE tgt."ID" = tail.field_id
    AND tgt."Sequence" IS DISTINCT FROM (tail.live_max + tail.rn);

  UPDATE __mj."EntityField" tgt SET
    "Sequence" = tail.live_max + tail.rn,
    "__mj_UpdatedAt" = now()
  FROM (
    SELECT ef."ID" AS field_id, lm.live_max,
           ROW_NUMBER() OVER (PARTITION BY ef."EntityID" ORDER BY ef."Sequence", ef."Name") AS rn
    FROM __mj."EntityField" ef
    INNER JOIN __mj."Entity" e ON e."ID" = ef."EntityID"
    INNER JOIN (SELECT c."EntityID", MAX(c."Sequence") AS live_max FROM _uef_cols c GROUP BY c."EntityID") lm
      ON lm."EntityID" = ef."EntityID"
    LEFT JOIN _uef_excluded ex
      ON CASE
           WHEN POSITION('%' IN ex.schema_name) > 0
             THEN e."SchemaName"::text ILIKE REPLACE(REPLACE(ex.schema_name, E'\\', E'\\\\'), '_', E'\\_') ESCAPE E'\\'
           ELSE LOWER(e."SchemaName"::text) = LOWER(ex.schema_name)
         END
    WHERE e."VirtualEntity" = FALSE
      AND ex.schema_name IS NULL
      AND (NOT v_has_include OR e."SchemaName"::text IN (SELECT i.schema_name FROM _uef_included i))
      AND (NOT v_is_scoped OR e."ID" IN (SELECT s.entity_id FROM _uef_scope s))
      AND NOT EXISTS (
        SELECT 1 FROM _uef_cols c
        WHERE c."EntityID" = ef."EntityID" AND c."FieldName"::text = ef."Name"::text
      )
  ) tail
  WHERE tgt."ID" = tail.field_id
    AND tgt."Sequence" IS DISTINCT FROM (tail.live_max + tail.rn);

  -- Force inline detoasting via || '' so TOAST pointers are eagerly resolved into
  -- the tuplestore before TRUNCATE wipes _uef_filtered's pg_toast relation.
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
  -- Only material changes flag the entity as modified (for regen). Sequence-only
  -- renumbers were still applied by the UPDATE above but must not trigger a full
  -- byte-identical view+sproc regeneration.
  WHERE fr.is_material_change;

  -- Hand the storage back but KEEP the relations (and therefore their OIDs) so
  -- the plans cached above stay valid for the next call on this connection.
  -- These are deliberately TRUNCATE and not DROP — see the lifecycle note above.
  -- The four materialized view snapshots are included: on a large schema they
  -- are the bulk of this routine's temp footprint.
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

-- ----------------------------------------------------------------------------
-- 4. spUpdateExistingEntitiesFromSchema
--    (consumer reads "Name" from result rows)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS __mj."spUpdateExistingEntitiesFromSchema"(TEXT);
DROP FUNCTION IF EXISTS __mj."spUpdateExistingEntitiesFromSchema"(TEXT, TEXT);
CREATE OR REPLACE FUNCTION __mj."spUpdateExistingEntitiesFromSchema"(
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
  -- TEMP-TABLE LIFECYCLE: CREATE-ONCE + TRUNCATE, exactly as in
  -- spUpdateExistingEntityFieldsFromSchema (see the full note there). Never
  -- "DROP TABLE IF EXISTS x; CREATE TEMP TABLE x AS ...": on a reused pooled
  -- connection PL/pgSQL's session-lifetime plan cache still holds the dropped
  -- relation's OID and the call aborts with "could not open relation with OID
  -- <n>". Creating each table once per session keeps its OID stable, and keeps
  -- the ANALYZE calls below, which the planner needs on a large schema.
  CREATE TEMP TABLE IF NOT EXISTS _ues_included (schema_name TEXT);
  TRUNCATE _ues_included;
  INSERT INTO _ues_included (schema_name)
    SELECT v FROM __mj."fnParseRoutineListParam"(p_IncludedSchemaNames) AS v;
  v_has_include := EXISTS (SELECT 1 FROM _ues_included);

  -- [Large Schema Series] vwSQLTablesAndEntities is a function-based scan over pg_catalog
  -- (obj_description/pg_class/pg_namespace per table), so the planner has NO row statistics
  -- for it and estimates every join against it at rows=1 -> a nested loop that re-scans the
  -- catalog per Entity row. This is the same defect that was fixed in
  -- spUpdateExistingEntityFieldsFromSchema and spDeleteUnneededEntityFields (materialise the
  -- introspection view exactly once, then ANALYZE so the reconciliation join hash-joins);
  -- this proc was the one that kept joining the view directly.
  CREATE TEMP TABLE IF NOT EXISTS _ues_tables AS SELECT * FROM __mj."vwSQLTablesAndEntities" WITH NO DATA;
  TRUNCATE _ues_tables;
  INSERT INTO _ues_tables SELECT * FROM __mj."vwSQLTablesAndEntities";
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
  FROM __mj."Entity" e
  INNER JOIN _ues_tables sq ON e."ID" = sq."EntityID"
  LEFT JOIN __mj."fnParseRoutineListParam"(p_ExcludedSchemaNames) AS ex(v)
    ON CASE
         WHEN POSITION('%' IN ex.v) > 0
           THEN sq."SchemaName"::text ILIKE REPLACE(REPLACE(ex.v, E'\\', E'\\\\'), '_', E'\\_') ESCAPE E'\\'
         ELSE LOWER(sq."SchemaName"::text) = LOWER(ex.v)
       END
  WHERE e."VirtualEntity" = FALSE
    AND ex.v IS NULL
    AND (NOT v_has_include OR sq."SchemaName"::text IN (SELECT i.schema_name FROM _ues_included i))
    AND COALESCE(CASE WHEN e."AutoUpdateDescription" THEN sq."EntityDescription" ELSE e."Description" END, '')
        <> COALESCE(e."Description", '');
  -- [Large Schema Series] ANALYZE before the UPDATE ... FROM below, for the same reason:
  -- without stats the planner estimates this temp table at rows=1 and nested-loops the
  -- update against __mj."Entity".
  ANALYZE _ues_filtered;

  UPDATE __mj."Entity" tgt SET
    "Description" = fr.new_description,
    "__mj_UpdatedAt" = now()
  FROM _ues_filtered fr
  WHERE tgt."ID" = fr.entity_id;

  -- Force inline detoasting via || '' so TOAST pointers are eagerly resolved into
  -- the tuplestore before TRUNCATE wipes _ues_filtered's pg_toast relation.
  RETURN QUERY
  SELECT fr.entity_id, (fr.entity_name || '')::text, (fr.current_description || '')::text,
         (fr.new_description || '')::text, (fr.entity_description || '')::text, (fr.schema_name || '')::text
  FROM _ues_filtered fr;

  -- Hand the storage back but KEEP the relations (and their OIDs) so the plans
  -- cached above stay valid for the next call on this connection.
  TRUNCATE _ues_filtered;
  TRUNCATE _ues_tables;
  TRUNCATE _ues_included;
END;
$func$;

-- ----------------------------------------------------------------------------
-- 5. spDeleteUnneededEntityFields
--    Removes EntityField rows whose underlying column no longer exists.
--    (consumer reads "Entity" — the entity name — from result rows; the SS
--    version returns the full vwEntityFields row, but only "Entity" is used)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS __mj."spDeleteUnneededEntityFields"(TEXT);
DROP FUNCTION IF EXISTS __mj."spDeleteUnneededEntityFields"(TEXT, TEXT);
DROP FUNCTION IF EXISTS __mj."spDeleteUnneededEntityFields"(TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS __mj."spDeleteUnneededEntityFields"(TEXT, TEXT, TEXT, TEXT);
CREATE OR REPLACE FUNCTION __mj."spDeleteUnneededEntityFields"(
  p_ExcludedSchemaNames TEXT,
  p_EntityIDs TEXT DEFAULT NULL,
  p_IncludedSchemaNames TEXT DEFAULT NULL,
  -- Comma-delimited field names that must NEVER be pruned, whatever the catalog says.
  -- See the _del_protected note below for why this parameter has to exist.
  p_ProtectedFieldNames TEXT DEFAULT NULL
)
RETURNS TABLE(
  "ID" UUID,
  "EntityID" UUID,
  "Entity" TEXT,
  "Name" TEXT
)
LANGUAGE plpgsql AS $func$
DECLARE
  v_is_scoped BOOLEAN := FALSE;
  v_has_include BOOLEAN := FALSE;
  v_field RECORD;
  v_declared UUID[] := '{}';
  v_copied UUID[] := '{}';
BEGIN
  -- [Large Schema Series] Force hash/merge joins for this reconciliation.
  -- This SP runs in codegen Pass 2, immediately AFTER the SQL-generation phase
  -- has created thousands of base views + CRUD functions. At that moment PG's
  -- pg_catalog statistics are stale (autoanalyze hasn't caught up), so the
  -- catalog-introspection view (vwSQLColumnsAndEntityFields → pg_class/pg_attribute)
  -- is estimated at rows=1 and the planner picks a cascade of nested loops that
  -- re-scan the freshly-ballooned catalog per row — measured at ~500s on a
  -- 2,000-table schema, even though the same call runs in <1s once stats settle.
  -- enable_nestloop=off sidesteps the stale-stats misestimate directly (the
  -- correct strategy here is always hash/merge over these large introspection
  -- scans). SET LOCAL scopes it to this call's transaction only. This does NOT
  -- require ANALYZE privileges on pg_catalog (which a codegen role may lack on
  -- managed PostgreSQL).
  SET LOCAL enable_nestloop = off;

  -- Create-once + TRUNCATE, never DROP + CREATE on a fixed name: see the
  -- temp-table lifecycle note in spUpdateExistingEntityFieldsFromSchema. This
  -- routine is exposed to exactly the same stale-cached-plan abort, and it too
  -- has ANALYZE calls below that any rewrite must preserve.
  CREATE TEMP TABLE IF NOT EXISTS _del_scope (entity_id UUID);
  TRUNCATE _del_scope;
  INSERT INTO _del_scope (entity_id)
    SELECT DISTINCT TRIM(v)::uuid
    FROM unnest(string_to_array(COALESCE(p_EntityIDs, ''), ',')) AS v
    WHERE TRIM(v) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_is_scoped := EXISTS (SELECT 1 FROM _del_scope);

  CREATE TEMP TABLE IF NOT EXISTS _del_included (schema_name TEXT);
  TRUNCATE _del_included;
  INSERT INTO _del_included (schema_name)
    SELECT v FROM __mj."fnParseRoutineListParam"(p_IncludedSchemaNames) AS v;
  v_has_include := EXISTS (SELECT 1 FROM _del_included);

  -- External-data-source entities must be excluded from the field prune (they are remote; they have no
  -- physical table/view, so the orphan join would match every external EntityField and delete it). But
  -- EDS is not yet ported to PostgreSQL, so vwEntities has no "ExternalDataSourceID" column here, and a
  -- static reference to it would abort this SP on every PG CodeGen run (the function creates fine but
  -- throws "column does not exist" on execution). So we populate the exclusion set only when the column
  -- exists (a safe no-op today; it auto-activates once the PG EDS migration adds Entity."ExternalDataSourceID").
  -- The un-taken IF branch is not planned by PL/pgSQL, so the missing-column reference never errors.
  -- NOTE (parity): the ENTITY-level prune (vwEntitiesWithMissingBaseTables + the ExternalDataSourceID
  -- guard in manage-metadata) is likewise inert on PG until that same migration also recreates
  -- vwEntitiesWithMissingBaseTables as SELECT e.* (mirroring SQL Server migration V202607031201).
  -- PROTECTED FIELD NAMES. The orphan join below is "an EntityField with no column in
  -- vwSQLColumnsAndEntityFields", and that view resolves columns VIEW-FIRST
  -- (COALESCE(e.view_object_id, e.object_id)). So for any entity that has a base view, the
  -- prune's real question is "is this column in the BASE VIEW?" — not "is it in the base table?".
  -- That makes the prune and a deliberate base-view column exclusion directly incompatible:
  -- exclude a physical column from the view and the very next CodeGen run deletes its EntityField
  -- row, taking the sync writes that go through it with it, silently. A field named here is held
  -- back from the prune so an exclusion cannot destroy metadata.
  --
  -- It is a NAME list, not an id list, because the caller's exclusions are declared by name and
  -- apply across entities. Matched case-insensitively for the same reason.
  CREATE TEMP TABLE IF NOT EXISTS _del_protected (field_name TEXT);
  TRUNCATE _del_protected;
  -- M10: Accept structured JSON arrays (e.g. ["Hidden,Comma"]) so field names containing commas are
  -- never split, while keeping legacy CSV support (string_to_array) for older callers.
  IF LEFT(TRIM(COALESCE(p_ProtectedFieldNames, '')), 1) = '[' THEN
    INSERT INTO _del_protected (field_name)
      SELECT LOWER(TRIM(elem))
      FROM jsonb_array_elements_text(p_ProtectedFieldNames::jsonb) AS elem
      WHERE TRIM(elem) <> '';
  ELSE
    INSERT INTO _del_protected (field_name)
      SELECT LOWER(TRIM(s))
      FROM unnest(string_to_array(COALESCE(p_ProtectedFieldNames, ''), ',')) AS s
      WHERE TRIM(s) <> '';
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS _del_ext_entities (entity_id UUID);
  TRUNCATE _del_ext_entities;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = '__mj' AND table_name = 'vwEntities' AND column_name = 'ExternalDataSourceID'
  ) THEN
    INSERT INTO _del_ext_entities
      SELECT e."ID" FROM __mj."vwEntities" e WHERE e."ExternalDataSourceID" IS NOT NULL;
  END IF;

  -- The fields of declared columns stay until CodeGen has finished removing the column and clears
  -- the declaration from their record, whatever the view has.
  -- Text that is not JSON holds no record. Whether it is can only be learned by trying the cast.
  FOR v_field IN SELECT ef."ID", ef."Configuration" FROM __mj."EntityField" ef WHERE ef."Configuration" LIKE '%"DeclaredColumn"%' LOOP
    BEGIN
      IF json_typeof(v_field."Configuration"::json #> '{DeclaredColumn,Declaration}') = 'object' THEN
        v_declared := v_declared || v_field."ID";
      ELSIF json_typeof(v_field."Configuration"::json #> '{DeclaredColumn,Sources}') = 'array' THEN
        v_copied := v_copied || v_field."ID";
      END IF;
    EXCEPTION
      WHEN invalid_text_representation THEN
        NULL;
      WHEN untranslatable_character THEN
        -- JSON with an escaped NUL in it, which PostgreSQL cannot look into. It may hold a declaration, so it counts as one.
        v_declared := v_declared || v_field."ID";
    END;
  END LOOP;

  -- metadata-side fields for in-scope, non-virtual entities
  CREATE TEMP TABLE IF NOT EXISTS _del_ef (field_id UUID, entity_id UUID, entity_name TEXT, field_name TEXT, is_virtual BOOLEAN, is_computed BOOLEAN);
  TRUNCATE _del_ef;
  INSERT INTO _del_ef (field_id, entity_id, entity_name, field_name, is_virtual, is_computed)
  SELECT ef."ID", ef."EntityID", ef."Entity"::text, ef."Name"::text, COALESCE(ef."IsVirtual", FALSE), COALESCE(ef."IsComputed", FALSE)
  FROM __mj."vwEntityFields" ef
  INNER JOIN __mj."vwEntities" e ON ef."EntityID" = e."ID"
  LEFT JOIN __mj."fnParseRoutineListParam"(p_ExcludedSchemaNames) AS ex(v)
    ON CASE
         WHEN POSITION('%' IN ex.v) > 0
           THEN e."SchemaName"::text ILIKE REPLACE(REPLACE(ex.v, E'\\', E'\\\\'), '_', E'\\_') ESCAPE E'\\'
         ELSE LOWER(e."SchemaName"::text) = LOWER(ex.v)
       END
  WHERE e."VirtualEntity" = FALSE
    AND ef."EntityID" NOT IN (SELECT entity_id FROM _del_ext_entities) -- exclude external-data-source entities (see note above)
    AND ex.v IS NULL
    AND LOWER(TRIM(ef."Name"::text)) NOT IN (SELECT pr.field_name FROM _del_protected pr) -- see _del_protected
    AND (NOT v_has_include OR e."SchemaName"::text IN (SELECT i.schema_name FROM _del_included i))
    AND (NOT v_is_scoped OR ef."EntityID" IN (SELECT s.entity_id FROM _del_scope s))
    AND ef."ID" <> ALL (v_declared);
  -- [Large Schema Series] ANALYZE so the planner has real cardinalities for the
  -- orphan join below. Without stats it estimates rows=1 and nested-loops.
  ANALYZE _del_ef;

  -- actual columns present in the database: view-first introspection columns PLUS a catalog-backed
  -- base-table check limited to CodeGen-generated views (COALESCE(e."BaseViewGenerated", FALSE) = TRUE)
  -- so non-virtual (and stored computed) physical columns deliberately excluded from a CodeGen-generated
  -- BaseView (baseViewExcludedFields) are NEVER deleted — even when called without p_ProtectedFieldNames
  -- (e.g. from R__RefreshMetadata.pg-only.sql). App-owned custom views (BaseViewGenerated = FALSE) that
  -- deliberately omit a physical column still cleanly prune that omitted column, and view-only virtual
  -- fields removed from BaseView or physical columns dropped from BaseTable are still pruned.
  CREATE TEMP TABLE IF NOT EXISTS _del_actual (entity_id UUID, field_name TEXT, from_base_table_only BOOLEAN);
  TRUNCATE _del_actual;
  INSERT INTO _del_actual (entity_id, field_name, from_base_table_only)
  SELECT sq."EntityID", sq."FieldName"::text, FALSE
  FROM __mj."vwSQLColumnsAndEntityFields" sq
  WHERE (NOT v_is_scoped OR sq."EntityID" IN (SELECT s.entity_id FROM _del_scope s))
  UNION ALL
  SELECT e."ID", bt_a.attname::text, TRUE
  FROM __mj."Entity" e
  INNER JOIN pg_catalog.pg_namespace ns ON ns.nspname = e."SchemaName"::text
  INNER JOIN pg_catalog.pg_class bt
    ON bt.relnamespace = ns.oid
   AND bt.relname = e."BaseTable"::text
   AND bt.relkind IN ('r', 'p')
  INNER JOIN pg_catalog.pg_attribute bt_a
    ON bt_a.attrelid = bt.oid
   AND bt_a.attnum > 0
   AND NOT bt_a.attisdropped
  WHERE e."VirtualEntity" = FALSE
    AND COALESCE(e."BaseViewGenerated", FALSE) = TRUE
    AND (NOT v_is_scoped OR e."ID" IN (SELECT s.entity_id FROM _del_scope s));
  -- [Large Schema Series] _del_actual is a single materialization of the heavy
  -- function-based introspection view; ANALYZE it before the orphan join so the
  -- anti-join below hash-joins instead of re-scanning the catalog per row.
  ANALYZE _del_actual;

  -- orphans: metadata field with no matching DB column (preserving physical/stored-computed columns
  -- that still exist on BaseTable even when absent from BaseView)
  CREATE TEMP TABLE IF NOT EXISTS _del_deleted (field_id UUID, entity_id UUID, entity_name TEXT, field_name TEXT);
  TRUNCATE _del_deleted;
  INSERT INTO _del_deleted (field_id, entity_id, entity_name, field_name)
  SELECT ef.field_id, ef.entity_id, ef.entity_name, ef.field_name
  FROM _del_ef ef
  WHERE NOT EXISTS (
    SELECT 1 FROM _del_actual actual
    WHERE actual.entity_id = ef.entity_id
      AND actual.field_name = ef.field_name
      AND (NOT actual.from_base_table_only OR ef.is_virtual = FALSE OR ef.is_computed = TRUE)
  );

  UPDATE __mj."Entity" ent SET "__mj_UpdatedAt" = now()
  WHERE ent."ID" IN (SELECT DISTINCT d.entity_id FROM _del_deleted d);

  DELETE FROM __mj."EntityFieldValue" efv
  WHERE efv."EntityFieldID" IN (SELECT d.field_id FROM _del_deleted d);

  DELETE FROM __mj."EntityField" delf
  WHERE delf."ID" IN (SELECT d.field_id FROM _del_deleted d);

  -- Force inline detoasting via || '' so TOAST pointers are eagerly resolved into
  -- the tuplestore before TRUNCATE wipes _del_deleted's pg_toast relation.
  RETURN QUERY
  SELECT d.field_id, d.entity_id, (d.entity_name || '')::text, (d.field_name || '')::text FROM _del_deleted d;

  -- TRUNCATE, never DROP: frees the storage while keeping each relation's OID
  -- stable so the plans cached above survive the next call on this connection.
  TRUNCATE _del_deleted;
  TRUNCATE _del_actual;
  TRUNCATE _del_ef;
  TRUNCATE _del_ext_entities;
  TRUNCATE _del_protected;
  TRUNCATE _del_scope;
  TRUNCATE _del_included;
END;
$func$;

-- ----------------------------------------------------------------------------
-- 6. spSetDefaultColumnWidthWhereNeeded
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS __mj."spSetDefaultColumnWidthWhereNeeded"(TEXT);
DROP FUNCTION IF EXISTS __mj."spSetDefaultColumnWidthWhereNeeded"(TEXT, TEXT);
CREATE OR REPLACE FUNCTION __mj."spSetDefaultColumnWidthWhereNeeded"(
  p_ExcludedSchemaNames TEXT,
  p_IncludedSchemaNames TEXT DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql AS $func$
BEGIN
  UPDATE __mj."EntityField" ef SET
    "DefaultColumnWidth" =
      CASE ef."Type"
        WHEN 'int'            THEN 50
        WHEN 'datetimeoffset' THEN 100
        WHEN 'money'          THEN 100
        WHEN 'nchar'          THEN 75
        ELSE 150
      END,
    "__mj_UpdatedAt" = now()
  FROM __mj."Entity" e
  LEFT JOIN __mj."fnParseRoutineListParam"(p_ExcludedSchemaNames) AS ex(v)
    ON CASE
         WHEN POSITION('%' IN ex.v) > 0
           THEN e."SchemaName"::text ILIKE REPLACE(REPLACE(ex.v, E'\\', E'\\\\'), '_', E'\\_') ESCAPE E'\\'
         ELSE LOWER(e."SchemaName"::text) = LOWER(ex.v)
       END
  WHERE ef."EntityID" = e."ID"
    AND ef."DefaultColumnWidth" IS NULL
    AND ex.v IS NULL
    AND (
      COALESCE(p_IncludedSchemaNames, '') = ''
      OR e."SchemaName"::text IN (
        SELECT v FROM __mj."fnParseRoutineListParam"(p_IncludedSchemaNames) AS v
      )
    );
END;
$func$;

-- ----------------------------------------------------------------------------
-- 7. spUpdateSchemaInfoFromDatabase
--    (consumer caches the returned SchemaInfo rows)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS __mj."spUpdateSchemaInfoFromDatabase"(TEXT);
DROP FUNCTION IF EXISTS __mj."spUpdateSchemaInfoFromDatabase"(TEXT, TEXT);
CREATE OR REPLACE FUNCTION __mj."spUpdateSchemaInfoFromDatabase"(
  p_ExcludedSchemaNames TEXT DEFAULT NULL,
  p_IncludedSchemaNames TEXT DEFAULT NULL
)
RETURNS SETOF __mj."SchemaInfo"
LANGUAGE plpgsql AS $func$
DECLARE
  v_has_include BOOLEAN := FALSE;
BEGIN
  -- Create-once + TRUNCATE, never DROP + CREATE on a fixed name: see the
  -- temp-table lifecycle note in spUpdateExistingEntityFieldsFromSchema.
  CREATE TEMP TABLE IF NOT EXISTS _usi_excluded (schema_name TEXT);
  TRUNCATE _usi_excluded;
  INSERT INTO _usi_excluded (schema_name)
    SELECT v FROM __mj."fnParseRoutineListParam"(p_ExcludedSchemaNames) AS v;

  CREATE TEMP TABLE IF NOT EXISTS _usi_included (schema_name TEXT);
  TRUNCATE _usi_included;
  INSERT INTO _usi_included (schema_name)
    SELECT v FROM __mj."fnParseRoutineListParam"(p_IncludedSchemaNames) AS v;
  v_has_include := EXISTS (SELECT 1 FROM _usi_included);

  UPDATE __mj."SchemaInfo" si SET
    "Description" = ss."SchemaDescription",
    "__mj_UpdatedAt" = now()
  FROM __mj."vwSQLSchemas" ss
  WHERE si."SchemaName" = ss."SchemaName"
    AND (si."Description" IS NULL OR si."Description" <> COALESCE(ss."SchemaDescription", ''))
    AND NOT EXISTS (
      SELECT 1 FROM _usi_excluded x
      WHERE CASE
              WHEN POSITION('%' IN x.schema_name) > 0
                THEN ss."SchemaName"::text ILIKE REPLACE(REPLACE(x.schema_name, E'\\', E'\\\\'), '_', E'\\_') ESCAPE E'\\'
              ELSE LOWER(ss."SchemaName"::text) = LOWER(x.schema_name)
            END
    )
    AND (NOT v_has_include OR ss."SchemaName" IN (SELECT i.schema_name FROM _usi_included i));

  INSERT INTO __mj."SchemaInfo" ("SchemaName", "EntityIDMin", "EntityIDMax", "Comments", "Description")
  SELECT
    ss."SchemaName",
    1,
    999999999,
    'Auto-created by CodeGen. Please update EntityIDMin and EntityIDMax to appropriate values for this schema.',
    ss."SchemaDescription"
  FROM __mj."vwSQLSchemas" ss
  LEFT JOIN __mj."SchemaInfo" si ON ss."SchemaName" = si."SchemaName"
  WHERE si."ID" IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM _usi_excluded x
      WHERE CASE
              WHEN POSITION('%' IN x.schema_name) > 0
                THEN ss."SchemaName"::text ILIKE REPLACE(REPLACE(x.schema_name, E'\\', E'\\\\'), '_', E'\\_') ESCAPE E'\\'
              ELSE LOWER(ss."SchemaName"::text) = LOWER(x.schema_name)
            END
    )
    AND (NOT v_has_include OR ss."SchemaName" IN (SELECT i.schema_name FROM _usi_included i));

  -- Backfill the case-stable canonical schema name from the installed Open App record.
  -- SchemaInfo.SchemaName is the physical (lowercased) name on PG; the app record carries
  -- the canonical casing (manifest schema.name). Case-insensitive join; only fills NULLs.
  -- Mirrors the SQL Server proc in migration V202606301331 — keep the two in sync.
  UPDATE __mj."SchemaInfo" si SET
    "CanonicalSchemaName" = app."SchemaName",
    "__mj_UpdatedAt" = now()
  FROM __mj."OpenApp" app
  WHERE LOWER(si."SchemaName") = LOWER(app."SchemaName")
    AND si."CanonicalSchemaName" IS NULL
    AND app."SchemaName" IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM _usi_excluded x
      WHERE CASE
              WHEN POSITION('%' IN x.schema_name) > 0
                THEN si."SchemaName"::text ILIKE REPLACE(REPLACE(x.schema_name, E'\\', E'\\\\'), '_', E'\\_') ESCAPE E'\\'
              ELSE LOWER(si."SchemaName"::text) = LOWER(x.schema_name)
            END
    )
    AND (NOT v_has_include OR si."SchemaName" IN (SELECT i.schema_name FROM _usi_included i));

  RETURN QUERY
  SELECT si.*
  FROM __mj."SchemaInfo" si
  INNER JOIN __mj."vwSQLSchemas" ss ON si."SchemaName" = ss."SchemaName"
  WHERE NOT EXISTS (
      SELECT 1 FROM _usi_excluded x
      WHERE CASE
              WHEN POSITION('%' IN x.schema_name) > 0
                THEN ss."SchemaName"::text ILIKE REPLACE(REPLACE(x.schema_name, E'\\', E'\\\\'), '_', E'\\_') ESCAPE E'\\'
              ELSE LOWER(ss."SchemaName"::text) = LOWER(x.schema_name)
            END
    )
    AND (NOT v_has_include OR ss."SchemaName" IN (SELECT i.schema_name FROM _usi_included i));

  -- TRUNCATE, never DROP — the relation OIDs must stay stable for the cached plans.
  TRUNCATE _usi_excluded;
  TRUNCATE _usi_included;
END;
$func$;

-- ----------------------------------------------------------------------------
-- 8. Fix spUpdateEntityFieldRelatedEntityNameFieldMap
--    The previous PG port had a one-parameter signature and a body that
--    referenced an undefined p_EntityFieldID — it could never match CodeGen's
--    two-argument call nor run. Drop it and create the faithful port.
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS __mj."spUpdateEntityFieldRelatedEntityNameFieldMap"(CHARACTER VARYING);
DROP FUNCTION IF EXISTS __mj."spUpdateEntityFieldRelatedEntityNameFieldMap"(UUID, CHARACTER VARYING);
CREATE OR REPLACE FUNCTION __mj."spUpdateEntityFieldRelatedEntityNameFieldMap"(
  p_EntityFieldID UUID,
  p_RelatedEntityNameFieldMap VARCHAR
)
RETURNS void
LANGUAGE plpgsql AS $func$
BEGIN
  UPDATE __mj."EntityField"
  SET "RelatedEntityNameFieldMap" = p_RelatedEntityNameFieldMap
  WHERE "ID" = p_EntityFieldID;
END;
$func$;

-- ----------------------------------------------------------------------------
-- spGetPrimaryKeyForTable — PG port of the SQL Server proc used by
-- ManageMetadataBase.shouldCreateNewEntity to confirm a new table has a PK
-- before creating an Entity for it. Self-ensured here (rather than relying on
-- a migration having run) so a fresh PG database always has it available;
-- without it, every new entity fails validation with
-- "function __mj.spGetPrimaryKeyForTable(unknown, unknown) does not exist".
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS __mj."spGetPrimaryKeyForTable"(VARCHAR, VARCHAR);
CREATE OR REPLACE FUNCTION __mj."spGetPrimaryKeyForTable"(
    p_TableName  VARCHAR(255),
    p_SchemaName VARCHAR(255)
)
RETURNS TABLE(
    "SchemaName"  VARCHAR,
    "TableName"   VARCHAR,
    "ColumnName"  VARCHAR,
    "DataType"    VARCHAR,
    "max_length"  INTEGER,
    "precision"   INTEGER,
    "scale"       INTEGER,
    "is_nullable" BOOLEAN
) AS
$spgetpk$
BEGIN
    RETURN QUERY
    WITH RECURSIVE domain_chain AS (
        SELECT
            t.oid AS orig_oid,
            t.oid AS cur_oid,
            t.typname AS cur_typname,
            t.typtype AS cur_typtype,
            t.typbasetype AS next_oid,
            t.typtypmod AS eff_typmod
        FROM pg_catalog.pg_type t
        UNION ALL
        SELECT
            dc.orig_oid,
            parent.oid AS cur_oid,
            parent.typname AS cur_typname,
            parent.typtype AS cur_typtype,
            parent.typbasetype AS next_oid,
            COALESCE(NULLIF(dc.eff_typmod, -1), parent.typtypmod) AS eff_typmod
        FROM domain_chain dc
        JOIN pg_catalog.pg_type parent ON parent.oid = dc.next_oid
        WHERE dc.cur_typtype = 'd'
          AND dc.next_oid <> 0
    ),
    resolved_types AS (
        SELECT
            orig_oid,
            cur_typname AS base_typname,
            eff_typmod AS domain_typmod
        FROM domain_chain
        WHERE cur_typtype <> 'd' OR next_oid = 0
    )
    SELECT
        n.nspname::VARCHAR                         AS "SchemaName",
        c.relname::VARCHAR                         AS "TableName",
        a.attname::VARCHAR                         AS "ColumnName",
        rt.base_typname::VARCHAR                   AS "DataType",
        CASE
            WHEN rt.base_typname IN ('varchar', 'bpchar', 'char')
                THEN CASE WHEN tm.eff_typmod = -1 THEN -1 ELSE tm.eff_typmod - 4 END
            WHEN rt.base_typname = 'text' THEN -1
            ELSE a.attlen::integer
        END                                        AS "max_length",
        CASE
            WHEN rt.base_typname = 'numeric' AND tm.eff_typmod <> -1
                THEN ((tm.eff_typmod - 4) >> 16) & 65535
            ELSE 0
        END                                        AS "precision",
        CASE
            WHEN rt.base_typname = 'numeric' AND tm.eff_typmod <> -1
                THEN CASE WHEN ((tm.eff_typmod - 4) & 2047) >= 1024
                    THEN ((tm.eff_typmod - 4) & 2047) - 2048
                    ELSE (tm.eff_typmod - 4) & 2047
                END
            ELSE 0
        END                                        AS "scale",
        (NOT a.attnotnull)                         AS "is_nullable"
    FROM
        pg_catalog.pg_index     i
    INNER JOIN pg_catalog.pg_class     c  ON c.oid = i.indrelid
    INNER JOIN pg_catalog.pg_namespace n  ON n.oid = c.relnamespace
    CROSS JOIN LATERAL unnest(i.indkey) AS cols(col_num)
    INNER JOIN pg_catalog.pg_attribute a
        ON a.attrelid = c.oid AND a.attnum = cols.col_num
    INNER JOIN resolved_types rt ON rt.orig_oid = a.atttypid
    CROSS JOIN LATERAL (
        SELECT COALESCE(NULLIF(a.atttypmod, -1), rt.domain_typmod) AS eff_typmod
    ) tm
    WHERE
        i.indisprimary = true
        AND c.relname = p_TableName
        AND n.nspname = p_SchemaName
        AND a.attnum > 0
        AND NOT a.attisdropped;
END;
$spgetpk$ LANGUAGE plpgsql;

-- ----------------------------------------------------------------------------
-- 9. spRecompileAllViews — the PostgreSQL counterpart of the SQL Server proc
--    R__RefreshMetadata calls first.
--
-- WHAT SQL SERVER DOES AND WHY PG CANNOT. SQL Server caches a view's column
-- list at create time and sp_refreshview re-resolves it in place, so
-- spRecompileAllViews can walk the catalog in dependency order and heal
-- every stale SELECT * view without knowing any view's source. PostgreSQL
-- freezes a view's targetlist at creation too, but has NO in-place refresh:
-- CREATE OR REPLACE VIEW may only APPEND columns and must keep the existing
-- ones identical, and pg_get_viewdef returns the already-expanded
-- definition — so replaying it re-freezes exactly the same stale list. The
-- only repair is DROP + CREATE from the ORIGINAL source, which lives in
-- CodeGen, not in the database.
--
-- SO THIS FUNCTION DETECTS, AND SAYS SO. The harm CodeGen's SQL Server side
-- prevents is not "a view is stale" — it is that a stale view is SILENT until
-- something reads it and fails with column "X" does not exist, taking
-- BaseEngine loads and mj sync push down with it. On the migrate-only
-- deploy path (mj migrate with no mj codegen) nothing on PostgreSQL said
-- anything at all. This reports every base view whose column list has drifted
-- from its base table, RAISEs a WARNING per view so a migrate log carries it,
-- and returns the rows so a caller can act.
--
-- THE REPAIR IS mj codegen (or mj codegen with forceRegeneration for a
-- broad drift): CodeGen holds each view's source and regenerates it.
--
-- Scope/parameters mirror the other R__RefreshMetadata routines: exclude
-- always wins, a NULL/empty include list means every remaining schema.
-- Virtual entities are skipped (no physical base table to compare against).
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS __mj."spRecompileAllViews"();
DROP FUNCTION IF EXISTS __mj."spRecompileAllViews"(TEXT);
DROP FUNCTION IF EXISTS __mj."spRecompileAllViews"(TEXT, TEXT);
CREATE OR REPLACE FUNCTION __mj."spRecompileAllViews"(
  p_ExcludedSchemaNames TEXT DEFAULT 'sys,information_schema',
  p_IncludedSchemaNames TEXT DEFAULT NULL
)
RETURNS TABLE(
  "SchemaName" TEXT,
  "ViewName" TEXT,
  "EntityName" TEXT,
  "MissingColumns" TEXT
)
LANGUAGE plpgsql AS $rav$
DECLARE
  v_has_include BOOLEAN := FALSE;
  v_row RECORD;
BEGIN
  -- Create-once + TRUNCATE, never DROP + CREATE on a fixed name: see the
  -- temp-table lifecycle note in spUpdateExistingEntityFieldsFromSchema.
  CREATE TEMP TABLE IF NOT EXISTS _rav_included (schema_name TEXT);
  TRUNCATE _rav_included;
  INSERT INTO _rav_included (schema_name)
    SELECT v FROM __mj."fnParseRoutineListParam"(p_IncludedSchemaNames) AS v;
  v_has_include := EXISTS (SELECT 1 FROM _rav_included);

  CREATE TEMP TABLE IF NOT EXISTS _rav_drift (schema_name TEXT, view_name TEXT, entity_name TEXT, missing_columns TEXT);
  TRUNCATE _rav_drift;
  INSERT INTO _rav_drift (schema_name, view_name, entity_name, missing_columns)
  WITH scoped AS (
    SELECT
      e."ID"          AS entity_id,
      e."Name"::text  AS entity_name,
      e."SchemaName"::text AS schema_name,
      e."BaseTable"::text  AS base_table,
      e."BaseView"::text   AS base_view
    FROM __mj."vwEntities" e
    LEFT JOIN __mj."fnParseRoutineListParam"(p_ExcludedSchemaNames) AS ex(v)
      ON CASE
           WHEN POSITION('%' IN ex.v) > 0
             THEN e."SchemaName"::text ILIKE REPLACE(REPLACE(ex.v, E'\\', E'\\\\'), '_', E'\\_') ESCAPE E'\\'
           ELSE LOWER(e."SchemaName"::text) = LOWER(ex.v)
         END
    WHERE e."VirtualEntity" = FALSE
      AND ex.v IS NULL
      AND COALESCE(e."BaseView", '') <> ''
      AND (NOT v_has_include OR e."SchemaName"::text IN (SELECT i.schema_name FROM _rav_included i))
  ),
  resolved AS (
    SELECT
      sc.*,
      bt.oid AS base_table_oid,
      vw.oid AS view_oid
    FROM scoped sc
    JOIN pg_catalog.pg_namespace ns ON ns.nspname = sc.schema_name
    JOIN pg_catalog.pg_class bt ON bt.relnamespace = ns.oid AND bt.relname = sc.base_table AND bt.relkind IN ('r', 'p', 'f')
    JOIN pg_catalog.pg_class vw ON vw.relnamespace = ns.oid AND vw.relname = sc.base_view AND vw.relkind IN ('v', 'm')
  )
  SELECT
    r.schema_name,
    r.base_view AS view_name,
    r.entity_name,
    string_agg(bt_a.attname::text, ', ' ORDER BY bt_a.attnum) AS missing_columns
  FROM resolved r
  JOIN pg_catalog.pg_attribute bt_a
    ON bt_a.attrelid = r.base_table_oid AND bt_a.attnum > 0 AND NOT bt_a.attisdropped
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute v_a
    WHERE v_a.attrelid = r.view_oid AND v_a.attnum > 0 AND NOT v_a.attisdropped
      AND v_a.attname = bt_a.attname
  )
  GROUP BY r.schema_name, r.base_view, r.entity_name;

  FOR v_row IN SELECT * FROM _rav_drift ORDER BY schema_name, view_name LOOP
    RAISE WARNING 'spRecompileAllViews: base view %.% (entity %) is missing base-table column(s): %. PostgreSQL cannot refresh a view in place, so run mj codegen to regenerate it from source.',
      v_row.schema_name, v_row.view_name, v_row.entity_name, v_row.missing_columns;
  END LOOP;

  -- Force inline detoasting via || '' so TOAST pointers are eagerly resolved into
  -- the tuplestore before TRUNCATE wipes _rav_drift's pg_toast relation.
  RETURN QUERY
  SELECT (d.schema_name || '')::text, (d.view_name || '')::text, (d.entity_name || '')::text, (d.missing_columns || '')::text
  FROM _rav_drift d
  ORDER BY d.schema_name, d.view_name;

  TRUNCATE _rav_drift;
  TRUNCATE _rav_included;
END;
$rav$;
-- <<< END GENERATED: CodeGen metadata support objects

-- ----------------------------------------------------------------------------
-- 1b. Put the saved grants back (see section 0)
--
-- Only objects with a new OID are touched, so a view or function section 1 did not recreate
-- keeps its ACL exactly as it is. For a new function the PUBLIC EXECUTE that PostgreSQL gives
-- every new function is revoked first; the saved ACL grants it again if the old one had it.
-- ----------------------------------------------------------------------------
DO $restore_acl$
DECLARE
  v_obj RECORD;
  v_entry RECORD;
  v_exact BOOLEAN;
BEGIN
  FOR v_obj IN
    SELECT 'view'::text AS kind, c.oid AS obj_oid, c.relname::text AS name, ''::text AS args,
           format('TABLE %I.%I', '__mj', c.relname) AS target, c.relowner AS owner
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = '__mj' AND c.relkind = 'v'
    UNION ALL
    SELECT 'function', p.oid, p.proname::text, pg_get_function_identity_arguments(p.oid),
           'FUNCTION ' || p.oid::regprocedure::text, p.proowner
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = '__mj'
  LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM "_mj_saved_acl" s WHERE s.obj_oid = v_obj.obj_oid);
    -- The source is the saved object with the same name and arguments when there is one, else
    -- every saved object with the same name. Nothing to do when no source had a non-default ACL.
    v_exact := EXISTS (SELECT 1 FROM "_mj_saved_acl" s
                        WHERE s.kind = v_obj.kind AND s.name = v_obj.name AND s.args = v_obj.args);
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM "_mj_saved_acl" s
                               WHERE s.kind = v_obj.kind AND s.name = v_obj.name AND s.acl IS NOT NULL
                                 AND (NOT v_exact OR s.args = v_obj.args));
    IF v_obj.kind = 'function' THEN
      EXECUTE format('REVOKE EXECUTE ON %s FROM PUBLIC', v_obj.target);
    END IF;
    FOR v_entry IN
      SELECT DISTINCT a.grantee, a.privilege_type, a.is_grantable
        FROM "_mj_saved_acl" s, aclexplode(s.acl) a
       WHERE s.kind = v_obj.kind AND s.name = v_obj.name AND s.acl IS NOT NULL
         AND (NOT v_exact OR s.args = v_obj.args)
         AND a.grantee <> v_obj.owner
    LOOP
      EXECUTE format('GRANT %s ON %s TO %s%s', v_entry.privilege_type, v_obj.target,
                     CASE WHEN v_entry.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(v_entry.grantee)) END,
                     CASE WHEN v_entry.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END);
    END LOOP;
  END LOOP;
END
$restore_acl$;
DROP TABLE pg_temp."_mj_saved_acl";

-- ----------------------------------------------------------------------------
-- 2. Stale base views
--
-- SQL Server's R__RefreshMetadata opens with spRecompileAllViews, which heals every view whose
-- cached column list went stale when a migration altered a base table. PostgreSQL has no
-- in-place refresh: a view's targetlist is frozen at creation, CREATE OR REPLACE VIEW may only
-- append columns, and pg_get_viewdef hands back the already-expanded definition — so the only
-- repair is DROP + CREATE from the ORIGINAL source, which lives in CodeGen rather than in the
-- database. The PostgreSQL spRecompileAllViews therefore compares every entity base view against
-- its base table and RAISEs a WARNING naming each drifted view and the columns it is missing, so
-- the condition lands in the migrate log at the point it is introduced. The repair it names is
-- `mj codegen`. Non-fatal: a database with no drifted view warns nothing.
--
-- It runs before the field sync below, as on SQL Server: the sync deletes and renumbers fields
-- from the views, so a drifted view should be named first.
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  PERFORM __mj."spRecompileAllViews"('sys,information_schema,staging'::text);
END $$;

-- ----------------------------------------------------------------------------
-- 3. Schema-to-metadata sync — the SQL Server R__ sequence
--
-- spDeleteUnneededEntityFields runs before the field sync, as on SQL Server, so an orphaned row
-- (a column the base view no longer has; every read of the view would fail on it) is gone before
-- the sync renumbers the entity. spUpdateExistingEntityFieldsFromSchema then rewrites Sequence,
-- Type/Length/Precision/Scale, AllowsNull, DefaultValue, IsVirtual, IsComputed, the primary/unique
-- flags and the foreign-key columns from the schema, exactly as `mj codegen` does on PostgreSQL.
-- Each routine changes only what differs, so a database with no drift is left as it is.
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  PERFORM __mj."spUpdateExistingEntitiesFromSchema"('sys,staging');
  PERFORM __mj."spUpdateSchemaInfoFromDatabase"('sys,staging');
  PERFORM __mj."spDeleteUnneededEntityFields"('sys,staging');
  PERFORM __mj."spUpdateExistingEntityFieldsFromSchema"('sys,staging');
  PERFORM __mj."spSetDefaultColumnWidthWhereNeeded"('sys,staging');
END $$;

-- ----------------------------------------------------------------------------
-- 4. Unique indexes: NULLs equal, as on SQL Server
--
-- Recreates 25 unique indexes and constraints with NULLS NOT DISTINCT (#5194). SQL Server
-- treats NULLs as equal in a unique index; PostgreSQL treats them as distinct unless told
-- otherwise, so each of these accepts duplicates on PostgreSQL that SQL Server refuses — for
-- example two Active Global form contributions for the same entity and key. Each one has a
-- nullable key column that its predicate does not exclude; the predicates are the same as on
-- SQL Server. They were converted before the converter emitted NULLS NOT DISTINCT
-- (SQLConverter ExpressionHelpers.ts). Names, columns and predicates are kept.
-- - An index already NULLS NOT DISTINCT is left alone.
-- - The name is matched case-insensitively: V202602171919 created UQ_OpenApp_Schema unquoted,
--   so a database installed before the v5.34 baseline has it as uq_openapp_schema. The index
--   is recreated under the name a fresh install has.
-- - The table is locked against writes (SHARE ROW EXCLUSIVE, held until this file commits)
--   before the duplicate check, so a row written during the migration cannot slip in between
--   the check and the new index.
-- - If the table already holds rows that the new index would refuse, the index is left as it
--   is and a WARNING names it and the number of duplicate keys. No row is changed or deleted:
--   which duplicate to keep is the owner's decision. The next migrate after they are resolved
--   rebuilds the index.
-- - If a foreign key depends on the index (a customer or Open App table can reference one of
--   these columns), the index is left as it is with a WARNING; dropping it would need the
--   foreign key dropped too, which is the owner's call.
-- - An index of any other shape than CREATE takes back unchanged (INCLUDE columns,
--   expressions, DESC or NULLS FIRST/LAST, a non-btree method, a non-default operator class or
--   collation, a deferrable constraint) is left alone with a WARNING, so nothing a customer
--   changed is lost.
-- WARNINGs go to the PostgreSQL server log (log_min_messages defaults to warning); `mj migrate`
-- does not print server messages. scripts/pg-migrate-only-invariants.sql lists every index
-- still left NULLS DISTINCT.
-- NULLS NOT DISTINCT needs PostgreSQL 15 or later, as do the converter's own counterparts
-- (for example V202612041000).
--
-- It lives here rather than in a versioned migration so that an index it has to skip is tried
-- again on every migrate, and is rebuilt as soon as its duplicates or foreign key are gone. An
-- index that is already NULLS NOT DISTINCT is skipped before any lock, so once all 25 are done
-- this section only reads the catalog.
-- ----------------------------------------------------------------------------
DO $unique_nulls_not_distinct$
DECLARE
  v_name TEXT;
  v_actual_name TEXT;
  v_index_oid OID;
  v_table TEXT;
  v_cols TEXT;
  v_predicate TEXT;
  v_nulls_not_distinct BOOLEAN;
  v_plain_shape BOOLEAN;
  v_constraint TEXT;
  v_duplicate_keys BIGINT;
BEGIN
  FOREACH v_name IN ARRAY ARRAY[
    'IX_AIAgentDataSource_AgentID_Name_Destination',
    'IX_DashboardUserPreference_App_Default',
    'IX_DashboardUserPreference_App_User',
    'UQ_AIAgentPrompt_Agent_Prompt_Config',
    'UQ_AIPromptModel_Prompt_Model_Vendor_ConfigID',
    'UQ_APIApplicationScope',
    'UQ_APIKeyScope',
    'UQ_APIScope_ParentName',
    'UQ_ActionContext_ActionID_ContextTypeID',
    'UQ_Action_Name_CategoryID_ParentID',
    'UQ_ApplicationSetting_ApplicationID_Name',
    'UQ_CalendarSyncState_Calendar',
    'UQ_DashboardCategoryLink_Dashboard_User_Category',
    'UQ_EntityFormContribution_Key',
    'UQ_EntityFormContribution_RelatedClaim',
    'UQ_FeatureValueCache_PromptScoped',
    'UQ_FeatureValueCache_Scoped',
    'UQ_FormChromeRule_Contribution',
    'UQ_FormChromeRule_Relationship',
    'UQ_MCPServerConnection_CompanyName',
    'UQ_OpenApp_Schema',
    'UQ_RubricVersion_Number',
    'UQ_SchemaInfo_EntityNamePrefixSuffix',
    'UQ_VideoArchetype_CompanyID_Name',
    'UX_ComponentLibrary_Name_Version'
  ] LOOP
    -- SELECT INTO with no row sets every target to NULL, so nothing carries over between names.
    SELECT i.indexrelid,
           c.relname,
           format('%I.%I', tn.nspname, tc.relname),
           (SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY k.ord)
              FROM unnest(i.indkey) WITH ORDINALITY k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum),
           pg_get_expr(i.indpred, i.indrelid),
           i.indnullsnotdistinct,
           -- Only a shape that CREATE below rebuilds exactly: plain key columns, ascending btree,
           -- default operator classes and collations, not deferrable.
           (i.indnatts = i.indnkeyatts
            AND i.indexprs IS NULL
            AND NOT (0 = ANY (i.indkey::int2[]))
            AND (SELECT am.amname FROM pg_am am WHERE am.oid = c.relam) = 'btree'
            AND NOT EXISTS (SELECT 1 FROM unnest(i.indoption::int2[]) o(opt) WHERE o.opt <> 0)
            AND NOT EXISTS (SELECT 1 FROM unnest(i.indclass::oid[]) oc(opc)
                              JOIN pg_opclass op ON op.oid = oc.opc WHERE NOT op.opcdefault)
            AND NOT EXISTS (SELECT 1 FROM unnest(i.indcollation::oid[], i.indkey::int2[]) x(coll, attnum)
                              JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = x.attnum
                             WHERE x.coll <> 0 AND x.coll <> a.attcollation)
            AND NOT EXISTS (SELECT 1 FROM pg_constraint con WHERE con.conindid = i.indexrelid AND con.condeferrable))
      INTO v_index_oid, v_actual_name, v_table, v_cols, v_predicate, v_nulls_not_distinct, v_plain_shape
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_class tc ON tc.oid = i.indrelid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
     WHERE n.nspname = '__mj' AND lower(c.relname) = lower(v_name) AND i.indisunique
     ORDER BY (c.relname = v_name) DESC
     LIMIT 1;

    IF v_index_oid IS NULL THEN
      RAISE NOTICE 'Unique index % not found; skipped.', v_name;
      CONTINUE;
    END IF;
    IF v_nulls_not_distinct THEN
      CONTINUE;
    END IF;
    IF NOT v_plain_shape THEN
      RAISE WARNING 'Unique index % has a shape this migration does not rebuild (INCLUDE columns, expressions, sort options, a non-default operator class or collation, or a deferrable constraint); left NULLS DISTINCT. Recreate it by hand with NULLS NOT DISTINCT.', v_actual_name;
      CONTINUE;
    END IF;

    EXECUTE format('LOCK TABLE %s IN SHARE ROW EXCLUSIVE MODE', v_table);
    -- GROUP BY puts NULLs in one group, which is exactly what NULLS NOT DISTINCT will enforce.
    EXECUTE format('SELECT count(*) FROM (SELECT 1 FROM %s%s GROUP BY %s HAVING count(*) > 1) d',
                   v_table, CASE WHEN v_predicate IS NULL THEN '' ELSE ' WHERE ' || v_predicate END, v_cols)
       INTO v_duplicate_keys;
    IF v_duplicate_keys > 0 THEN
      RAISE WARNING 'Unique index % on % left NULLS DISTINCT: % key(s) of (%) already have more than one row. Resolve them, then recreate the index with NULLS NOT DISTINCT.',
                    v_actual_name, v_table, v_duplicate_keys, v_cols;
      CONTINUE;
    END IF;

    SELECT con.conname INTO v_constraint
      FROM pg_constraint con WHERE con.conindid = v_index_oid AND con.contype = 'u';
    BEGIN
      IF v_constraint IS NOT NULL THEN
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', v_table, v_constraint);
        EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I UNIQUE NULLS NOT DISTINCT (%s)', v_table, v_name, v_cols);
      ELSE
        EXECUTE format('DROP INDEX %I.%I', '__mj', v_actual_name);
        EXECUTE format('CREATE UNIQUE INDEX %I ON %s (%s) NULLS NOT DISTINCT%s',
                       v_name, v_table, v_cols, CASE WHEN v_predicate IS NULL THEN '' ELSE ' WHERE ' || v_predicate END);
      END IF;
    EXCEPTION WHEN dependent_objects_still_exist THEN
      -- The drop is rolled back with this block, so the original index stays in place.
      RAISE WARNING 'Unique index % on % left NULLS DISTINCT: a foreign key depends on it (%). Recreate it with NULLS NOT DISTINCT together with that foreign key.',
                    v_actual_name, v_table, SQLERRM;
      CONTINUE;
    END;
    RAISE NOTICE 'Unique index % on % now treats NULLs as equal.', v_name, v_table;
  END LOOP;
END
$unique_nulls_not_distinct$;
