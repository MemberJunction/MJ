-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612091300__v6.3.x__CompanyIntegrationRun_AnalyticsJSON.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

ALTER TABLE __mj."CompanyIntegrationRun"
ADD COLUMN "AnalyticsJSON" TEXT NULL /* Adds AnalyticsJSON to CompanyIntegrationRun: the typed summary of what the connector did during the run. */;

COMMENT ON COLUMN __mj."CompanyIntegrationRun"."AnalyticsJSON" IS 'JSON summary of what the connector did during this run: HTTP call counts and response times, the result of each object, the cause of a failure, and the differences between the declared metadata and what the source returned. Written one time by the integration engine when the run ends. Holds no URL, no record ID, no query text and no record data.';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6e9ff35c-06e3-46e1-b27e-1128b47cae03' OR ("EntityID" = 'E5238F34-2837-EF11-86D4-6045BDEE16E6' AND "Name" = 'AnalyticsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6e9ff35c-06e3-46e1-b27e-1128b47cae03', 'E5238F34-2837-EF11-86D4-6045BDEE16E6' /* Entity: MJ: Company Integration Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E5238F34-2837-EF11-86D4-6045BDEE16E6'), 'AnalyticsJSON', 'Analytics JSON', 'JSON summary of what the connector did during this run: HTTP call counts and response times, the result of each object, the cause of a failure, and the differences between the declared metadata and what the source returned. Written one time by the integration engine when the run ends. Holds no URL, no record ID, no query text and no record data.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

-- vwCompanyIntegrationRuns is an app-owned base view, which CodeGen does not regenerate. PostgreSQL
-- fixes a view's column list when the view is created, so the new column is appended here.
CREATE OR REPLACE VIEW __mj."vwCompanyIntegrationRuns" AS
SELECT cir."ID",
    cir."CompanyIntegrationID",
    cir."RunByUserID",
    cir."StartedAt",
    cir."EndedAt",
    cir."TotalRecords",
    cir."Comments",
    cir."__mj_CreatedAt",
    cir."__mj_UpdatedAt",
    cir."Status",
    cir."ErrorLog",
    cir."ConfigData",
    cir."ScheduledJobRunID",
    i."Name" AS "Integration",
    c."Name" AS "Company",
    u."Name" AS "RunByUser",
    cir."OwnerToken",
    cir."LeaseExpiresAt",
    cir."HeartbeatAt",
    cir."FenceToken",
    cir."CancelRequestedAt",
    cir."ProgressJSON",
    cir."AnalyticsJSON"
   FROM __mj."CompanyIntegrationRun" cir
     JOIN __mj."CompanyIntegration" ci ON cir."CompanyIntegrationID" = ci."ID"
     JOIN __mj."Company" c ON ci."CompanyID" = c."ID"
     JOIN __mj."User" u ON cir."RunByUserID" = u."ID"
     JOIN __mj."Integration" i ON ci."IntegrationID" = i."ID";

