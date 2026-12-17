-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202611301503__v6.3.x__Component_Part_Registry_Fields.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

ALTER TABLE __mj."Component"
  ADD COLUMN "ApplicationID" UUID NULL,
  ADD COLUMN "DriverClass" VARCHAR(255) NULL,
  ADD COLUMN "ExecutionMode" VARCHAR(20) NOT NULL DEFAULT (
    'Runtime'
  ),
  ADD COLUMN "Icon" VARCHAR(100) NULL,
  ADD COLUMN "Category" VARCHAR(100) NULL,
  ADD COLUMN "SupportedSurfaces" VARCHAR(255) NULL
 /* ============================================================================= */ /* Migration: Central MJ: Components Part Registry Fields (SQL Server) */ /* Adds application ownership, compiled driver class, execution mode, icon, */ /* category, and supported surfaces columns to __mj.Component so compiled */ /* Angular BaseDashboardPart widgets and runtime ComponentSpec widgets share */ /* one unified, app-categorized Part Gallery registry with lazy-load support. */ /* ============================================================================= */;

ALTER TABLE __mj."Component"
  ADD CONSTRAINT "FK_Component_Application" FOREIGN KEY ("ApplicationID") REFERENCES __mj."Application" (
    "ID"
  );

ALTER TABLE __mj."Component"
  ADD CONSTRAINT "CK_Component_ExecutionMode" CHECK ("ExecutionMode" IN ('Runtime', 'Compiled'));

COMMENT ON COLUMN __mj."Component"."ApplicationID" IS 'Optional owning MJ: Applications ID for app-categorized Part Gallery grouping and user application-access filtering. NULL indicates a global or custom component.';

COMMENT ON COLUMN __mj."Component"."DriverClass" IS 'Registered ClassFactory key (e.g., BaseDashboardPart @RegisterClass key) instantiated via GetRegistrationAsync when ExecutionMode is Compiled.';

COMMENT ON COLUMN __mj."Component"."ExecutionMode" IS 'Determines how the component is rendered: Runtime for interpreted ComponentSpec (JSX/TSX) or Compiled for native Angular BaseDashboardPart widgets registered in ClassFactory.';

COMMENT ON COLUMN __mj."Component"."Icon" IS 'Optional Font Awesome icon class (e.g., fa-solid fa-chart-line) displayed for this component in galleries and pickers.';

COMMENT ON COLUMN __mj."Component"."Category" IS 'Optional domain category label (e.g., Operations, Financials, Analytics) displayed alongside application metadata in galleries.';

