-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612110001__v6.3.x__CompanyIntegration_InstanceCode_StorageMode.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

ALTER TABLE __mj."CompanyIntegration"
  ADD COLUMN "InstanceCode" VARCHAR(50) NULL,
  ADD COLUMN "StorageMode" VARCHAR(20) NOT NULL DEFAULT (
    'Shared'
  )
 /* Multi-instance connector support: add first-class InstanceCode and StorageMode columns to CompanyIntegration. */ /* Existing connections keep InstanceCode = NULL and StorageMode = 'Shared' so legacy single-PK tables are untouched. */;

ALTER TABLE __mj."CompanyIntegration"
  ADD CONSTRAINT "CK_CompanyIntegration_StorageMode" CHECK ("StorageMode" IN ('Shared', 'Per Instance'));

CREATE UNIQUE INDEX "UQ_CompanyIntegration_IntegrationID_InstanceCode" ON __mj."CompanyIntegration"("IntegrationID", "InstanceCode") NULLS NOT DISTINCT
WHERE
  NOT "InstanceCode" IS NULL;

COMMENT ON COLUMN __mj."CompanyIntegration"."InstanceCode" IS 'Optional SQL-safe lowercase slug identifying this connector instance within its Integration (e.g., sidecar, bluecypress, pushingsend). Unique per IntegrationID when set.';

COMMENT ON COLUMN __mj."CompanyIntegration"."StorageMode" IS 'Controls mirror-table isolation for multi-instance connectors: Shared writes all instances to one schema with __mj_integration_InstanceCode in the composite Soft PK; Per Instance creates a dedicated <integration>_<instanceCode> schema.';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5eeda3c6-8f5f-4aec-ab15-2cf70b58cb8f' OR ("EntityID" = 'DE238F34-2837-EF11-86D4-6045BDEE16E6' AND "Name" = 'InstanceCode')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5eeda3c6-8f5f-4aec-ab15-2cf70b58cb8f', 'DE238F34-2837-EF11-86D4-6045BDEE16E6' /* Entity: MJ: Company Integrations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DE238F34-2837-EF11-86D4-6045BDEE16E6'), 'InstanceCode', 'Instance Code', 'Optional SQL-safe lowercase slug identifying this connector instance within its Integration (e.g., sidecar, bluecypress, pushingsend). Unique per IntegrationID when set.', 'nvarchar', 100, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7ab2d9d4-3c12-4245-9717-ad0cab98b123' OR ("EntityID" = 'DE238F34-2837-EF11-86D4-6045BDEE16E6' AND "Name" = 'StorageMode')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7ab2d9d4-3c12-4245-9717-ad0cab98b123', 'DE238F34-2837-EF11-86D4-6045BDEE16E6' /* Entity: MJ: Company Integrations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DE238F34-2837-EF11-86D4-6045BDEE16E6'), 'StorageMode', 'Storage Mode', 'Controls mirror-table isolation for multi-instance connectors: Shared writes all instances to one schema with __mj_integration_InstanceCode in the composite Soft PK; Per Instance creates a dedicated <integration>_<instanceCode> schema.', 'nvarchar', 40, 0, 0, FALSE, 'Shared', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync entity unique keys (1 added) */
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
VALUES
  (
    '99a3d411-b345-4f58-88cf-7e6672766076',
    'DE238F34-2837-EF11-86D4-6045BDEE16E6',
    'UQ_CompanyIntegration_IntegrationID_InstanceCode',
    'IntegrationID,InstanceCode',
    '([InstanceCode] IS NOT NULL)'
  );
/* SQL text to sync entity indexes (1 added) */
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  'f6f370dc-ee2d-446e-9f44-7d1a5d9317c5',
  'DE238F34-2837-EF11-86D4-6045BDEE16E6',
  'UQ_CompanyIntegration_IntegrationID_InstanceCode',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  '([InstanceCode] IS NOT NULL)',
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = 'DE238F34-2837-EF11-86D4-6045BDEE16E6'
      AND "existing"."Name" = 'UQ_CompanyIntegration_IntegrationID_InstanceCode'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'd8239a41-c224-4b38-81ff-ddc81b0d3375',
  "ei"."ID",
  '135817F0-6F36-EF11-86D4-6045BDEE16E6',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'DE238F34-2837-EF11-86D4-6045BDEE16E6'
  AND "ei"."Name" = 'UQ_CompanyIntegration_IntegrationID_InstanceCode'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '09a03c7e-fdfb-45fc-8087-4c3d9230cf4f',
  "ei"."ID",
  '5EEDA3C6-8F5F-4AEC-AB15-2CF70B58CB8F',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'DE238F34-2837-EF11-86D4-6045BDEE16E6'
  AND "ei"."Name" = 'UQ_CompanyIntegration_IntegrationID_InstanceCode'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
  );