/* Set categories for 7 fields */
/* UPDATE Entity Field Category Info MJ: Company Integration Runs.OwnerToken */
UPDATE __mj."EntityField" SET "Category" = 'Schedule & Status', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '1CFC0CAB-9501-4E75-8895-A1F70201DE2D';
/* UPDATE Entity Field Category Info MJ: Company Integration Runs.LeaseExpiresAt */
UPDATE __mj."EntityField" SET "Category" = 'Schedule & Status', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'C34608A3-BDFB-4931-867C-8A8FFD49C55C';
/* UPDATE Entity Field Category Info MJ: Company Integration Runs.HeartbeatAt */
UPDATE __mj."EntityField" SET "Category" = 'Schedule & Status', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'F9A387A2-964C-4EDA-B959-E2F3C771F9F9';
/* UPDATE Entity Field Category Info MJ: Company Integration Runs.FenceToken */
UPDATE __mj."EntityField" SET "Category" = 'Schedule & Status', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '44DCC259-6252-4A3B-B485-89B0585799AA';
/* UPDATE Entity Field Category Info MJ: Company Integration Runs.CancelRequestedAt */
UPDATE __mj."EntityField" SET "Category" = 'Schedule & Status', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '761351E1-56C1-4D4B-BEEC-DF76BE5A2898';
/* UPDATE Entity Field Category Info MJ: Company Integration Runs.ProgressJSON */
UPDATE __mj."EntityField" SET "Category" = 'Diagnostic Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '1BAED062-E987-4402-BDD5-0AC1FACDD578';
/* UPDATE Entity Field Category Info MJ: Company Integration Runs.AnalyticsJSON */
UPDATE __mj."EntityField" SET "Category" = 'Diagnostic Details', "GeneratedFormSection" = 'Category', "ExtendedType" = 'JSON'
WHERE
  "ID" = '6E9FF35C-06E3-46E1-B27E-1128B47CAE03';

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Company Integration Runs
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
          AND t.relname = 'CompanyIntegrationRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CompanyIntegrationID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_company_integration_run_company_integration_id"
            ON "__mj"."CompanyIntegrationRun" ("CompanyIntegrationID");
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
          AND t.relname = 'CompanyIntegrationRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RunByUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_company_integration_run_run_by_user_id"
            ON "__mj"."CompanyIntegrationRun" ("RunByUserID");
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
          AND t.relname = 'CompanyIntegrationRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ScheduledJobRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_company_integration_run_scheduled_job_run_id"
            ON "__mj"."CompanyIntegrationRun" ("ScheduledJobRunID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Company Integration Runs
-- Item: Permissions for vwCompanyIntegrationRuns
-- ============================================================
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwCompanyIntegrationRuns" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwCompanyIntegrationRuns" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwCompanyIntegrationRuns" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwCompanyIntegrationRuns" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwCompanyIntegrationRuns" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwCompanyIntegrationRuns" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwCompanyIntegrationRuns" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."CompanyIntegrationRun" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwCompanyIntegrationRuns'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."CompanyIntegrationRun" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."CompanyIntegrationRun" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."CompanyIntegrationRun" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Company Integration Runs
-- Item: spCreateCompanyIntegrationRun
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR CompanyIntegrationRun
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateCompanyIntegrationRun'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateCompanyIntegrationRun"(
    p_id UUID DEFAULT NULL,
    p_companyintegrationid UUID DEFAULT NULL,
    p_runbyuserid UUID DEFAULT NULL,
    p_startedat_clear boolean DEFAULT false,
    p_startedat TIMESTAMPTZ DEFAULT NULL,
    p_endedat_clear boolean DEFAULT false,
    p_endedat TIMESTAMPTZ DEFAULT NULL,
    p_totalrecords int DEFAULT NULL,
    p_comments_clear boolean DEFAULT false,
    p_comments TEXT DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_errorlog_clear boolean DEFAULT false,
    p_errorlog TEXT DEFAULT NULL,
    p_configdata_clear boolean DEFAULT false,
    p_configdata TEXT DEFAULT NULL,
    p_scheduledjobrunid_clear boolean DEFAULT false,
    p_scheduledjobrunid UUID DEFAULT NULL,
    p_ownertoken_clear boolean DEFAULT false,
    p_ownertoken UUID DEFAULT NULL,
    p_leaseexpiresat_clear boolean DEFAULT false,
    p_leaseexpiresat TIMESTAMPTZ DEFAULT NULL,
    p_heartbeatat_clear boolean DEFAULT false,
    p_heartbeatat TIMESTAMPTZ DEFAULT NULL,
    p_fencetoken int DEFAULT NULL,
    p_cancelrequestedat_clear boolean DEFAULT false,
    p_cancelrequestedat TIMESTAMPTZ DEFAULT NULL,
    p_progressjson_clear boolean DEFAULT false,
    p_progressjson TEXT DEFAULT NULL,
    p_analyticsjson_clear boolean DEFAULT false,
    p_analyticsjson TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwCompanyIntegrationRuns" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."CompanyIntegrationRun"
        (
            "ID",
            "CompanyIntegrationID",
                "RunByUserID",
                "StartedAt",
                "EndedAt",
                "TotalRecords",
                "Comments",
                "Status",
                "ErrorLog",
                "ConfigData",
                "ScheduledJobRunID",
                "OwnerToken",
                "LeaseExpiresAt",
                "HeartbeatAt",
                "FenceToken",
                "CancelRequestedAt",
                "ProgressJSON",
                "AnalyticsJSON"
        )
    VALUES
        (
            v_new_id,
            p_companyintegrationid,
                p_runbyuserid,
                CASE WHEN p_startedat_clear = true THEN NULL ELSE COALESCE(p_startedat, NULL) END,
                CASE WHEN p_endedat_clear = true THEN NULL ELSE COALESCE(p_endedat, NULL) END,
                p_totalrecords,
                CASE WHEN p_comments_clear = true THEN NULL ELSE COALESCE(p_comments, NULL) END,
                COALESCE(p_status, 'Pending'),
                CASE WHEN p_errorlog_clear = true THEN NULL ELSE COALESCE(p_errorlog, NULL) END,
                CASE WHEN p_configdata_clear = true THEN NULL ELSE COALESCE(p_configdata, NULL) END,
                CASE WHEN p_scheduledjobrunid_clear = true THEN NULL ELSE COALESCE(p_scheduledjobrunid, NULL) END,
                CASE WHEN p_ownertoken_clear = true THEN NULL ELSE COALESCE(p_ownertoken, NULL) END,
                CASE WHEN p_leaseexpiresat_clear = true THEN NULL ELSE COALESCE(p_leaseexpiresat, NULL) END,
                CASE WHEN p_heartbeatat_clear = true THEN NULL ELSE COALESCE(p_heartbeatat, NULL) END,
                COALESCE(p_fencetoken, 0),
                CASE WHEN p_cancelrequestedat_clear = true THEN NULL ELSE COALESCE(p_cancelrequestedat, NULL) END,
                CASE WHEN p_progressjson_clear = true THEN NULL ELSE COALESCE(p_progressjson, NULL) END,
                CASE WHEN p_analyticsjson_clear = true THEN NULL ELSE COALESCE(p_analyticsjson, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwCompanyIntegrationRuns"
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
          AND p.proname = 'spCreateCompanyIntegrationRun'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."CompanyIntegrationRun" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."CompanyIntegrationRun" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateCompanyIntegrationRun" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."CompanyIntegrationRun" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."CompanyIntegrationRun" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateCompanyIntegrationRun" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."CompanyIntegrationRun" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."CompanyIntegrationRun" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Company Integration Runs
-- Item: spUpdateCompanyIntegrationRun
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR CompanyIntegrationRun
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateCompanyIntegrationRun'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateCompanyIntegrationRun"(
    p_id UUID,
    p_companyintegrationid UUID DEFAULT NULL,
    p_runbyuserid UUID DEFAULT NULL,
    p_startedat_clear boolean DEFAULT false,
    p_startedat TIMESTAMPTZ DEFAULT NULL,
    p_endedat_clear boolean DEFAULT false,
    p_endedat TIMESTAMPTZ DEFAULT NULL,
    p_totalrecords int DEFAULT NULL,
    p_comments_clear boolean DEFAULT false,
    p_comments TEXT DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_errorlog_clear boolean DEFAULT false,
    p_errorlog TEXT DEFAULT NULL,
    p_configdata_clear boolean DEFAULT false,
    p_configdata TEXT DEFAULT NULL,
    p_scheduledjobrunid_clear boolean DEFAULT false,
    p_scheduledjobrunid UUID DEFAULT NULL,
    p_ownertoken_clear boolean DEFAULT false,
    p_ownertoken UUID DEFAULT NULL,
    p_leaseexpiresat_clear boolean DEFAULT false,
    p_leaseexpiresat TIMESTAMPTZ DEFAULT NULL,
    p_heartbeatat_clear boolean DEFAULT false,
    p_heartbeatat TIMESTAMPTZ DEFAULT NULL,
    p_fencetoken int DEFAULT NULL,
    p_cancelrequestedat_clear boolean DEFAULT false,
    p_cancelrequestedat TIMESTAMPTZ DEFAULT NULL,
    p_progressjson_clear boolean DEFAULT false,
    p_progressjson TEXT DEFAULT NULL,
    p_analyticsjson_clear boolean DEFAULT false,
    p_analyticsjson TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwCompanyIntegrationRuns" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."CompanyIntegrationRun"
    SET
        "CompanyIntegrationID" = COALESCE(p_companyintegrationid, "CompanyIntegrationID"),
        "RunByUserID" = COALESCE(p_runbyuserid, "RunByUserID"),
        "StartedAt" = CASE WHEN p_startedat_clear = true THEN NULL ELSE COALESCE(p_startedat, "StartedAt") END,
        "EndedAt" = CASE WHEN p_endedat_clear = true THEN NULL ELSE COALESCE(p_endedat, "EndedAt") END,
        "TotalRecords" = COALESCE(p_totalrecords, "TotalRecords"),
        "Comments" = CASE WHEN p_comments_clear = true THEN NULL ELSE COALESCE(p_comments, "Comments") END,
        "Status" = COALESCE(p_status, "Status"),
        "ErrorLog" = CASE WHEN p_errorlog_clear = true THEN NULL ELSE COALESCE(p_errorlog, "ErrorLog") END,
        "ConfigData" = CASE WHEN p_configdata_clear = true THEN NULL ELSE COALESCE(p_configdata, "ConfigData") END,
        "ScheduledJobRunID" = CASE WHEN p_scheduledjobrunid_clear = true THEN NULL ELSE COALESCE(p_scheduledjobrunid, "ScheduledJobRunID") END,
        "OwnerToken" = CASE WHEN p_ownertoken_clear = true THEN NULL ELSE COALESCE(p_ownertoken, "OwnerToken") END,
        "LeaseExpiresAt" = CASE WHEN p_leaseexpiresat_clear = true THEN NULL ELSE COALESCE(p_leaseexpiresat, "LeaseExpiresAt") END,
        "HeartbeatAt" = CASE WHEN p_heartbeatat_clear = true THEN NULL ELSE COALESCE(p_heartbeatat, "HeartbeatAt") END,
        "FenceToken" = COALESCE(p_fencetoken, "FenceToken"),
        "CancelRequestedAt" = CASE WHEN p_cancelrequestedat_clear = true THEN NULL ELSE COALESCE(p_cancelrequestedat, "CancelRequestedAt") END,
        "ProgressJSON" = CASE WHEN p_progressjson_clear = true THEN NULL ELSE COALESCE(p_progressjson, "ProgressJSON") END,
        "AnalyticsJSON" = CASE WHEN p_analyticsjson_clear = true THEN NULL ELSE COALESCE(p_analyticsjson, "AnalyticsJSON") END,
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
    SELECT * FROM "__mj"."vwCompanyIntegrationRuns"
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
          AND p.proname = 'spUpdateCompanyIntegrationRun'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."CompanyIntegrationRun" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."CompanyIntegrationRun" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateCompanyIntegrationRun" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."CompanyIntegrationRun" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "CompanyIntegrationID", "RunByUserID", "StartedAt", "EndedAt", "TotalRecords", "Comments", "Status", "ErrorLog", "ConfigData", "ScheduledJobRunID", "OwnerToken", "LeaseExpiresAt", "HeartbeatAt", "FenceToken", "CancelRequestedAt", "ProgressJSON", "AnalyticsJSON") ON TABLE "__mj"."CompanyIntegrationRun" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateCompanyIntegrationRun" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."CompanyIntegrationRun" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "CompanyIntegrationID", "RunByUserID", "StartedAt", "EndedAt", "TotalRecords", "Comments", "Status", "ErrorLog", "ConfigData", "ScheduledJobRunID", "OwnerToken", "LeaseExpiresAt", "HeartbeatAt", "FenceToken", "CancelRequestedAt", "ProgressJSON", "AnalyticsJSON") ON TABLE "__mj"."CompanyIntegrationRun" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the CompanyIntegrationRun table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_company_integration_run"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_company_integration_run" ON "__mj"."CompanyIntegrationRun";

CREATE TRIGGER "trg_update_company_integration_run"
BEFORE UPDATE ON "__mj"."CompanyIntegrationRun"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_company_integration_run"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Company Integration Runs
-- Item: spDeleteCompanyIntegrationRun
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR CompanyIntegrationRun
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteCompanyIntegrationRun'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteCompanyIntegrationRun"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."CompanyIntegrationRun"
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
          AND p.proname = 'spDeleteCompanyIntegrationRun'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."CompanyIntegrationRun" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."CompanyIntegrationRun" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteCompanyIntegrationRun" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."CompanyIntegrationRun" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."CompanyIntegrationRun" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteCompanyIntegrationRun" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."CompanyIntegrationRun" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."CompanyIntegrationRun" TO "cdp_Integration"';
    END IF;
END $$;