COMMENT ON COLUMN __mj."Component"."SupportedSurfaces" IS 'Optional comma-separated list of host surfaces supported by this component (e.g., home,dashboard,tray,companion,desktop-widget).';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b2a44777-9bca-4ba7-aef0-5cfd06452f79' OR ("EntityID" = '0FB98A1D-C6AE-4427-B66C-7B31E669756F' AND "Name" = 'ApplicationID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b2a44777-9bca-4ba7-aef0-5cfd06452f79', '0FB98A1D-C6AE-4427-B66C-7B31E669756F' /* Entity: MJ: Components */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0FB98A1D-C6AE-4427-B66C-7B31E669756F'), 'ApplicationID', 'Application ID', 'Optional owning MJ: Applications ID for app-categorized Part Gallery grouping and user application-access filtering. NULL indicates a global or custom component.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E8238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '215dc713-1fde-4bc4-8ae4-372fa96e1bd9' OR ("EntityID" = '0FB98A1D-C6AE-4427-B66C-7B31E669756F' AND "Name" = 'DriverClass')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('215dc713-1fde-4bc4-8ae4-372fa96e1bd9', '0FB98A1D-C6AE-4427-B66C-7B31E669756F' /* Entity: MJ: Components */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0FB98A1D-C6AE-4427-B66C-7B31E669756F'), 'DriverClass', 'Driver Class', 'Registered ClassFactory key (e.g., BaseDashboardPart @RegisterClass key) instantiated via GetRegistrationAsync when ExecutionMode is Compiled.', 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '385bec11-ece7-40ac-8b79-f7811e0c79a6' OR ("EntityID" = '0FB98A1D-C6AE-4427-B66C-7B31E669756F' AND "Name" = 'ExecutionMode')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('385bec11-ece7-40ac-8b79-f7811e0c79a6', '0FB98A1D-C6AE-4427-B66C-7B31E669756F' /* Entity: MJ: Components */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0FB98A1D-C6AE-4427-B66C-7B31E669756F'), 'ExecutionMode', 'Execution Mode', 'Determines how the component is rendered: Runtime for interpreted ComponentSpec (JSX/TSX) or Compiled for native Angular BaseDashboardPart widgets registered in ClassFactory.', 'nvarchar', 40, 0, 0, FALSE, 'Runtime', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5b4072e1-25c1-4057-858c-5c7a01899f08' OR ("EntityID" = '0FB98A1D-C6AE-4427-B66C-7B31E669756F' AND "Name" = 'Icon')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5b4072e1-25c1-4057-858c-5c7a01899f08', '0FB98A1D-C6AE-4427-B66C-7B31E669756F' /* Entity: MJ: Components */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0FB98A1D-C6AE-4427-B66C-7B31E669756F'), 'Icon', 'Icon', 'Optional Font Awesome icon class (e.g., fa-solid fa-chart-line) displayed for this component in galleries and pickers.', 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '32276bd7-7c13-49ee-a582-b680163af5ec' OR ("EntityID" = '0FB98A1D-C6AE-4427-B66C-7B31E669756F' AND "Name" = 'Category')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('32276bd7-7c13-49ee-a582-b680163af5ec', '0FB98A1D-C6AE-4427-B66C-7B31E669756F' /* Entity: MJ: Components */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0FB98A1D-C6AE-4427-B66C-7B31E669756F'), 'Category', 'Category', 'Optional domain category label (e.g., Operations, Financials, Analytics) displayed alongside application metadata in galleries.', 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8d977e30-f9ab-4f64-afe1-dcf0ef17f673' OR ("EntityID" = '0FB98A1D-C6AE-4427-B66C-7B31E669756F' AND "Name" = 'SupportedSurfaces')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8d977e30-f9ab-4f64-afe1-dcf0ef17f673', '0FB98A1D-C6AE-4427-B66C-7B31E669756F' /* Entity: MJ: Components */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0FB98A1D-C6AE-4427-B66C-7B31E669756F'), 'SupportedSurfaces', 'Supported Surfaces', 'Optional comma-separated list of host surfaces supported by this component (e.g., home,dashboard,tray,companion,desktop-widget).', 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync 2 entity field value row(s) for entity field ID 385BEC11-ECE7-40AC-8B79-F7811E0C79A6 */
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
    '4364e3e9-0f2a-460d-83a7-f6b46f99ceb6',
    '385BEC11-ECE7-40AC-8B79-F7811E0C79A6',
    1,
    'Compiled',
    'Compiled',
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
    'ab3b94da-2648-40dc-8a1f-3aee7ce9ccda',
    '385BEC11-ECE7-40AC-8B79-F7811E0C79A6',
    2,
    'Runtime',
    'Runtime',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 385BEC11-ECE7-40AC-8B79-F7811E0C79A6 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '385BEC11-ECE7-40AC-8B79-F7811E0C79A6';
