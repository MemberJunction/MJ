-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612022136__v6.3.x__RowLevelSecurityFilter_Enforcement_Columns.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

ALTER TABLE __mj."RowLevelSecurityFilter"
  ADD COLUMN "EnforcementAnalysis" TEXT NULL,
  ADD COLUMN "EnforcementLayer" VARCHAR(20) NULL,
  ADD COLUMN "EnforcementAnalyzedAt" TIMESTAMPTZ NULL
 /* ============================================================================ */ /* v6.3.x — RowLevelSecurityFilter enforcement classification columns (Wave 2b) */ /* Adds deterministic SQL-parser classification metadata to */ /* __mj.RowLevelSecurityFilter so MemberJunction can record, per platform, */ /* whether each row-level security filter is enforceable natively in the */ /* database ('Native'), via a generated view wrapper ('View'), or only in the */ /* application layer ('Application'). */ /* ============================================================================ */;

ALTER TABLE __mj."RowLevelSecurityFilter"
  ADD CONSTRAINT "CK_RowLevelSecurityFilter_EnforcementLayer" CHECK ("EnforcementLayer" IN ('Native', 'View', 'Application'));

COMMENT ON COLUMN __mj."RowLevelSecurityFilter"."EnforcementAnalysis" IS 'JSON document (IRowLevelSecurityEnforcementAnalysis) recording per-platform classification results from the deterministic SQL parser: enforcement layer, reasons, referenced objects and columns, tokens, required indexes, and classifier version.';

COMMENT ON COLUMN __mj."RowLevelSecurityFilter"."EnforcementLayer" IS 'Effective enforcement layer for this install platform: Native (database-level RLS predicate/policy), View (CodeGen view wrapper), or Application (application-layer only, shown with a warning in UI).';

COMMENT ON COLUMN __mj."RowLevelSecurityFilter"."EnforcementAnalyzedAt" IS 'UTC timestamp when the deterministic RLS filter classifier last analyzed this filter.';

-- Harden vwUserHeldAuthorizations with security_invoker/security_barrier so native RLS policies
-- referencing it (e.g. Model Predictions View Gate) evaluate under the caller's session identity.
ALTER VIEW __mj."vwUserHeldAuthorizations" SET (security_invoker = true, security_barrier = true);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bbd41256-6e6e-438f-85ba-6c6ad465562c' OR ("EntityID" = 'F7238F34-2837-EF11-86D4-6045BDEE16E6' AND "Name" = 'EnforcementAnalysis')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bbd41256-6e6e-438f-85ba-6c6ad465562c', 'F7238F34-2837-EF11-86D4-6045BDEE16E6' /* Entity: MJ: Row Level Security Filters */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'F7238F34-2837-EF11-86D4-6045BDEE16E6'), 'EnforcementAnalysis', 'Enforcement Analysis', 'JSON document (IRowLevelSecurityEnforcementAnalysis) recording per-platform classification results from the deterministic SQL parser: enforcement layer, reasons, referenced objects and columns, tokens, required indexes, and classifier version.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '24af5df2-9d69-439e-b652-b6599aa3c7fe' OR ("EntityID" = 'F7238F34-2837-EF11-86D4-6045BDEE16E6' AND "Name" = 'EnforcementLayer')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('24af5df2-9d69-439e-b652-b6599aa3c7fe', 'F7238F34-2837-EF11-86D4-6045BDEE16E6' /* Entity: MJ: Row Level Security Filters */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'F7238F34-2837-EF11-86D4-6045BDEE16E6'), 'EnforcementLayer', 'Enforcement Layer', 'Effective enforcement layer for this install platform: Native (database-level RLS predicate/policy), View (CodeGen view wrapper), or Application (application-layer only, shown with a warning in UI).', 'nvarchar', 40, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2b4388b7-19d8-4175-9f82-84fbb9b66faa' OR ("EntityID" = 'F7238F34-2837-EF11-86D4-6045BDEE16E6' AND "Name" = 'EnforcementAnalyzedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2b4388b7-19d8-4175-9f82-84fbb9b66faa', 'F7238F34-2837-EF11-86D4-6045BDEE16E6' /* Entity: MJ: Row Level Security Filters */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'F7238F34-2837-EF11-86D4-6045BDEE16E6'), 'EnforcementAnalyzedAt', 'Enforcement Analyzed At', 'UTC timestamp when the deterministic RLS filter classifier last analyzed this filter.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync 3 entity field value row(s) for entity field ID 24AF5DF2-9D69-439E-B652-B6599AA3C7FE */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '8a1ea118-a9d1-4f87-a6d0-6878df0af18d',
    '24AF5DF2-9D69-439E-B652-B6599AA3C7FE',
    1,
    'Application',
    'Application',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'ae41894d-88a3-43b6-af60-06d7162dcba0',
    '24AF5DF2-9D69-439E-B652-B6599AA3C7FE',
    2,
    'Native',
    'Native',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '0b1a0bda-de82-4213-ac95-e1d7dec8e171',
    '24AF5DF2-9D69-439E-B652-B6599AA3C7FE',
    3,
    'View',
    'View',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 24AF5DF2-9D69-439E-B652-B6599AA3C7FE */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '24AF5DF2-9D69-439E-B652-B6599AA3C7FE';

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Row Level Security Filters
-- Item: Index for Foreign Keys
-- ============================================================


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Row Level Security Filters
-- Item: vwRowLevelSecurityFilters
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Row Level Security Filters
-----               SCHEMA:      __mj
-----               BASE TABLE:  RowLevelSecurityFilter
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwRowLevelSecurityFilters"
AS
SELECT
    r.*