/* SQL text to sync 2 entity field value row(s) for entity field ID 7AB2D9D4-3C12-4245-9717-AD0CAB98B123 */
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
    'd667049d-eaf5-49a2-aec1-97b46dce41ef',
    '7AB2D9D4-3C12-4245-9717-AD0CAB98B123',
    1,
    'Per Instance',
    'Per Instance',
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
    'da0e9fe6-de22-4935-801f-6e8f05d65224',
    '7AB2D9D4-3C12-4245-9717-AD0CAB98B123',
    2,
    'Shared',
    'Shared',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 7AB2D9D4-3C12-4245-9717-AD0CAB98B123 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '7AB2D9D4-3C12-4245-9717-AD0CAB98B123';
/* Refresh custom base view so ci.* exposes InstanceCode and StorageMode */
DO $do$
DECLARE
    r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname IN ('spCreateCompanyIntegration', 'spUpdateCompanyIntegration')
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

DROP VIEW IF EXISTS __mj."vwCompanyIntegrations";
CREATE VIEW __mj."vwCompanyIntegrations" AS
SELECT
  ci.*,
  c."Name" AS "Company",
  i."Name" AS "Integration",
  i."ClassName" AS "DriverClassName",
  i."ImportPath" AS "DriverImportPath",
  cir."ID" AS "LastRunID",
  cir."StartedAt" AS "LastRunStartedAt",
  cir."EndedAt" AS "LastRunEndedAt"
FROM
  __mj."CompanyIntegration" ci
INNER JOIN
  __mj."Company" c ON ci."CompanyID" = c."ID"
INNER JOIN
  __mj."Integration" i ON ci."IntegrationID" = i."ID"