/* Create Entity Relationship: MJ: Applications -> MJ: Components (One To Many via ApplicationID) */;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'ed32f812-bb44-4e8f-90d8-d690cd435ec2' OR ("EntityID" = 'E8238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '0FB98A1D-C6AE-4427-B66C-7B31E669756F' AND "RelatedEntityJoinField" = 'ApplicationID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ed32f812-bb44-4e8f-90d8-d690cd435ec2', 'E8238F34-2837-EF11-86D4-6045BDEE16E6', '0FB98A1D-C6AE-4427-B66C-7B31E669756F', 'ApplicationID', 'One To Many', TRUE, TRUE, 11, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f10d2e65-4760-4ef2-ac7d-0b4170904759' OR ("EntityID" = '0FB98A1D-C6AE-4427-B66C-7B31E669756F' AND "Name" = 'Application')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f10d2e65-4760-4ef2-ac7d-0b4170904759', '0FB98A1D-C6AE-4427-B66C-7B31E669756F' /* Entity: MJ: Components */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '0FB98A1D-C6AE-4427-B66C-7B31E669756F'), 'Application', 'Application', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* related entity name field map for entity field B2A44777-9BCA-4BA7-AEF0-5CFD06452F79 */
DO $$
BEGIN
  PERFORM __mj."spUpdateEntityFieldRelatedEntityNameFieldMap"(
    p_entityfieldid             := 'B2A44777-9BCA-4BA7-AEF0-5CFD06452F79'::uuid,
    p_relatedentitynamefieldmap := 'Application'
  );
END $$;

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Components
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Component'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'SourceRegistryID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_component_source_registry_id"
            ON "__mj"."Component" ("SourceRegistryID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Component'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ApprovedByUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_component_approved_by_user_id"
            ON "__mj"."Component" ("ApprovedByUserID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'Component'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ApplicationID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_component_application_id"
            ON "__mj"."Component" ("ApplicationID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Components
-- Item: vwComponents
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Components
-----               SCHEMA:      __mj
-----               BASE TABLE:  Component
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwComponents"
AS
SELECT
    c.*,
    MJComponentRegistry_SourceRegistryID."Name" AS "SourceRegistry",
    MJUser_ApprovedByUserID."Name" AS "ApprovedByUser",
    MJApplication_ApplicationID."Name" AS "Application"
FROM
    "__mj"."Component" AS c
LEFT OUTER JOIN
    "__mj"."ComponentRegistry" AS MJComponentRegistry_SourceRegistryID
  ON
    "c"."SourceRegistryID" = MJComponentRegistry_SourceRegistryID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_ApprovedByUserID
  ON
    "c"."ApprovedByUserID" = MJUser_ApprovedByUserID."ID"
LEFT OUTER JOIN
    "__mj"."Application" AS MJApplication_ApplicationID
  ON
    "c"."ApplicationID" = MJApplication_ApplicationID."ID"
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
        AND tc.relname = 'vwComponents'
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
                           AND tc.relname = 'vwComponents'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwComponents" CASCADE;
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
GRANT SELECT ON "__mj"."vwComponents" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwComponents" TO "cdp_Integration";
GRANT SELECT ON "__mj"."vwComponents" TO "cdp_UI";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Components
-- Item: spCreateComponent
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR Component
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateComponent'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateComponent"(
    p_id UUID DEFAULT NULL,
    p_namespace_clear boolean DEFAULT false,
    p_namespace TEXT DEFAULT NULL,
    p_name varchar(500) DEFAULT NULL,
    p_version varchar(50) DEFAULT NULL,
    p_versionsequence int DEFAULT NULL,
    p_title_clear boolean DEFAULT false,
    p_title varchar(1000) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_type_clear boolean DEFAULT false,
    p_type varchar(255) DEFAULT NULL,
    p_status_clear boolean DEFAULT false,
    p_status varchar(50) DEFAULT NULL,
    p_developername_clear boolean DEFAULT false,
    p_developername varchar(255) DEFAULT NULL,
    p_developeremail_clear boolean DEFAULT false,
    p_developeremail varchar(255) DEFAULT NULL,
    p_developerorganization_clear boolean DEFAULT false,
    p_developerorganization varchar(255) DEFAULT NULL,
    p_sourceregistryid_clear boolean DEFAULT false,
    p_sourceregistryid UUID DEFAULT NULL,
    p_replicatedat_clear boolean DEFAULT false,
    p_replicatedat TIMESTAMPTZ DEFAULT NULL,
    p_lastsyncedat_clear boolean DEFAULT false,
    p_lastsyncedat TIMESTAMPTZ DEFAULT NULL,
    p_specification TEXT DEFAULT NULL,
    p_functionalrequirements_clear boolean DEFAULT false,
    p_functionalrequirements TEXT DEFAULT NULL,
    p_technicaldesign_clear boolean DEFAULT false,
    p_technicaldesign TEXT DEFAULT NULL,
    p_functionalrequirementsvector_clear boolean DEFAULT false,
    p_functionalrequirementsvector TEXT DEFAULT NULL,
    p_technicaldesignvector_clear boolean DEFAULT false,
    p_technicaldesignvector TEXT DEFAULT NULL,
    p_hascustomprops BOOLEAN DEFAULT NULL,
    p_hascustomevents BOOLEAN DEFAULT NULL,
    p_requiresdata BOOLEAN DEFAULT NULL,
    p_dependencycount int DEFAULT NULL,
    p_technicaldesignvectorembeddingmodelid_clear boolean DEFAULT false,
    p_technicaldesignvectorembeddingmodelid TEXT DEFAULT NULL,
    p_functionalrequirementsvectorembeddingmodelid_clear boolean DEFAULT false,
    p_functionalrequirementsvectorembeddingmodelid TEXT DEFAULT NULL,
    p_hasrequiredcustomprops BOOLEAN DEFAULT NULL,
    p_functionalrequirementsvectorbinary_clear boolean DEFAULT false,
    p_functionalrequirementsvectorbinary BYTEA DEFAULT NULL,
    p_technicaldesignvectorbinary_clear boolean DEFAULT false,
    p_technicaldesignvectorbinary BYTEA DEFAULT NULL,
    p_approvalstatus varchar(20) DEFAULT NULL,
    p_approvalcomments_clear boolean DEFAULT false,
    p_approvalcomments TEXT DEFAULT NULL,
    p_approvedbyuserid_clear boolean DEFAULT false,
    p_approvedbyuserid UUID DEFAULT NULL,
    p_approvedat_clear boolean DEFAULT false,
    p_approvedat TIMESTAMPTZ DEFAULT NULL,
    p_approvedfingerprint_clear boolean DEFAULT false,
    p_approvedfingerprint varchar(100) DEFAULT NULL,
    p_applicationid_clear boolean DEFAULT false,
    p_applicationid UUID DEFAULT NULL,
    p_driverclass_clear boolean DEFAULT false,
    p_driverclass varchar(255) DEFAULT NULL,
    p_executionmode varchar(20) DEFAULT NULL,
    p_icon_clear boolean DEFAULT false,
    p_icon varchar(100) DEFAULT NULL,
    p_category_clear boolean DEFAULT false,
    p_category varchar(100) DEFAULT NULL,
    p_supportedsurfaces_clear boolean DEFAULT false,
    p_supportedsurfaces varchar(255) DEFAULT NULL
) RETURNS SETOF "__mj"."vwComponents" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."Component"
        (
            "ID",
            "Namespace",
                "Name",
                "Version",
                "VersionSequence",
                "Title",
                "Description",
                "Type",
                "Status",
                "DeveloperName",
                "DeveloperEmail",
                "DeveloperOrganization",
                "SourceRegistryID",
                "ReplicatedAt",
                "LastSyncedAt",
                "Specification",
                "FunctionalRequirements",
                "TechnicalDesign",
                "FunctionalRequirementsVector",
                "TechnicalDesignVector",
                "HasCustomProps",
                "HasCustomEvents",
                "RequiresData",
                "DependencyCount",
                "TechnicalDesignVectorEmbeddingModelID",
                "FunctionalRequirementsVectorEmbeddingModelID",
                "HasRequiredCustomProps",
                "FunctionalRequirementsVectorBinary",
                "TechnicalDesignVectorBinary",
                "ApprovalStatus",
                "ApprovalComments",
                "ApprovedByUserID",
                "ApprovedAt",
                "ApprovedFingerprint",
                "ApplicationID",
                "DriverClass",
                "ExecutionMode",
                "Icon",
                "Category",
                "SupportedSurfaces"
        )
    VALUES
        (
            v_new_id,
            CASE WHEN p_namespace_clear = true THEN NULL ELSE COALESCE(p_namespace, NULL) END,
                p_name,
                p_version,
                COALESCE(p_versionsequence, 0),
                CASE WHEN p_title_clear = true THEN NULL ELSE COALESCE(p_title, NULL) END,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                CASE WHEN p_type_clear = true THEN NULL ELSE COALESCE(p_type, NULL) END,
                CASE WHEN p_status_clear = true THEN NULL ELSE COALESCE(p_status, NULL) END,
                CASE WHEN p_developername_clear = true THEN NULL ELSE COALESCE(p_developername, NULL) END,
                CASE WHEN p_developeremail_clear = true THEN NULL ELSE COALESCE(p_developeremail, NULL) END,
                CASE WHEN p_developerorganization_clear = true THEN NULL ELSE COALESCE(p_developerorganization, NULL) END,
                CASE WHEN p_sourceregistryid_clear = true THEN NULL ELSE COALESCE(p_sourceregistryid, NULL) END,
                CASE WHEN p_replicatedat_clear = true THEN NULL ELSE COALESCE(p_replicatedat, NULL) END,
                CASE WHEN p_lastsyncedat_clear = true THEN NULL ELSE COALESCE(p_lastsyncedat, NULL) END,
                p_specification,
                CASE WHEN p_functionalrequirements_clear = true THEN NULL ELSE COALESCE(p_functionalrequirements, NULL) END,
                CASE WHEN p_technicaldesign_clear = true THEN NULL ELSE COALESCE(p_technicaldesign, NULL) END,
                CASE WHEN p_functionalrequirementsvector_clear = true THEN NULL ELSE COALESCE(p_functionalrequirementsvector, NULL) END,
                CASE WHEN p_technicaldesignvector_clear = true THEN NULL ELSE COALESCE(p_technicaldesignvector, NULL) END,
                COALESCE(p_hascustomprops, FALSE),
                COALESCE(p_hascustomevents, FALSE),
                COALESCE(p_requiresdata, FALSE),
                COALESCE(p_dependencycount, 0),
                CASE WHEN p_technicaldesignvectorembeddingmodelid_clear = true THEN NULL ELSE COALESCE(p_technicaldesignvectorembeddingmodelid, NULL) END,
                CASE WHEN p_functionalrequirementsvectorembeddingmodelid_clear = true THEN NULL ELSE COALESCE(p_functionalrequirementsvectorembeddingmodelid, NULL) END,
                COALESCE(p_hasrequiredcustomprops, FALSE),
                CASE WHEN p_functionalrequirementsvectorbinary_clear = true THEN NULL ELSE COALESCE(p_functionalrequirementsvectorbinary, NULL) END,
                CASE WHEN p_technicaldesignvectorbinary_clear = true THEN NULL ELSE COALESCE(p_technicaldesignvectorbinary, NULL) END,
                COALESCE(p_approvalstatus, 'Pending'),
                CASE WHEN p_approvalcomments_clear = true THEN NULL ELSE COALESCE(p_approvalcomments, NULL) END,
                CASE WHEN p_approvedbyuserid_clear = true THEN NULL ELSE COALESCE(p_approvedbyuserid, NULL) END,
                CASE WHEN p_approvedat_clear = true THEN NULL ELSE COALESCE(p_approvedat, NULL) END,
                CASE WHEN p_approvedfingerprint_clear = true THEN NULL ELSE COALESCE(p_approvedfingerprint, NULL) END,
                CASE WHEN p_applicationid_clear = true THEN NULL ELSE COALESCE(p_applicationid, NULL) END,
                CASE WHEN p_driverclass_clear = true THEN NULL ELSE COALESCE(p_driverclass, NULL) END,
                COALESCE(p_executionmode, 'Runtime'),
                CASE WHEN p_icon_clear = true THEN NULL ELSE COALESCE(p_icon, NULL) END,
                CASE WHEN p_category_clear = true THEN NULL ELSE COALESCE(p_category, NULL) END,
                CASE WHEN p_supportedsurfaces_clear = true THEN NULL ELSE COALESCE(p_supportedsurfaces, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwComponents"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateComponent" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateComponent" TO "cdp_Integration";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateComponent" TO "cdp_UI";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Components
-- Item: spUpdateComponent
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR Component
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateComponent'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateComponent"(
    p_id UUID,
    p_namespace_clear boolean DEFAULT false,
    p_namespace TEXT DEFAULT NULL,
    p_name varchar(500) DEFAULT NULL,
    p_version varchar(50) DEFAULT NULL,
    p_versionsequence int DEFAULT NULL,
    p_title_clear boolean DEFAULT false,
    p_title varchar(1000) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_type_clear boolean DEFAULT false,
    p_type varchar(255) DEFAULT NULL,
    p_status_clear boolean DEFAULT false,
    p_status varchar(50) DEFAULT NULL,
    p_developername_clear boolean DEFAULT false,
    p_developername varchar(255) DEFAULT NULL,
    p_developeremail_clear boolean DEFAULT false,
    p_developeremail varchar(255) DEFAULT NULL,
    p_developerorganization_clear boolean DEFAULT false,
    p_developerorganization varchar(255) DEFAULT NULL,
    p_sourceregistryid_clear boolean DEFAULT false,
    p_sourceregistryid UUID DEFAULT NULL,
    p_replicatedat_clear boolean DEFAULT false,
    p_replicatedat TIMESTAMPTZ DEFAULT NULL,
    p_lastsyncedat_clear boolean DEFAULT false,
    p_lastsyncedat TIMESTAMPTZ DEFAULT NULL,
    p_specification TEXT DEFAULT NULL,
    p_functionalrequirements_clear boolean DEFAULT false,
    p_functionalrequirements TEXT DEFAULT NULL,
    p_technicaldesign_clear boolean DEFAULT false,
    p_technicaldesign TEXT DEFAULT NULL,
    p_functionalrequirementsvector_clear boolean DEFAULT false,
    p_functionalrequirementsvector TEXT DEFAULT NULL,
    p_technicaldesignvector_clear boolean DEFAULT false,
    p_technicaldesignvector TEXT DEFAULT NULL,
    p_hascustomprops BOOLEAN DEFAULT NULL,
    p_hascustomevents BOOLEAN DEFAULT NULL,
    p_requiresdata BOOLEAN DEFAULT NULL,
    p_dependencycount int DEFAULT NULL,
    p_technicaldesignvectorembeddingmodelid_clear boolean DEFAULT false,
    p_technicaldesignvectorembeddingmodelid TEXT DEFAULT NULL,
    p_functionalrequirementsvectorembeddingmodelid_clear boolean DEFAULT false,
    p_functionalrequirementsvectorembeddingmodelid TEXT DEFAULT NULL,
    p_hasrequiredcustomprops BOOLEAN DEFAULT NULL,
    p_functionalrequirementsvectorbinary_clear boolean DEFAULT false,
    p_functionalrequirementsvectorbinary BYTEA DEFAULT NULL,
    p_technicaldesignvectorbinary_clear boolean DEFAULT false,
    p_technicaldesignvectorbinary BYTEA DEFAULT NULL,
    p_approvalstatus varchar(20) DEFAULT NULL,
    p_approvalcomments_clear boolean DEFAULT false,
    p_approvalcomments TEXT DEFAULT NULL,
    p_approvedbyuserid_clear boolean DEFAULT false,
    p_approvedbyuserid UUID DEFAULT NULL,
    p_approvedat_clear boolean DEFAULT false,
    p_approvedat TIMESTAMPTZ DEFAULT NULL,
    p_approvedfingerprint_clear boolean DEFAULT false,
    p_approvedfingerprint varchar(100) DEFAULT NULL,
    p_applicationid_clear boolean DEFAULT false,
    p_applicationid UUID DEFAULT NULL,
    p_driverclass_clear boolean DEFAULT false,
    p_driverclass varchar(255) DEFAULT NULL,
    p_executionmode varchar(20) DEFAULT NULL,
    p_icon_clear boolean DEFAULT false,
    p_icon varchar(100) DEFAULT NULL,
    p_category_clear boolean DEFAULT false,
    p_category varchar(100) DEFAULT NULL,
    p_supportedsurfaces_clear boolean DEFAULT false,
    p_supportedsurfaces varchar(255) DEFAULT NULL
) RETURNS SETOF "__mj"."vwComponents" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."Component"
    SET
        "Namespace" = CASE WHEN p_namespace_clear = true THEN NULL ELSE COALESCE(p_namespace, "Namespace") END,
        "Name" = COALESCE(p_name, "Name"),
        "Version" = COALESCE(p_version, "Version"),
        "VersionSequence" = COALESCE(p_versionsequence, "VersionSequence"),
        "Title" = CASE WHEN p_title_clear = true THEN NULL ELSE COALESCE(p_title, "Title") END,
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "Type" = CASE WHEN p_type_clear = true THEN NULL ELSE COALESCE(p_type, "Type") END,
        "Status" = CASE WHEN p_status_clear = true THEN NULL ELSE COALESCE(p_status, "Status") END,
        "DeveloperName" = CASE WHEN p_developername_clear = true THEN NULL ELSE COALESCE(p_developername, "DeveloperName") END,
        "DeveloperEmail" = CASE WHEN p_developeremail_clear = true THEN NULL ELSE COALESCE(p_developeremail, "DeveloperEmail") END,
        "DeveloperOrganization" = CASE WHEN p_developerorganization_clear = true THEN NULL ELSE COALESCE(p_developerorganization, "DeveloperOrganization") END,
        "SourceRegistryID" = CASE WHEN p_sourceregistryid_clear = true THEN NULL ELSE COALESCE(p_sourceregistryid, "SourceRegistryID") END,
        "ReplicatedAt" = CASE WHEN p_replicatedat_clear = true THEN NULL ELSE COALESCE(p_replicatedat, "ReplicatedAt") END,
        "LastSyncedAt" = CASE WHEN p_lastsyncedat_clear = true THEN NULL ELSE COALESCE(p_lastsyncedat, "LastSyncedAt") END,
        "Specification" = COALESCE(p_specification, "Specification"),
        "FunctionalRequirements" = CASE WHEN p_functionalrequirements_clear = true THEN NULL ELSE COALESCE(p_functionalrequirements, "FunctionalRequirements") END,
        "TechnicalDesign" = CASE WHEN p_technicaldesign_clear = true THEN NULL ELSE COALESCE(p_technicaldesign, "TechnicalDesign") END,
        "FunctionalRequirementsVector" = CASE WHEN p_functionalrequirementsvector_clear = true THEN NULL ELSE COALESCE(p_functionalrequirementsvector, "FunctionalRequirementsVector") END,
        "TechnicalDesignVector" = CASE WHEN p_technicaldesignvector_clear = true THEN NULL ELSE COALESCE(p_technicaldesignvector, "TechnicalDesignVector") END,
        "HasCustomProps" = COALESCE(p_hascustomprops, "HasCustomProps"),
        "HasCustomEvents" = COALESCE(p_hascustomevents, "HasCustomEvents"),
        "RequiresData" = COALESCE(p_requiresdata, "RequiresData"),
        "DependencyCount" = COALESCE(p_dependencycount, "DependencyCount"),
        "TechnicalDesignVectorEmbeddingModelID" = CASE WHEN p_technicaldesignvectorembeddingmodelid_clear = true THEN NULL ELSE COALESCE(p_technicaldesignvectorembeddingmodelid, "TechnicalDesignVectorEmbeddingModelID") END,
        "FunctionalRequirementsVectorEmbeddingModelID" = CASE WHEN p_functionalrequirementsvectorembeddingmodelid_clear = true THEN NULL ELSE COALESCE(p_functionalrequirementsvectorembeddingmodelid, "FunctionalRequirementsVectorEmbeddingModelID") END,
        "HasRequiredCustomProps" = COALESCE(p_hasrequiredcustomprops, "HasRequiredCustomProps"),
        "FunctionalRequirementsVectorBinary" = CASE WHEN p_functionalrequirementsvectorbinary_clear = true THEN NULL ELSE COALESCE(p_functionalrequirementsvectorbinary, "FunctionalRequirementsVectorBinary") END,
        "TechnicalDesignVectorBinary" = CASE WHEN p_technicaldesignvectorbinary_clear = true THEN NULL ELSE COALESCE(p_technicaldesignvectorbinary, "TechnicalDesignVectorBinary") END,
        "ApprovalStatus" = COALESCE(p_approvalstatus, "ApprovalStatus"),
        "ApprovalComments" = CASE WHEN p_approvalcomments_clear = true THEN NULL ELSE COALESCE(p_approvalcomments, "ApprovalComments") END,
        "ApprovedByUserID" = CASE WHEN p_approvedbyuserid_clear = true THEN NULL ELSE COALESCE(p_approvedbyuserid, "ApprovedByUserID") END,
        "ApprovedAt" = CASE WHEN p_approvedat_clear = true THEN NULL ELSE COALESCE(p_approvedat, "ApprovedAt") END,
        "ApprovedFingerprint" = CASE WHEN p_approvedfingerprint_clear = true THEN NULL ELSE COALESCE(p_approvedfingerprint, "ApprovedFingerprint") END,
        "ApplicationID" = CASE WHEN p_applicationid_clear = true THEN NULL ELSE COALESCE(p_applicationid, "ApplicationID") END,
        "DriverClass" = CASE WHEN p_driverclass_clear = true THEN NULL ELSE COALESCE(p_driverclass, "DriverClass") END,
        "ExecutionMode" = COALESCE(p_executionmode, "ExecutionMode"),
        "Icon" = CASE WHEN p_icon_clear = true THEN NULL ELSE COALESCE(p_icon, "Icon") END,
        "Category" = CASE WHEN p_category_clear = true THEN NULL ELSE COALESCE(p_category, "Category") END,
        "SupportedSurfaces" = CASE WHEN p_supportedsurfaces_clear = true THEN NULL ELSE COALESCE(p_supportedsurfaces, "SupportedSurfaces") END,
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
    SELECT * FROM "__mj"."vwComponents"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateComponent" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateComponent" TO "cdp_Integration";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateComponent" TO "cdp_UI";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Component table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_component"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_component" ON "__mj"."Component";

CREATE TRIGGER "trg_update_component"
BEFORE UPDATE ON "__mj"."Component"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_component"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Components
-- Item: spDeleteComponent
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR Component
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteComponent'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteComponent"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."Component"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteComponent" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteComponent" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Applications
-- Item: Index for Foreign Keys
-- ============================================================


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Applications
-- Item: vwApplications
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Applications
-----               SCHEMA:      __mj
-----               BASE TABLE:  Application
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwApplications"
AS
SELECT
    a.*
FROM
    "__mj"."Application" AS a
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
        AND tc.relname = 'vwApplications'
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
                           AND tc.relname = 'vwApplications'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwApplications" CASCADE;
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
GRANT SELECT ON "__mj"."vwApplications" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwApplications" TO "cdp_Integration";
GRANT SELECT ON "__mj"."vwApplications" TO "cdp_UI";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Applications
-- Item: spCreateApplication
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR Application
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateApplication'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateApplication"(
    p_id UUID DEFAULT NULL,
    p_name varchar(100) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_icon_clear boolean DEFAULT false,
    p_icon varchar(500) DEFAULT NULL,
    p_defaultfornewuser BOOLEAN DEFAULT NULL,
    p_schemaautoaddnewentities_clear boolean DEFAULT false,
    p_schemaautoaddnewentities TEXT DEFAULT NULL,
    p_color_clear boolean DEFAULT false,
    p_color varchar(20) DEFAULT NULL,
    p_defaultnavitems_clear boolean DEFAULT false,
    p_defaultnavitems TEXT DEFAULT NULL,
    p_classname_clear boolean DEFAULT false,
    p_classname varchar(255) DEFAULT NULL,
    p_defaultsequence int DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_navigationstyle varchar(20) DEFAULT NULL,
    p_topnavlocation_clear boolean DEFAULT false,
    p_topnavlocation varchar(30) DEFAULT NULL,
    p_hidenavbariconwhenactive BOOLEAN DEFAULT NULL,
    p_path varchar(100) DEFAULT NULL,
    p_autoupdatepath BOOLEAN DEFAULT NULL,
    p_agentsettings_clear boolean DEFAULT false,
    p_agentsettings TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwApplications" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."Application"
        (
            "ID",
            "Name",
                "Description",
                "Icon",
                "DefaultForNewUser",
                "SchemaAutoAddNewEntities",
                "Color",
                "DefaultNavItems",
                "ClassName",
                "DefaultSequence",
                "Status",
                "NavigationStyle",
                "TopNavLocation",
                "HideNavBarIconWhenActive",
                "Path",
                "AutoUpdatePath",
                "AgentSettings"
        )
    VALUES
        (
            v_new_id,
            p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                CASE WHEN p_icon_clear = true THEN NULL ELSE COALESCE(p_icon, NULL) END,
                COALESCE(p_defaultfornewuser, TRUE),
                CASE WHEN p_schemaautoaddnewentities_clear = true THEN NULL ELSE COALESCE(p_schemaautoaddnewentities, NULL) END,
                CASE WHEN p_color_clear = true THEN NULL ELSE COALESCE(p_color, NULL) END,
                CASE WHEN p_defaultnavitems_clear = true THEN NULL ELSE COALESCE(p_defaultnavitems, NULL) END,
                CASE WHEN p_classname_clear = true THEN NULL ELSE COALESCE(p_classname, NULL) END,
                COALESCE(p_defaultsequence, 100),
                COALESCE(p_status, 'Active'),
                COALESCE(p_navigationstyle, 'App Switcher'),
                CASE WHEN p_topnavlocation_clear = true THEN NULL ELSE COALESCE(p_topnavlocation, NULL) END,
                COALESCE(p_hidenavbariconwhenactive, FALSE),
                p_path,
                COALESCE(p_autoupdatepath, TRUE),
                CASE WHEN p_agentsettings_clear = true THEN NULL ELSE COALESCE(p_agentsettings, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwApplications"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateApplication" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateApplication" TO "cdp_Integration";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Applications
-- Item: spUpdateApplication
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR Application
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateApplication'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateApplication"(
    p_id UUID,
    p_name varchar(100) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_icon_clear boolean DEFAULT false,
    p_icon varchar(500) DEFAULT NULL,
    p_defaultfornewuser BOOLEAN DEFAULT NULL,
    p_schemaautoaddnewentities_clear boolean DEFAULT false,
    p_schemaautoaddnewentities TEXT DEFAULT NULL,
    p_color_clear boolean DEFAULT false,
    p_color varchar(20) DEFAULT NULL,
    p_defaultnavitems_clear boolean DEFAULT false,
    p_defaultnavitems TEXT DEFAULT NULL,
    p_classname_clear boolean DEFAULT false,
    p_classname varchar(255) DEFAULT NULL,
    p_defaultsequence int DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_navigationstyle varchar(20) DEFAULT NULL,
    p_topnavlocation_clear boolean DEFAULT false,
    p_topnavlocation varchar(30) DEFAULT NULL,
    p_hidenavbariconwhenactive BOOLEAN DEFAULT NULL,
    p_path varchar(100) DEFAULT NULL,
    p_autoupdatepath BOOLEAN DEFAULT NULL,
    p_agentsettings_clear boolean DEFAULT false,
    p_agentsettings TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwApplications" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."Application"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "Icon" = CASE WHEN p_icon_clear = true THEN NULL ELSE COALESCE(p_icon, "Icon") END,
        "DefaultForNewUser" = COALESCE(p_defaultfornewuser, "DefaultForNewUser"),
        "SchemaAutoAddNewEntities" = CASE WHEN p_schemaautoaddnewentities_clear = true THEN NULL ELSE COALESCE(p_schemaautoaddnewentities, "SchemaAutoAddNewEntities") END,
        "Color" = CASE WHEN p_color_clear = true THEN NULL ELSE COALESCE(p_color, "Color") END,
        "DefaultNavItems" = CASE WHEN p_defaultnavitems_clear = true THEN NULL ELSE COALESCE(p_defaultnavitems, "DefaultNavItems") END,
        "ClassName" = CASE WHEN p_classname_clear = true THEN NULL ELSE COALESCE(p_classname, "ClassName") END,
        "DefaultSequence" = COALESCE(p_defaultsequence, "DefaultSequence"),
        "Status" = COALESCE(p_status, "Status"),
        "NavigationStyle" = COALESCE(p_navigationstyle, "NavigationStyle"),
        "TopNavLocation" = CASE WHEN p_topnavlocation_clear = true THEN NULL ELSE COALESCE(p_topnavlocation, "TopNavLocation") END,
        "HideNavBarIconWhenActive" = COALESCE(p_hidenavbariconwhenactive, "HideNavBarIconWhenActive"),
        "Path" = COALESCE(p_path, "Path"),
        "AutoUpdatePath" = COALESCE(p_autoupdatepath, "AutoUpdatePath"),
        "AgentSettings" = CASE WHEN p_agentsettings_clear = true THEN NULL ELSE COALESCE(p_agentsettings, "AgentSettings") END,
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
    SELECT * FROM "__mj"."vwApplications"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateApplication" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateApplication" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Application table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_application"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_application" ON "__mj"."Application";

CREATE TRIGGER "trg_update_application"
BEFORE UPDATE ON "__mj"."Application"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_application"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Applications
-- Item: spDeleteApplication
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR Application
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteApplication'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteApplication"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
    v_rec RECORD;
BEGIN
    -- Cascade: Delete MJ: Application Entities records via ApplicationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ApplicationEntity"
        WHERE "ApplicationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteApplicationEntity"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Application Roles records via ApplicationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ApplicationRole"
        WHERE "ApplicationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteApplicationRole"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Application Settings records via ApplicationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ApplicationSetting"
        WHERE "ApplicationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteApplicationSetting"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Components.ApplicationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Component"
        WHERE "ApplicationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Component"
        SET "ApplicationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Conversation Widget Instances records via ApplicationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ConversationWidgetInstance"
        WHERE "ApplicationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteConversationWidgetInstance"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Conversations.ApplicationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Conversation"
        WHERE "ApplicationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Conversation"
        SET "ApplicationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Dashboard User Preferences records via ApplicationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."DashboardUserPreference"
        WHERE "ApplicationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteDashboardUserPreference"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Dashboards.ApplicationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Dashboard"
        WHERE "ApplicationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Dashboard"
        SET "ApplicationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Magic Link Invite Applications records via ApplicationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."MagicLinkInviteApplication"
        WHERE "ApplicationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteMagicLinkInviteApplication"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Magic Link Invites records via ApplicationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."MagicLinkInvite"
        WHERE "ApplicationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteMagicLinkInvite"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: User Applications records via ApplicationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."UserApplication"
        WHERE "ApplicationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteUserApplication"(v_rec."ID");
    END LOOP;

    
    DELETE FROM "__mj"."Application"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteApplication" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteApplication" TO "cdp_Integration";