FROM
    "__mj"."RowLevelSecurityFilter" AS r
$vsql$;
  rec RECORD;
BEGIN
  EXECUTE vsql;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwRowLevelSecurityFilters'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwRowLevelSecurityFilters'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwRowLevelSecurityFilters" CASCADE;
  EXECUTE vsql;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
GRANT SELECT ON "__mj"."vwRowLevelSecurityFilters" TO "cdp_Integration";
GRANT SELECT ON "__mj"."vwRowLevelSecurityFilters" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwRowLevelSecurityFilters" TO "cdp_Developer";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Row Level Security Filters
-- Item: spCreateRowLevelSecurityFilter
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR RowLevelSecurityFilter
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateRowLevelSecurityFilter'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateRowLevelSecurityFilter"(
    p_id UUID DEFAULT NULL,
    p_name varchar(100) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_filtertext_clear boolean DEFAULT false,
    p_filtertext TEXT DEFAULT NULL,
    p_platformvariants_clear boolean DEFAULT false,
    p_platformvariants TEXT DEFAULT NULL,
    p_enforcementanalysis_clear boolean DEFAULT false,
    p_enforcementanalysis TEXT DEFAULT NULL,
    p_enforcementlayer_clear boolean DEFAULT false,
    p_enforcementlayer varchar(20) DEFAULT NULL,
    p_enforcementanalyzedat_clear boolean DEFAULT false,
    p_enforcementanalyzedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwRowLevelSecurityFilters" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."RowLevelSecurityFilter"
        (
            "ID",
            "Name",
                "Description",
                "FilterText",
                "PlatformVariants",
                "EnforcementAnalysis",
                "EnforcementLayer",
                "EnforcementAnalyzedAt"
        )
    VALUES
        (
            v_new_id,
            p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                CASE WHEN p_filtertext_clear = true THEN NULL ELSE COALESCE(p_filtertext, NULL) END,
                CASE WHEN p_platformvariants_clear = true THEN NULL ELSE COALESCE(p_platformvariants, NULL) END,
                CASE WHEN p_enforcementanalysis_clear = true THEN NULL ELSE COALESCE(p_enforcementanalysis, NULL) END,
                CASE WHEN p_enforcementlayer_clear = true THEN NULL ELSE COALESCE(p_enforcementlayer, NULL) END,
                CASE WHEN p_enforcementanalyzedat_clear = true THEN NULL ELSE COALESCE(p_enforcementanalyzedat, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwRowLevelSecurityFilters"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateRowLevelSecurityFilter" TO "cdp_Developer";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Row Level Security Filters
-- Item: spUpdateRowLevelSecurityFilter
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR RowLevelSecurityFilter
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateRowLevelSecurityFilter'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateRowLevelSecurityFilter"(
    p_id UUID,
    p_name varchar(100) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_filtertext_clear boolean DEFAULT false,
    p_filtertext TEXT DEFAULT NULL,
    p_platformvariants_clear boolean DEFAULT false,
    p_platformvariants TEXT DEFAULT NULL,
    p_enforcementanalysis_clear boolean DEFAULT false,
    p_enforcementanalysis TEXT DEFAULT NULL,
    p_enforcementlayer_clear boolean DEFAULT false,
    p_enforcementlayer varchar(20) DEFAULT NULL,
    p_enforcementanalyzedat_clear boolean DEFAULT false,
    p_enforcementanalyzedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwRowLevelSecurityFilters" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."RowLevelSecurityFilter"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "FilterText" = CASE WHEN p_filtertext_clear = true THEN NULL ELSE COALESCE(p_filtertext, "FilterText") END,
        "PlatformVariants" = CASE WHEN p_platformvariants_clear = true THEN NULL ELSE COALESCE(p_platformvariants, "PlatformVariants") END,
        "EnforcementAnalysis" = CASE WHEN p_enforcementanalysis_clear = true THEN NULL ELSE COALESCE(p_enforcementanalysis, "EnforcementAnalysis") END,
        "EnforcementLayer" = CASE WHEN p_enforcementlayer_clear = true THEN NULL ELSE COALESCE(p_enforcementlayer, "EnforcementLayer") END,
        "EnforcementAnalyzedAt" = CASE WHEN p_enforcementanalyzedat_clear = true THEN NULL ELSE COALESCE(p_enforcementanalyzedat, "EnforcementAnalyzedAt") END,
        "__mj_UpdatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwRowLevelSecurityFilters"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateRowLevelSecurityFilter" TO "cdp_Developer";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the RowLevelSecurityFilter table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_row_level_security_filter"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_row_level_security_filter" ON "__mj"."RowLevelSecurityFilter";

CREATE TRIGGER "trg_update_row_level_security_filter"
BEFORE UPDATE ON "__mj"."RowLevelSecurityFilter"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_row_level_security_filter"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Row Level Security Filters
-- Item: spDeleteRowLevelSecurityFilter
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR RowLevelSecurityFilter
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteRowLevelSecurityFilter'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteRowLevelSecurityFilter"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."RowLevelSecurityFilter"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteRowLevelSecurityFilter" TO "cdp_Developer";