LEFT JOIN LATERAL (
  SELECT cirInner."ID", cirInner."StartedAt", cirInner."EndedAt"
  FROM __mj."CompanyIntegrationRun" cirInner
  WHERE cirInner."CompanyIntegrationID" = ci."ID"
  ORDER BY cirInner."StartedAt" DESC NULLS LAST
  LIMIT 1
) cir ON TRUE;

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Company Integrations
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
          AND t.relname = 'CompanyIntegration'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CompanyID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_company_integration_company_id"
            ON "__mj"."CompanyIntegration" ("CompanyID");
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
          AND t.relname = 'CompanyIntegration'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'IntegrationID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_company_integration_integration_id"
            ON "__mj"."CompanyIntegration" ("IntegrationID");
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
          AND t.relname = 'CompanyIntegration'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'SourceTypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_company_integration_source_type_id"
            ON "__mj"."CompanyIntegration" ("SourceTypeID");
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
          AND t.relname = 'CompanyIntegration'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CredentialID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_company_integration_credential_id"
            ON "__mj"."CompanyIntegration" ("CredentialID");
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
          AND t.relname = 'CompanyIntegration'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ScheduledJobID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_company_integration_scheduled_job_id"
            ON "__mj"."CompanyIntegration" ("ScheduledJobID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Company Integrations
-- Item: Permissions for vwCompanyIntegrations
-- ============================================================
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwCompanyIntegrations" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwCompanyIntegrations" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwCompanyIntegrations" FROM "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwCompanyIntegrations" FROM "cdp_Developer"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwCompanyIntegrations" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwCompanyIntegrations" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwCompanyIntegrations" TO "cdp_Developer"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."CompanyIntegration" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwCompanyIntegrations'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."CompanyIntegration" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."CompanyIntegration" TO "cdp_Integration"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."CompanyIntegration" TO "cdp_Developer"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Company Integrations
-- Item: spCreateCompanyIntegration
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR CompanyIntegration
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateCompanyIntegration'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateCompanyIntegration"(
    p_id UUID DEFAULT NULL,
    p_companyid UUID DEFAULT NULL,
    p_integrationid UUID DEFAULT NULL,
    p_isactive_clear boolean DEFAULT false,
    p_isactive BOOLEAN DEFAULT NULL,
    p_accesstoken_clear boolean DEFAULT false,
    p_accesstoken varchar(255) DEFAULT NULL,
    p_refreshtoken_clear boolean DEFAULT false,
    p_refreshtoken varchar(255) DEFAULT NULL,
    p_tokenexpirationdate_clear boolean DEFAULT false,
    p_tokenexpirationdate TIMESTAMPTZ DEFAULT NULL,
    p_apikey_clear boolean DEFAULT false,
    p_apikey varchar(255) DEFAULT NULL,
    p_externalsystemid_clear boolean DEFAULT false,
    p_externalsystemid varchar(100) DEFAULT NULL,
    p_isexternalsystemreadonly BOOLEAN DEFAULT NULL,
    p_clientid_clear boolean DEFAULT false,
    p_clientid varchar(255) DEFAULT NULL,
    p_clientsecret_clear boolean DEFAULT false,
    p_clientsecret varchar(255) DEFAULT NULL,
    p_customattribute1_clear boolean DEFAULT false,
    p_customattribute1 varchar(255) DEFAULT NULL,
    p_name varchar(255) DEFAULT NULL,
    p_sourcetypeid_clear boolean DEFAULT false,
    p_sourcetypeid UUID DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL,
    p_credentialid_clear boolean DEFAULT false,
    p_credentialid UUID DEFAULT NULL,
    p_scheduleenabled BOOLEAN DEFAULT NULL,
    p_scheduletype varchar(20) DEFAULT NULL,
    p_scheduleintervalminutes_clear boolean DEFAULT false,
    p_scheduleintervalminutes int DEFAULT NULL,
    p_cronexpression_clear boolean DEFAULT false,
    p_cronexpression varchar(200) DEFAULT NULL,
    p_nextscheduledrunat_clear boolean DEFAULT false,
    p_nextscheduledrunat TIMESTAMPTZ DEFAULT NULL,
    p_lastscheduledrunat_clear boolean DEFAULT false,
    p_lastscheduledrunat TIMESTAMPTZ DEFAULT NULL,
    p_islocked BOOLEAN DEFAULT NULL,
    p_lockedat_clear boolean DEFAULT false,
    p_lockedat TIMESTAMPTZ DEFAULT NULL,
    p_lockedbyinstance_clear boolean DEFAULT false,
    p_lockedbyinstance varchar(200) DEFAULT NULL,
    p_lockexpiresat_clear boolean DEFAULT false,
    p_lockexpiresat TIMESTAMPTZ DEFAULT NULL,
    p_scheduledjobid_clear boolean DEFAULT false,
    p_scheduledjobid UUID DEFAULT NULL,
    p_instancecode_clear boolean DEFAULT false,
    p_instancecode varchar(50) DEFAULT NULL,
    p_storagemode varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwCompanyIntegrations" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."CompanyIntegration"
        (
            "ID",
            "CompanyID",
                "IntegrationID",
                "IsActive",
                "AccessToken",
                "RefreshToken",
                "TokenExpirationDate",
                "APIKey",
                "ExternalSystemID",
                "IsExternalSystemReadOnly",
                "ClientID",
                "ClientSecret",
                "CustomAttribute1",
                "Name",
                "SourceTypeID",
                "Configuration",
                "CredentialID",
                "ScheduleEnabled",
                "ScheduleType",
                "ScheduleIntervalMinutes",
                "CronExpression",
                "NextScheduledRunAt",
                "LastScheduledRunAt",
                "IsLocked",
                "LockedAt",
                "LockedByInstance",
                "LockExpiresAt",
                "ScheduledJobID",
                "InstanceCode",
                "StorageMode"
        )
    VALUES
        (
            v_new_id,
            p_companyid,
                p_integrationid,
                CASE WHEN p_isactive_clear = true THEN NULL ELSE COALESCE(p_isactive, NULL) END,
                CASE WHEN p_accesstoken_clear = true THEN NULL ELSE COALESCE(p_accesstoken, NULL) END,
                CASE WHEN p_refreshtoken_clear = true THEN NULL ELSE COALESCE(p_refreshtoken, NULL) END,
                CASE WHEN p_tokenexpirationdate_clear = true THEN NULL ELSE COALESCE(p_tokenexpirationdate, NULL) END,
                CASE WHEN p_apikey_clear = true THEN NULL ELSE COALESCE(p_apikey, NULL) END,
                CASE WHEN p_externalsystemid_clear = true THEN NULL ELSE COALESCE(p_externalsystemid, NULL) END,
                COALESCE(p_isexternalsystemreadonly, FALSE),
                CASE WHEN p_clientid_clear = true THEN NULL ELSE COALESCE(p_clientid, NULL) END,
                CASE WHEN p_clientsecret_clear = true THEN NULL ELSE COALESCE(p_clientsecret, NULL) END,
                CASE WHEN p_customattribute1_clear = true THEN NULL ELSE COALESCE(p_customattribute1, NULL) END,
                p_name,
                CASE WHEN p_sourcetypeid_clear = true THEN NULL ELSE COALESCE(p_sourcetypeid, NULL) END,
                CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, NULL) END,
                CASE WHEN p_credentialid_clear = true THEN NULL ELSE COALESCE(p_credentialid, NULL) END,
                COALESCE(p_scheduleenabled, FALSE),
                COALESCE(p_scheduletype, 'Manual'),
                CASE WHEN p_scheduleintervalminutes_clear = true THEN NULL ELSE COALESCE(p_scheduleintervalminutes, NULL) END,
                CASE WHEN p_cronexpression_clear = true THEN NULL ELSE COALESCE(p_cronexpression, NULL) END,
                CASE WHEN p_nextscheduledrunat_clear = true THEN NULL ELSE COALESCE(p_nextscheduledrunat, NULL) END,
                CASE WHEN p_lastscheduledrunat_clear = true THEN NULL ELSE COALESCE(p_lastscheduledrunat, NULL) END,
                COALESCE(p_islocked, FALSE),
                CASE WHEN p_lockedat_clear = true THEN NULL ELSE COALESCE(p_lockedat, NULL) END,
                CASE WHEN p_lockedbyinstance_clear = true THEN NULL ELSE COALESCE(p_lockedbyinstance, NULL) END,
                CASE WHEN p_lockexpiresat_clear = true THEN NULL ELSE COALESCE(p_lockexpiresat, NULL) END,
                CASE WHEN p_scheduledjobid_clear = true THEN NULL ELSE COALESCE(p_scheduledjobid, NULL) END,
                CASE WHEN p_instancecode_clear = true THEN NULL ELSE COALESCE(p_instancecode, NULL) END,
                COALESCE(p_storagemode, 'Shared')
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwCompanyIntegrations"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spCreateCompanyIntegration'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."CompanyIntegration" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."CompanyIntegration" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateCompanyIntegration" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."CompanyIntegration" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."CompanyIntegration" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateCompanyIntegration" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."CompanyIntegration" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."CompanyIntegration" TO "cdp_Developer"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Company Integrations
-- Item: spUpdateCompanyIntegration
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR CompanyIntegration
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateCompanyIntegration'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateCompanyIntegration"(
    p_id UUID,
    p_companyid UUID DEFAULT NULL,
    p_integrationid UUID DEFAULT NULL,
    p_isactive_clear boolean DEFAULT false,
    p_isactive BOOLEAN DEFAULT NULL,
    p_accesstoken_clear boolean DEFAULT false,
    p_accesstoken varchar(255) DEFAULT NULL,
    p_refreshtoken_clear boolean DEFAULT false,
    p_refreshtoken varchar(255) DEFAULT NULL,
    p_tokenexpirationdate_clear boolean DEFAULT false,
    p_tokenexpirationdate TIMESTAMPTZ DEFAULT NULL,
    p_apikey_clear boolean DEFAULT false,
    p_apikey varchar(255) DEFAULT NULL,
    p_externalsystemid_clear boolean DEFAULT false,
    p_externalsystemid varchar(100) DEFAULT NULL,
    p_isexternalsystemreadonly BOOLEAN DEFAULT NULL,
    p_clientid_clear boolean DEFAULT false,
    p_clientid varchar(255) DEFAULT NULL,
    p_clientsecret_clear boolean DEFAULT false,
    p_clientsecret varchar(255) DEFAULT NULL,
    p_customattribute1_clear boolean DEFAULT false,
    p_customattribute1 varchar(255) DEFAULT NULL,
    p_name varchar(255) DEFAULT NULL,
    p_sourcetypeid_clear boolean DEFAULT false,
    p_sourcetypeid UUID DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL,
    p_credentialid_clear boolean DEFAULT false,
    p_credentialid UUID DEFAULT NULL,
    p_scheduleenabled BOOLEAN DEFAULT NULL,
    p_scheduletype varchar(20) DEFAULT NULL,
    p_scheduleintervalminutes_clear boolean DEFAULT false,
    p_scheduleintervalminutes int DEFAULT NULL,
    p_cronexpression_clear boolean DEFAULT false,
    p_cronexpression varchar(200) DEFAULT NULL,
    p_nextscheduledrunat_clear boolean DEFAULT false,
    p_nextscheduledrunat TIMESTAMPTZ DEFAULT NULL,
    p_lastscheduledrunat_clear boolean DEFAULT false,
    p_lastscheduledrunat TIMESTAMPTZ DEFAULT NULL,
    p_islocked BOOLEAN DEFAULT NULL,
    p_lockedat_clear boolean DEFAULT false,
    p_lockedat TIMESTAMPTZ DEFAULT NULL,
    p_lockedbyinstance_clear boolean DEFAULT false,
    p_lockedbyinstance varchar(200) DEFAULT NULL,
    p_lockexpiresat_clear boolean DEFAULT false,
    p_lockexpiresat TIMESTAMPTZ DEFAULT NULL,
    p_scheduledjobid_clear boolean DEFAULT false,
    p_scheduledjobid UUID DEFAULT NULL,
    p_instancecode_clear boolean DEFAULT false,
    p_instancecode varchar(50) DEFAULT NULL,
    p_storagemode varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwCompanyIntegrations" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."CompanyIntegration"
    SET
        "CompanyID" = COALESCE(p_companyid, "CompanyID"),
        "IntegrationID" = COALESCE(p_integrationid, "IntegrationID"),
        "IsActive" = CASE WHEN p_isactive_clear = true THEN NULL ELSE COALESCE(p_isactive, "IsActive") END,
        "AccessToken" = CASE WHEN p_accesstoken_clear = true THEN NULL ELSE COALESCE(p_accesstoken, "AccessToken") END,
        "RefreshToken" = CASE WHEN p_refreshtoken_clear = true THEN NULL ELSE COALESCE(p_refreshtoken, "RefreshToken") END,
        "TokenExpirationDate" = CASE WHEN p_tokenexpirationdate_clear = true THEN NULL ELSE COALESCE(p_tokenexpirationdate, "TokenExpirationDate") END,
        "APIKey" = CASE WHEN p_apikey_clear = true THEN NULL ELSE COALESCE(p_apikey, "APIKey") END,
        "ExternalSystemID" = CASE WHEN p_externalsystemid_clear = true THEN NULL ELSE COALESCE(p_externalsystemid, "ExternalSystemID") END,
        "IsExternalSystemReadOnly" = COALESCE(p_isexternalsystemreadonly, "IsExternalSystemReadOnly"),
        "ClientID" = CASE WHEN p_clientid_clear = true THEN NULL ELSE COALESCE(p_clientid, "ClientID") END,
        "ClientSecret" = CASE WHEN p_clientsecret_clear = true THEN NULL ELSE COALESCE(p_clientsecret, "ClientSecret") END,
        "CustomAttribute1" = CASE WHEN p_customattribute1_clear = true THEN NULL ELSE COALESCE(p_customattribute1, "CustomAttribute1") END,
        "Name" = COALESCE(p_name, "Name"),
        "SourceTypeID" = CASE WHEN p_sourcetypeid_clear = true THEN NULL ELSE COALESCE(p_sourcetypeid, "SourceTypeID") END,
        "Configuration" = CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, "Configuration") END,
        "CredentialID" = CASE WHEN p_credentialid_clear = true THEN NULL ELSE COALESCE(p_credentialid, "CredentialID") END,
        "ScheduleEnabled" = COALESCE(p_scheduleenabled, "ScheduleEnabled"),
        "ScheduleType" = COALESCE(p_scheduletype, "ScheduleType"),
        "ScheduleIntervalMinutes" = CASE WHEN p_scheduleintervalminutes_clear = true THEN NULL ELSE COALESCE(p_scheduleintervalminutes, "ScheduleIntervalMinutes") END,
        "CronExpression" = CASE WHEN p_cronexpression_clear = true THEN NULL ELSE COALESCE(p_cronexpression, "CronExpression") END,
        "NextScheduledRunAt" = CASE WHEN p_nextscheduledrunat_clear = true THEN NULL ELSE COALESCE(p_nextscheduledrunat, "NextScheduledRunAt") END,
        "LastScheduledRunAt" = CASE WHEN p_lastscheduledrunat_clear = true THEN NULL ELSE COALESCE(p_lastscheduledrunat, "LastScheduledRunAt") END,
        "IsLocked" = COALESCE(p_islocked, "IsLocked"),
        "LockedAt" = CASE WHEN p_lockedat_clear = true THEN NULL ELSE COALESCE(p_lockedat, "LockedAt") END,
        "LockedByInstance" = CASE WHEN p_lockedbyinstance_clear = true THEN NULL ELSE COALESCE(p_lockedbyinstance, "LockedByInstance") END,
        "LockExpiresAt" = CASE WHEN p_lockexpiresat_clear = true THEN NULL ELSE COALESCE(p_lockexpiresat, "LockExpiresAt") END,
        "ScheduledJobID" = CASE WHEN p_scheduledjobid_clear = true THEN NULL ELSE COALESCE(p_scheduledjobid, "ScheduledJobID") END,
        "InstanceCode" = CASE WHEN p_instancecode_clear = true THEN NULL ELSE COALESCE(p_instancecode, "InstanceCode") END,
        "StorageMode" = COALESCE(p_storagemode, "StorageMode"),
        "__mj_UpdatedAt" = NOW()
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwCompanyIntegrations"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spUpdateCompanyIntegration'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."CompanyIntegration" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."CompanyIntegration" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateCompanyIntegration" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."CompanyIntegration" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "CompanyID", "IntegrationID", "IsActive", "AccessToken", "RefreshToken", "TokenExpirationDate", "APIKey", "ExternalSystemID", "IsExternalSystemReadOnly", "ClientID", "ClientSecret", "CustomAttribute1", "Name", "SourceTypeID", "Configuration", "CredentialID", "ScheduleEnabled", "ScheduleType", "ScheduleIntervalMinutes", "CronExpression", "NextScheduledRunAt", "LastScheduledRunAt", "IsLocked", "LockedAt", "LockedByInstance", "LockExpiresAt", "ScheduledJobID", "InstanceCode", "StorageMode") ON TABLE "__mj"."CompanyIntegration" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateCompanyIntegration" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."CompanyIntegration" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "CompanyID", "IntegrationID", "IsActive", "AccessToken", "RefreshToken", "TokenExpirationDate", "APIKey", "ExternalSystemID", "IsExternalSystemReadOnly", "ClientID", "ClientSecret", "CustomAttribute1", "Name", "SourceTypeID", "Configuration", "CredentialID", "ScheduleEnabled", "ScheduleType", "ScheduleIntervalMinutes", "CronExpression", "NextScheduledRunAt", "LastScheduledRunAt", "IsLocked", "LockedAt", "LockedByInstance", "LockExpiresAt", "ScheduledJobID", "InstanceCode", "StorageMode") ON TABLE "__mj"."CompanyIntegration" TO "cdp_Developer"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the CompanyIntegration table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_company_integration"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_company_integration" ON "__mj"."CompanyIntegration";

CREATE TRIGGER "trg_update_company_integration"
BEFORE UPDATE ON "__mj"."CompanyIntegration"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_company_integration"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Company Integrations
-- Item: spDeleteCompanyIntegration
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR CompanyIntegration
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteCompanyIntegration'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteCompanyIntegration"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."CompanyIntegration"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spDeleteCompanyIntegration'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."CompanyIntegration" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."CompanyIntegration" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteCompanyIntegration" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."CompanyIntegration" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."CompanyIntegration" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteCompanyIntegration" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."CompanyIntegration" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."CompanyIntegration" TO "cdp_Developer"';
    END IF;
END $$;
