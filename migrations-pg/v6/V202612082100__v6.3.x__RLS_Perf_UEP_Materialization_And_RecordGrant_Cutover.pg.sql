-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612082100__v6.3.x__RLS_Perf_UEP_Materialization_And_RecordGrant_Cutover.sql
-- Scope:
--   1. Materialize __mj."UserEffectivePrincipal" (internal RLS projection table)
--      + SECURITY DEFINER refresh function + synchronous statement triggers on
--      User, UserRole, Employee, PrincipalGroupMember, and RecordHierarchyClosure
--      + initial backfill + least-privilege grants for mj_rls_bypass.
--   2. Graduate 15 simple owner/broadcast Core entities from LegacyRowFilter to
--      RecordGrant via compiled PG EntityAccessPolicy triggers + idempotent
--      RecordAccessGrant backfill + Entity.RecordAccessModel updates.
--   3. Add Pillar 4 filtered covering indexes on AIAgentRunStep,
--      FileEntityRecordLink, and Conversation.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

-- Temporarily disable FORCE ROW LEVEL SECURITY on __mj base tables for the duration of
-- this migration transaction so non-superuser managed-host owners (without BYPASSRLS) can
-- run backfill queries cleanly; restored at end of file.
CREATE TEMP TABLE _mj_rls_perf_2100_forced_rls (tbl regclass PRIMARY KEY) ON COMMIT DROP;
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.oid::regclass AS tbl
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '__mj'
      AND c.relkind = 'r'
      AND c.relforcerowsecurity = true
  LOOP
    INSERT INTO _mj_rls_perf_2100_forced_rls (tbl) VALUES (r.tbl);
    EXECUTE format('ALTER TABLE %s NO FORCE ROW LEVEL SECURITY', r.tbl);
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 1. Materialized __mj."UserEffectivePrincipal" Table, Grants, Refresh Fn, Triggers
-- -----------------------------------------------------------------------------
CREATE TABLE __mj."UserEffectivePrincipal" (
    "UserID"            UUID NOT NULL,
    "PrincipalType"     VARCHAR(50) NOT NULL,
    "PrincipalID"       UUID NOT NULL,
    "MaxVisibilityTier" SMALLINT NOT NULL,
    "ViaHierarchy"      BOOLEAN NOT NULL,
    "ExpiresAt"         TIMESTAMPTZ NULL,
    CONSTRAINT "PK_UserEffectivePrincipal" PRIMARY KEY (
        "UserID", "PrincipalType", "PrincipalID", "MaxVisibilityTier", "ViaHierarchy"
    )
);

COMMENT ON TABLE __mj."UserEffectivePrincipal" IS 'Internal materialized RLS projection of effective security principals per user (8-branch equivalent of vwUserEffectivePrincipals), synchronously maintained by triggers on User, UserRole, Employee, PrincipalGroupMember, and RecordHierarchyClosure.';
COMMENT ON COLUMN __mj."UserEffectivePrincipal"."UserID" IS 'User ID holding this effective principal.';
COMMENT ON COLUMN __mj."UserEffectivePrincipal"."PrincipalType" IS 'Principal category (User, Role, Employee, Company, Group, Person, etc.).';
COMMENT ON COLUMN __mj."UserEffectivePrincipal"."PrincipalID" IS 'UUID of the effective principal.';
COMMENT ON COLUMN __mj."UserEffectivePrincipal"."MaxVisibilityTier" IS 'Maximum visibility tier (0..3) permitted via this principal.';
COMMENT ON COLUMN __mj."UserEffectivePrincipal"."ViaHierarchy" IS 'TRUE when derived transitively through a hierarchy closure (Depth > 0); FALSE when direct.';
COMMENT ON COLUMN __mj."UserEffectivePrincipal"."ExpiresAt" IS 'Optional UTC expiration timestamp; NULL means non-expiring (permanent path wins over expiring path during coalescing).';

REVOKE ALL ON __mj."UserEffectivePrincipal" FROM PUBLIC, "cdp_UI", "cdp_Developer", "cdp_Integration";
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON __mj."UserEffectivePrincipal" TO mj_rls_bypass;
        GRANT SELECT ON __mj."User" TO mj_rls_bypass;
        GRANT SELECT ON __mj."UserRole" TO mj_rls_bypass;
        GRANT SELECT ON __mj."Employee" TO mj_rls_bypass;
    END IF;
END $$;

CREATE OR REPLACE FUNCTION __mj."fn_mj_rls_refresh_user_effective_principals"(p_user_ids UUID[] DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_full_rebuild BOOLEAN := (p_user_ids IS NULL);
    v_targets UUID[];
BEGIN
    IF NOT v_full_rebuild THEN
        SELECT ARRAY(
            SELECT DISTINCT uid
            FROM unnest(p_user_ids) AS uid
            WHERE uid IS NOT NULL
              AND uid <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'::uuid
        ) INTO v_targets;

        IF v_targets IS NULL OR COALESCE(array_length(v_targets, 1), 0) = 0 THEN
            RETURN;
        END IF;

        DELETE FROM __mj."UserEffectivePrincipal" AS uep
        WHERE uep."UserID" = ANY(v_targets);
    ELSE
        DELETE FROM __mj."UserEffectivePrincipal";
    END IF;

    WITH raw_principals AS (
        -- 1. Direct User Identity (Tier 0, Direct)
        SELECT
            u."ID" AS "UserID",
            CAST('User' AS VARCHAR(50)) AS "PrincipalType",
            u."ID" AS "PrincipalID",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "ViaHierarchy",
            CAST(NULL AS TIMESTAMPTZ) AS "ExpiresAt"
        FROM __mj."User" AS u
        WHERE u."ID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'::uuid
          AND (v_full_rebuild OR u."ID" = ANY(v_targets))

        UNION ALL

        -- 2. Direct Assigned Roles (Tier 1, Direct)
        SELECT
            ur."UserID" AS "UserID",
            CAST('Role' AS VARCHAR(50)) AS "PrincipalType",
            ur."RoleID" AS "PrincipalID",
            CAST(1 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "ViaHierarchy",
            CAST(NULL AS TIMESTAMPTZ) AS "ExpiresAt"
        FROM __mj."UserRole" AS ur
        WHERE ur."UserID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'::uuid
          AND (v_full_rebuild OR ur."UserID" = ANY(v_targets))

        UNION ALL

        -- 3. Employee + Reporting-Chain Subordinates
        SELECT
            u."ID" AS "UserID",
            CAST('Employee' AS VARCHAR(50)) AS "PrincipalType",
            rhc."DescendantUUID" AS "PrincipalID",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            (rhc."Depth" > 0) AS "ViaHierarchy",
            CAST(NULL AS TIMESTAMPTZ) AS "ExpiresAt"
        FROM __mj."User" AS u
        INNER JOIN __mj."RecordHierarchyClosure" AS rhc
            ON rhc."EntityID" = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'::uuid
           AND rhc."InheritanceScope" = 'Reporting'
           AND rhc."AncestorUUID" = u."EmployeeID"
        WHERE u."EmployeeID" IS NOT NULL
          AND u."ID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'::uuid
          AND rhc."DescendantUUID" IS NOT NULL
          AND (v_full_rebuild OR u."ID" = ANY(v_targets))

        UNION ALL

        -- 4. Subordinate User Identities via Employee Reporting Chain
        SELECT
            u."ID" AS "UserID",
            CAST('User' AS VARCHAR(50)) AS "PrincipalType",
            sub_u."ID" AS "PrincipalID",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            TRUE AS "ViaHierarchy",
            CAST(NULL AS TIMESTAMPTZ) AS "ExpiresAt"
        FROM __mj."User" AS u
        INNER JOIN __mj."RecordHierarchyClosure" AS rhc
            ON rhc."EntityID" = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'::uuid
           AND rhc."InheritanceScope" = 'Reporting'
           AND rhc."AncestorUUID" = u."EmployeeID"
           AND rhc."Depth" > 0
        INNER JOIN __mj."User" AS sub_u
            ON sub_u."EmployeeID" = rhc."DescendantUUID"
        WHERE u."EmployeeID" IS NOT NULL
          AND u."ID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'::uuid
          AND sub_u."ID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'::uuid
          AND (v_full_rebuild OR u."ID" = ANY(v_targets))

        UNION ALL

        -- 5. Active Employee Company Boundary (Tier 1, Direct)
        SELECT
            u."ID" AS "UserID",
            CAST('Company' AS VARCHAR(50)) AS "PrincipalType",
            e."CompanyID" AS "PrincipalID",
            CAST(1 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "ViaHierarchy",
            CAST(NULL AS TIMESTAMPTZ) AS "ExpiresAt"
        FROM __mj."User" AS u
        INNER JOIN __mj."Employee" AS e
            ON e."ID" = u."EmployeeID"
        WHERE u."EmployeeID" IS NOT NULL
          AND u."ID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'::uuid
          AND e."Active" = TRUE
          AND e."CompanyID" IS NOT NULL
          AND (v_full_rebuild OR u."ID" = ANY(v_targets))

        UNION ALL

        -- 6. Unified User Group / Org / Space / Committee / Person Memberships
        SELECT
            pgm."MemberID" AS "UserID",
            pgm."PrincipalType" AS "PrincipalType",
            COALESCE(rhc."DescendantUUID", pgm."PrincipalID") AS "PrincipalID",
            pgm."TierLevel" AS "MaxVisibilityTier",
            (COALESCE(rhc."Depth", 0) > 0) AS "ViaHierarchy",
            pgm."ExpiresAt" AS "ExpiresAt"
        FROM __mj."PrincipalGroupMember" AS pgm
        LEFT JOIN __mj."RecordHierarchyClosure" AS rhc
            ON pgm."PrincipalHierarchyEntityID" IS NOT NULL
           AND rhc."EntityID" = pgm."PrincipalHierarchyEntityID"
           AND rhc."InheritanceScope" = COALESCE(pgm."PrincipalHierarchyScope", 'Default')
           AND rhc."AncestorUUID" = pgm."PrincipalID"
        WHERE pgm."MemberType" = 'User'
          AND pgm."MemberID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'::uuid
          AND pgm."IsActive" = TRUE
          AND COALESCE(rhc."DescendantUUID", pgm."PrincipalID") IS NOT NULL
          AND (v_full_rebuild OR pgm."MemberID" = ANY(v_targets))

        UNION ALL

        -- 7. Role-Based Group / Org / Space / Queue Memberships
        SELECT
            ur."UserID" AS "UserID",
            pgm."PrincipalType" AS "PrincipalType",
            COALESCE(rhc."DescendantUUID", pgm."PrincipalID") AS "PrincipalID",
            pgm."TierLevel" AS "MaxVisibilityTier",
            (COALESCE(rhc."Depth", 0) > 0) AS "ViaHierarchy",
            pgm."ExpiresAt" AS "ExpiresAt"
        FROM __mj."UserRole" AS ur
        INNER JOIN __mj."PrincipalGroupMember" AS pgm
            ON pgm."MemberType" = 'Role'
           AND pgm."MemberID" = ur."RoleID"
           AND pgm."IsActive" = TRUE
        LEFT JOIN __mj."RecordHierarchyClosure" AS rhc
            ON pgm."PrincipalHierarchyEntityID" IS NOT NULL
           AND rhc."EntityID" = pgm."PrincipalHierarchyEntityID"
           AND rhc."InheritanceScope" = COALESCE(pgm."PrincipalHierarchyScope", 'Default')
           AND rhc."AncestorUUID" = pgm."PrincipalID"
        WHERE ur."UserID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'::uuid
          AND COALESCE(rhc."DescendantUUID", pgm."PrincipalID") IS NOT NULL
          AND (v_full_rebuild OR ur."UserID" = ANY(v_targets))

        UNION ALL

        -- 8. Subordinate User Identities via Person Reporting Chain
        SELECT
            mgr_pgm."MemberID" AS "UserID",
            CAST('User' AS VARCHAR(50)) AS "PrincipalType",
            sub_pgm."MemberID" AS "PrincipalID",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            TRUE AS "ViaHierarchy",
            CASE
                WHEN mgr_pgm."ExpiresAt" IS NULL THEN sub_pgm."ExpiresAt"
                WHEN sub_pgm."ExpiresAt" IS NULL THEN mgr_pgm."ExpiresAt"
                WHEN mgr_pgm."ExpiresAt" <= sub_pgm."ExpiresAt" THEN mgr_pgm."ExpiresAt"
                ELSE sub_pgm."ExpiresAt"
            END AS "ExpiresAt"
        FROM __mj."PrincipalGroupMember" AS mgr_pgm
        INNER JOIN __mj."RecordHierarchyClosure" AS rhc
            ON mgr_pgm."PrincipalHierarchyEntityID" IS NOT NULL
           AND rhc."EntityID" = mgr_pgm."PrincipalHierarchyEntityID"
           AND rhc."InheritanceScope" = 'Reporting'
           AND rhc."AncestorUUID" = mgr_pgm."PrincipalID"
           AND rhc."Depth" > 0
        INNER JOIN __mj."PrincipalGroupMember" AS sub_pgm
            ON sub_pgm."PrincipalType" = mgr_pgm."PrincipalType"
           AND sub_pgm."PrincipalID" = rhc."DescendantUUID"
           AND sub_pgm."MemberType" = 'User'
           AND sub_pgm."MemberID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'::uuid
           AND sub_pgm."IsActive" = TRUE
        WHERE mgr_pgm."PrincipalType" = 'Person'
          AND mgr_pgm."MemberType" = 'User'
          AND mgr_pgm."MemberID" <> '273910DF-28F1-45C1-A8F8-6E9AD8E5F008'::uuid
          AND mgr_pgm."IsActive" = TRUE
          AND (v_full_rebuild OR mgr_pgm."MemberID" = ANY(v_targets))
    )
    INSERT INTO __mj."UserEffectivePrincipal"
        ("UserID", "PrincipalType", "PrincipalID", "MaxVisibilityTier", "ViaHierarchy", "ExpiresAt")
    SELECT
        rp."UserID",
        rp."PrincipalType",
        rp."PrincipalID",
        rp."MaxVisibilityTier",
        rp."ViaHierarchy",
        CASE
            WHEN BOOL_OR(rp."ExpiresAt" IS NULL) THEN NULL
            ELSE MAX(rp."ExpiresAt")
        END AS "ExpiresAt"
    FROM raw_principals AS rp
    GROUP BY rp."UserID", rp."PrincipalType", rp."PrincipalID", rp."MaxVisibilityTier", rp."ViaHierarchy";
END;
$fn$;

REVOKE ALL ON FUNCTION __mj."fn_mj_rls_refresh_user_effective_principals"(UUID[]) FROM PUBLIC, "cdp_UI", "cdp_Developer", "cdp_Integration";

-- Sync Trigger 1: User -> UserEffectivePrincipal
CREATE OR REPLACE FUNCTION __mj."trgUser_SyncUserEffectivePrincipal_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_user_ids UUID[];
    v_emp_ids UUID[];
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT ARRAY(SELECT DISTINCT n."ID" FROM new_tbl AS n WHERE n."ID" IS NOT NULL),
               ARRAY(SELECT DISTINCT n."EmployeeID" FROM new_tbl AS n WHERE n."EmployeeID" IS NOT NULL)
          INTO v_user_ids, v_emp_ids;
    ELSIF TG_OP = 'DELETE' THEN
        SELECT ARRAY(SELECT DISTINCT o."ID" FROM old_tbl AS o WHERE o."ID" IS NOT NULL),
               ARRAY(SELECT DISTINCT o."EmployeeID" FROM old_tbl AS o WHERE o."EmployeeID" IS NOT NULL)
          INTO v_user_ids, v_emp_ids;
    ELSE
        IF NOT EXISTS (
            SELECT 1
            FROM new_tbl AS n
            INNER JOIN old_tbl AS o ON o."ID" = n."ID"
            WHERE n."EmployeeID" IS DISTINCT FROM o."EmployeeID"
        ) THEN
            RETURN NULL;
        END IF;
        SELECT ARRAY(
            SELECT DISTINCT uid FROM (
                SELECT n."ID" AS uid FROM new_tbl AS n
                UNION
                SELECT o."ID" AS uid FROM old_tbl AS o
            ) s WHERE uid IS NOT NULL
        ),
        ARRAY(
            SELECT DISTINCT eid FROM (
                SELECT n."EmployeeID" AS eid FROM new_tbl AS n WHERE n."EmployeeID" IS NOT NULL
                UNION
                SELECT o."EmployeeID" AS eid FROM old_tbl AS o WHERE o."EmployeeID" IS NOT NULL
            ) s
        ) INTO v_user_ids, v_emp_ids;
    END IF;

    IF v_emp_ids IS NOT NULL AND COALESCE(array_length(v_emp_ids, 1), 0) > 0 THEN
        SELECT ARRAY(
            SELECT DISTINCT uid FROM (
                SELECT unnest(COALESCE(v_user_ids, ARRAY[]::UUID[])) AS uid
                UNION
                SELECT mgr."ID" AS uid
                FROM __mj."RecordHierarchyClosure" AS rhc
                INNER JOIN __mj."User" AS mgr ON mgr."EmployeeID" = rhc."AncestorUUID"
                WHERE rhc."EntityID" = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'::uuid
                  AND rhc."InheritanceScope" = 'Reporting'
                  AND rhc."DescendantUUID" = ANY(v_emp_ids)
                  AND rhc."Depth" > 0
            ) s WHERE uid IS NOT NULL
        ) INTO v_user_ids;
    END IF;

    IF v_user_ids IS NOT NULL AND COALESCE(array_length(v_user_ids, 1), 0) > 0 THEN
        PERFORM __mj."fn_mj_rls_refresh_user_effective_principals"(v_user_ids);
    END IF;
    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgUser_SyncUserEffectivePrincipal_ins" ON __mj."User";
DROP TRIGGER IF EXISTS "trgUser_SyncUserEffectivePrincipal_upd" ON __mj."User";
DROP TRIGGER IF EXISTS "trgUser_SyncUserEffectivePrincipal_del" ON __mj."User";
CREATE TRIGGER "trgUser_SyncUserEffectivePrincipal_ins" AFTER INSERT ON __mj."User" REFERENCING NEW TABLE AS new_tbl FOR EACH STATEMENT EXECUTE FUNCTION __mj."trgUser_SyncUserEffectivePrincipal_func"();
CREATE TRIGGER "trgUser_SyncUserEffectivePrincipal_upd" AFTER UPDATE ON __mj."User" REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl FOR EACH STATEMENT EXECUTE FUNCTION __mj."trgUser_SyncUserEffectivePrincipal_func"();
CREATE TRIGGER "trgUser_SyncUserEffectivePrincipal_del" AFTER DELETE ON __mj."User" REFERENCING OLD TABLE AS old_tbl FOR EACH STATEMENT EXECUTE FUNCTION __mj."trgUser_SyncUserEffectivePrincipal_func"();

-- Sync Trigger 2: UserRole -> UserEffectivePrincipal
CREATE OR REPLACE FUNCTION __mj."trgUserRole_SyncUserEffectivePrincipal_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_user_ids UUID[];
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT ARRAY(SELECT DISTINCT n."UserID" FROM new_tbl AS n WHERE n."UserID" IS NOT NULL) INTO v_user_ids;
    ELSIF TG_OP = 'DELETE' THEN
        SELECT ARRAY(SELECT DISTINCT o."UserID" FROM old_tbl AS o WHERE o."UserID" IS NOT NULL) INTO v_user_ids;
    ELSE
        SELECT ARRAY(
            SELECT DISTINCT uid FROM (
                SELECT n."UserID" AS uid FROM new_tbl AS n
                UNION
                SELECT o."UserID" AS uid FROM old_tbl AS o
            ) s WHERE uid IS NOT NULL
        ) INTO v_user_ids;
    END IF;

    IF v_user_ids IS NOT NULL AND COALESCE(array_length(v_user_ids, 1), 0) > 0 THEN
        PERFORM __mj."fn_mj_rls_refresh_user_effective_principals"(v_user_ids);
    END IF;
    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgUserRole_SyncUserEffectivePrincipal_ins" ON __mj."UserRole";
DROP TRIGGER IF EXISTS "trgUserRole_SyncUserEffectivePrincipal_upd" ON __mj."UserRole";
DROP TRIGGER IF EXISTS "trgUserRole_SyncUserEffectivePrincipal_del" ON __mj."UserRole";
CREATE TRIGGER "trgUserRole_SyncUserEffectivePrincipal_ins" AFTER INSERT ON __mj."UserRole" REFERENCING NEW TABLE AS new_tbl FOR EACH STATEMENT EXECUTE FUNCTION __mj."trgUserRole_SyncUserEffectivePrincipal_func"();
CREATE TRIGGER "trgUserRole_SyncUserEffectivePrincipal_upd" AFTER UPDATE ON __mj."UserRole" REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl FOR EACH STATEMENT EXECUTE FUNCTION __mj."trgUserRole_SyncUserEffectivePrincipal_func"();
CREATE TRIGGER "trgUserRole_SyncUserEffectivePrincipal_del" AFTER DELETE ON __mj."UserRole" REFERENCING OLD TABLE AS old_tbl FOR EACH STATEMENT EXECUTE FUNCTION __mj."trgUserRole_SyncUserEffectivePrincipal_func"();

-- Sync Trigger 3: Employee -> UserEffectivePrincipal
CREATE OR REPLACE FUNCTION __mj."trgEmployee_SyncUserEffectivePrincipal_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_emp_ids UUID[];
    v_user_ids UUID[];
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT ARRAY(SELECT DISTINCT n."ID" FROM new_tbl AS n WHERE n."ID" IS NOT NULL) INTO v_emp_ids;
    ELSIF TG_OP = 'DELETE' THEN
        SELECT ARRAY(SELECT DISTINCT o."ID" FROM old_tbl AS o WHERE o."ID" IS NOT NULL) INTO v_emp_ids;
    ELSE
        IF NOT EXISTS (
            SELECT 1
            FROM new_tbl AS n
            INNER JOIN old_tbl AS o ON o."ID" = n."ID"
            WHERE n."CompanyID" IS DISTINCT FROM o."CompanyID"
               OR n."Active" IS DISTINCT FROM o."Active"
        ) THEN
            RETURN NULL;
        END IF;
        SELECT ARRAY(
            SELECT DISTINCT eid FROM (
                SELECT n."ID" AS eid FROM new_tbl AS n
                UNION
                SELECT o."ID" AS eid FROM old_tbl AS o
            ) s WHERE eid IS NOT NULL
        ) INTO v_emp_ids;
    END IF;

    IF v_emp_ids IS NULL OR COALESCE(array_length(v_emp_ids, 1), 0) = 0 THEN
        RETURN NULL;
    END IF;

    SELECT ARRAY(SELECT DISTINCT u."ID" FROM __mj."User" AS u WHERE u."EmployeeID" = ANY(v_emp_ids)) INTO v_user_ids;
    IF v_user_ids IS NOT NULL AND COALESCE(array_length(v_user_ids, 1), 0) > 0 THEN
        PERFORM __mj."fn_mj_rls_refresh_user_effective_principals"(v_user_ids);
    END IF;
    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgEmployee_SyncUserEffectivePrincipal_ins" ON __mj."Employee";
DROP TRIGGER IF EXISTS "trgEmployee_SyncUserEffectivePrincipal_upd" ON __mj."Employee";
DROP TRIGGER IF EXISTS "trgEmployee_SyncUserEffectivePrincipal_del" ON __mj."Employee";
CREATE TRIGGER "trgEmployee_SyncUserEffectivePrincipal_ins" AFTER INSERT ON __mj."Employee" REFERENCING NEW TABLE AS new_tbl FOR EACH STATEMENT EXECUTE FUNCTION __mj."trgEmployee_SyncUserEffectivePrincipal_func"();
CREATE TRIGGER "trgEmployee_SyncUserEffectivePrincipal_upd" AFTER UPDATE ON __mj."Employee" REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl FOR EACH STATEMENT EXECUTE FUNCTION __mj."trgEmployee_SyncUserEffectivePrincipal_func"();
CREATE TRIGGER "trgEmployee_SyncUserEffectivePrincipal_del" AFTER DELETE ON __mj."Employee" REFERENCING OLD TABLE AS old_tbl FOR EACH STATEMENT EXECUTE FUNCTION __mj."trgEmployee_SyncUserEffectivePrincipal_func"();

-- Sync Trigger 4: PrincipalGroupMember -> UserEffectivePrincipal
CREATE OR REPLACE FUNCTION __mj."trgPrincipalGroupMember_SyncUserEffectivePrincipal_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_user_ids UUID[];
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT ARRAY(
            SELECT DISTINCT uid FROM (
                SELECT n."MemberID" AS uid FROM new_tbl AS n WHERE n."MemberType" = 'User'
                UNION
                SELECT ur."UserID" AS uid FROM new_tbl AS n INNER JOIN __mj."UserRole" AS ur ON n."MemberType" = 'Role' AND ur."RoleID" = n."MemberID"
                UNION
                SELECT mgr."MemberID" AS uid
                FROM new_tbl AS n
                INNER JOIN __mj."RecordHierarchyClosure" AS rhc
                    ON n."PrincipalType" = 'Person' AND n."MemberType" = 'User'
                   AND rhc."InheritanceScope" = 'Reporting' AND rhc."DescendantUUID" = n."PrincipalID" AND rhc."Depth" > 0
                INNER JOIN __mj."PrincipalGroupMember" AS mgr
                    ON mgr."PrincipalType" = 'Person' AND mgr."MemberType" = 'User'
                   AND mgr."PrincipalHierarchyEntityID" = rhc."EntityID" AND mgr."PrincipalID" = rhc."AncestorUUID"
            ) s WHERE uid IS NOT NULL
        ) INTO v_user_ids;
    ELSIF TG_OP = 'DELETE' THEN
        SELECT ARRAY(
            SELECT DISTINCT uid FROM (
                SELECT o."MemberID" AS uid FROM old_tbl AS o WHERE o."MemberType" = 'User'
                UNION
                SELECT ur."UserID" AS uid FROM old_tbl AS o INNER JOIN __mj."UserRole" AS ur ON o."MemberType" = 'Role' AND ur."RoleID" = o."MemberID"
                UNION
                SELECT mgr."MemberID" AS uid
                FROM old_tbl AS o
                INNER JOIN __mj."RecordHierarchyClosure" AS rhc
                    ON o."PrincipalType" = 'Person' AND o."MemberType" = 'User'
                   AND rhc."InheritanceScope" = 'Reporting' AND rhc."DescendantUUID" = o."PrincipalID" AND rhc."Depth" > 0
                INNER JOIN __mj."PrincipalGroupMember" AS mgr
                    ON mgr."PrincipalType" = 'Person' AND mgr."MemberType" = 'User'
                   AND mgr."PrincipalHierarchyEntityID" = rhc."EntityID" AND mgr."PrincipalID" = rhc."AncestorUUID"
            ) s WHERE uid IS NOT NULL
        ) INTO v_user_ids;
    ELSE
        SELECT ARRAY(
            SELECT DISTINCT uid FROM (
                SELECT c."MemberID" AS uid FROM (
                    SELECT "MemberType", "MemberID", "PrincipalType", "PrincipalID" FROM new_tbl
                    UNION
                    SELECT "MemberType", "MemberID", "PrincipalType", "PrincipalID" FROM old_tbl
                ) AS c WHERE c."MemberType" = 'User'
                UNION
                SELECT ur."UserID" AS uid FROM (
                    SELECT "MemberType", "MemberID" FROM new_tbl
                    UNION
                    SELECT "MemberType", "MemberID" FROM old_tbl
                ) AS c INNER JOIN __mj."UserRole" AS ur ON c."MemberType" = 'Role' AND ur."RoleID" = c."MemberID"
                UNION
                SELECT mgr."MemberID" AS uid FROM (
                    SELECT "MemberType", "PrincipalType", "PrincipalID" FROM new_tbl
                    UNION
                    SELECT "MemberType", "PrincipalType", "PrincipalID" FROM old_tbl
                ) AS c
                INNER JOIN __mj."RecordHierarchyClosure" AS rhc
                    ON c."PrincipalType" = 'Person' AND c."MemberType" = 'User'
                   AND rhc."InheritanceScope" = 'Reporting' AND rhc."DescendantUUID" = c."PrincipalID" AND rhc."Depth" > 0
                INNER JOIN __mj."PrincipalGroupMember" AS mgr
                    ON mgr."PrincipalType" = 'Person' AND mgr."MemberType" = 'User'
                   AND mgr."PrincipalHierarchyEntityID" = rhc."EntityID" AND mgr."PrincipalID" = rhc."AncestorUUID"
            ) s WHERE uid IS NOT NULL
        ) INTO v_user_ids;
    END IF;

    IF v_user_ids IS NOT NULL AND COALESCE(array_length(v_user_ids, 1), 0) > 0 THEN
        PERFORM __mj."fn_mj_rls_refresh_user_effective_principals"(v_user_ids);
    END IF;
    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgPrincipalGroupMember_SyncUserEffectivePrincipal_ins" ON __mj."PrincipalGroupMember";
DROP TRIGGER IF EXISTS "trgPrincipalGroupMember_SyncUserEffectivePrincipal_upd" ON __mj."PrincipalGroupMember";
DROP TRIGGER IF EXISTS "trgPrincipalGroupMember_SyncUserEffectivePrincipal_del" ON __mj."PrincipalGroupMember";
CREATE TRIGGER "trgPrincipalGroupMember_SyncUserEffectivePrincipal_ins" AFTER INSERT ON __mj."PrincipalGroupMember" REFERENCING NEW TABLE AS new_tbl FOR EACH STATEMENT EXECUTE FUNCTION __mj."trgPrincipalGroupMember_SyncUserEffectivePrincipal_func"();
CREATE TRIGGER "trgPrincipalGroupMember_SyncUserEffectivePrincipal_upd" AFTER UPDATE ON __mj."PrincipalGroupMember" REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl FOR EACH STATEMENT EXECUTE FUNCTION __mj."trgPrincipalGroupMember_SyncUserEffectivePrincipal_func"();
CREATE TRIGGER "trgPrincipalGroupMember_SyncUserEffectivePrincipal_del" AFTER DELETE ON __mj."PrincipalGroupMember" REFERENCING OLD TABLE AS old_tbl FOR EACH STATEMENT EXECUTE FUNCTION __mj."trgPrincipalGroupMember_SyncUserEffectivePrincipal_func"();

-- Sync Trigger 5: RecordHierarchyClosure -> UserEffectivePrincipal
CREATE OR REPLACE FUNCTION __mj."trgRecordHierarchyClosure_SyncUserEffectivePrincipal_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_user_ids UUID[];
BEGIN
    IF TG_OP = 'INSERT' THEN
        WITH changed AS (
            SELECT DISTINCT "EntityID", "InheritanceScope", "AncestorUUID" FROM new_tbl WHERE "AncestorUUID" IS NOT NULL
        )
        SELECT ARRAY(
            SELECT DISTINCT uid FROM (
                SELECT u."ID" AS uid FROM changed c INNER JOIN __mj."User" u ON c."EntityID" = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'::uuid AND c."InheritanceScope" = 'Reporting' AND u."EmployeeID" = c."AncestorUUID"
                UNION
                SELECT pgm."MemberID" AS uid FROM changed c INNER JOIN __mj."PrincipalGroupMember" pgm ON pgm."MemberType" = 'User' AND pgm."PrincipalHierarchyEntityID" = c."EntityID" AND pgm."PrincipalID" = c."AncestorUUID" AND (COALESCE(pgm."PrincipalHierarchyScope", 'Default') = c."InheritanceScope" OR (pgm."PrincipalType" = 'Person' AND c."InheritanceScope" = 'Reporting'))
                UNION
                SELECT ur."UserID" AS uid FROM changed c INNER JOIN __mj."PrincipalGroupMember" pgm ON pgm."MemberType" = 'Role' AND pgm."PrincipalHierarchyEntityID" = c."EntityID" AND pgm."PrincipalID" = c."AncestorUUID" AND COALESCE(pgm."PrincipalHierarchyScope", 'Default') = c."InheritanceScope" INNER JOIN __mj."UserRole" ur ON ur."RoleID" = pgm."MemberID"
            ) s WHERE uid IS NOT NULL
        ) INTO v_user_ids;
    ELSIF TG_OP = 'DELETE' THEN
        WITH changed AS (
            SELECT DISTINCT "EntityID", "InheritanceScope", "AncestorUUID" FROM old_tbl WHERE "AncestorUUID" IS NOT NULL
        )
        SELECT ARRAY(
            SELECT DISTINCT uid FROM (
                SELECT u."ID" AS uid FROM changed c INNER JOIN __mj."User" u ON c."EntityID" = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'::uuid AND c."InheritanceScope" = 'Reporting' AND u."EmployeeID" = c."AncestorUUID"
                UNION
                SELECT pgm."MemberID" AS uid FROM changed c INNER JOIN __mj."PrincipalGroupMember" pgm ON pgm."MemberType" = 'User' AND pgm."PrincipalHierarchyEntityID" = c."EntityID" AND pgm."PrincipalID" = c."AncestorUUID" AND (COALESCE(pgm."PrincipalHierarchyScope", 'Default') = c."InheritanceScope" OR (pgm."PrincipalType" = 'Person' AND c."InheritanceScope" = 'Reporting'))
                UNION
                SELECT ur."UserID" AS uid FROM changed c INNER JOIN __mj."PrincipalGroupMember" pgm ON pgm."MemberType" = 'Role' AND pgm."PrincipalHierarchyEntityID" = c."EntityID" AND pgm."PrincipalID" = c."AncestorUUID" AND COALESCE(pgm."PrincipalHierarchyScope", 'Default') = c."InheritanceScope" INNER JOIN __mj."UserRole" ur ON ur."RoleID" = pgm."MemberID"
            ) s WHERE uid IS NOT NULL
        ) INTO v_user_ids;
    ELSE
        WITH changed AS (
            SELECT DISTINCT "EntityID", "InheritanceScope", "AncestorUUID" FROM new_tbl WHERE "AncestorUUID" IS NOT NULL
            UNION
            SELECT DISTINCT "EntityID", "InheritanceScope", "AncestorUUID" FROM old_tbl WHERE "AncestorUUID" IS NOT NULL
        )
        SELECT ARRAY(
            SELECT DISTINCT uid FROM (
                SELECT u."ID" AS uid FROM changed c INNER JOIN __mj."User" u ON c."EntityID" = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'::uuid AND c."InheritanceScope" = 'Reporting' AND u."EmployeeID" = c."AncestorUUID"
                UNION
                SELECT pgm."MemberID" AS uid FROM changed c INNER JOIN __mj."PrincipalGroupMember" pgm ON pgm."MemberType" = 'User' AND pgm."PrincipalHierarchyEntityID" = c."EntityID" AND pgm."PrincipalID" = c."AncestorUUID" AND (COALESCE(pgm."PrincipalHierarchyScope", 'Default') = c."InheritanceScope" OR (pgm."PrincipalType" = 'Person' AND c."InheritanceScope" = 'Reporting'))
                UNION
                SELECT ur."UserID" AS uid FROM changed c INNER JOIN __mj."PrincipalGroupMember" pgm ON pgm."MemberType" = 'Role' AND pgm."PrincipalHierarchyEntityID" = c."EntityID" AND pgm."PrincipalID" = c."AncestorUUID" AND COALESCE(pgm."PrincipalHierarchyScope", 'Default') = c."InheritanceScope" INNER JOIN __mj."UserRole" ur ON ur."RoleID" = pgm."MemberID"
            ) s WHERE uid IS NOT NULL
        ) INTO v_user_ids;
    END IF;

    IF v_user_ids IS NOT NULL AND COALESCE(array_length(v_user_ids, 1), 0) > 0 THEN
        PERFORM __mj."fn_mj_rls_refresh_user_effective_principals"(v_user_ids);
    END IF;
    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgRecordHierarchyClosure_SyncUserEffectivePrincipal_ins" ON __mj."RecordHierarchyClosure";
DROP TRIGGER IF EXISTS "trgRecordHierarchyClosure_SyncUserEffectivePrincipal_upd" ON __mj."RecordHierarchyClosure";
DROP TRIGGER IF EXISTS "trgRecordHierarchyClosure_SyncUserEffectivePrincipal_del" ON __mj."RecordHierarchyClosure";
CREATE TRIGGER "trgRecordHierarchyClosure_SyncUserEffectivePrincipal_ins" AFTER INSERT ON __mj."RecordHierarchyClosure" REFERENCING NEW TABLE AS new_tbl FOR EACH STATEMENT EXECUTE FUNCTION __mj."trgRecordHierarchyClosure_SyncUserEffectivePrincipal_func"();
CREATE TRIGGER "trgRecordHierarchyClosure_SyncUserEffectivePrincipal_upd" AFTER UPDATE ON __mj."RecordHierarchyClosure" REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl FOR EACH STATEMENT EXECUTE FUNCTION __mj."trgRecordHierarchyClosure_SyncUserEffectivePrincipal_func"();
CREATE TRIGGER "trgRecordHierarchyClosure_SyncUserEffectivePrincipal_del" AFTER DELETE ON __mj."RecordHierarchyClosure" REFERENCING OLD TABLE AS old_tbl FOR EACH STATEMENT EXECUTE FUNCTION __mj."trgRecordHierarchyClosure_SyncUserEffectivePrincipal_func"();

-- Transfer UEP refresh & sync trigger function ownership to mj_rls_bypass when permitted
DO $mj_rls_uep_priv$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT USAGE ON SCHEMA __mj TO "mj_rls_bypass";
        GRANT SELECT, INSERT, UPDATE, DELETE ON __mj."UserEffectivePrincipal" TO "mj_rls_bypass";
        GRANT SELECT ON __mj."User", __mj."UserRole", __mj."Employee", __mj."PrincipalGroupMember", __mj."RecordHierarchyClosure" TO "mj_rls_bypass";
        IF pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
            ALTER FUNCTION __mj."fn_mj_rls_refresh_user_effective_principals"(UUID[]) OWNER TO "mj_rls_bypass";
            ALTER FUNCTION __mj."trgUser_SyncUserEffectivePrincipal_func"() OWNER TO "mj_rls_bypass";
            ALTER FUNCTION __mj."trgUserRole_SyncUserEffectivePrincipal_func"() OWNER TO "mj_rls_bypass";
            ALTER FUNCTION __mj."trgEmployee_SyncUserEffectivePrincipal_func"() OWNER TO "mj_rls_bypass";
            ALTER FUNCTION __mj."trgPrincipalGroupMember_SyncUserEffectivePrincipal_func"() OWNER TO "mj_rls_bypass";
            ALTER FUNCTION __mj."trgRecordHierarchyClosure_SyncUserEffectivePrincipal_func"() OWNER TO "mj_rls_bypass";
        END IF;
    END IF;
END $mj_rls_uep_priv$;

-- Initial backfill of UserEffectivePrincipal across all existing users
SELECT __mj."fn_mj_rls_refresh_user_effective_principals"(NULL);

-- -----------------------------------------------------------------------------
-- 2. Graduate 15 Core Owner/Broadcast Entities to RecordGrant
-- -----------------------------------------------------------------------------

-- Policy Projection Trigger: MJ: AI Agent Runs (AIAgentRun)
CREATE OR REPLACE FUNCTION "__mj"."trgAIAgentRun_ProjectEntityAccessPolicy_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", "__mj", pg_temp
AS $fn$
-- @mj-rls-policy-hash: 8b042af1ac9fc42d3d3e077768e7c959d2aab1bae7c6cecb3b64b6e07c320931
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '5190AF93-4C39-4429-BDAA-0AEB492A0256'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (o."ID")::text FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1 FROM new_tbl AS n INNER JOIN old_tbl AS o ON n."ID" = o."ID" WHERE n."ID" IS DISTINCT FROM o."ID" OR n."UserID" IS DISTINCT FROM o."UserID"
        ) THEN
            RETURN NULL;
        END IF;
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '5190AF93-4C39-4429-BDAA-0AEB492A0256'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (
              SELECT (o."ID")::text FROM old_tbl AS o
              UNION
              SELECT (n."ID")::text FROM new_tbl AS n
          );
    ELSE
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '5190AF93-4C39-4429-BDAA-0AEB492A0256'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (n."ID")::text FROM new_tbl AS n);
    END IF;

    INSERT INTO "__mj"."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        u."EntityID",
        u."RecordUUID",
        u."RecordKey",
        u."PrincipalType",
        u."PrincipalID",
        BOOL_OR(u."CanRead"),
        BOOL_OR(u."CanUpdate"),
        BOOL_OR(u."CanDelete"),
        BOOL_OR(u."CanShare"),
        CAST(MAX(u."MaxVisibilityTier") AS SMALLINT),
        BOOL_OR(u."InheritUpHierarchy"),
        BOOL_OR(u."PropagatesToLinked"),
        u."SourceKind",
        u."SourceEntityID",
        u."SourceRecordKey",
        MAX(u."ExpiresAt")
    FROM (
        SELECT
            '5190AF93-4C39-4429-BDAA-0AEB492A0256'::uuid AS "EntityID",
            i."ID" AS "RecordUUID",
            (i."ID")::text::varchar(350) AS "RecordKey",
            'User'::varchar(50) AS "PrincipalType",
            (i."UserID")::uuid AS "PrincipalID",
            TRUE AS "CanRead",
            TRUE AS "CanUpdate",
            TRUE AS "CanDelete",
            FALSE AS "CanShare",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "InheritUpHierarchy",
            TRUE AS "PropagatesToLinked",
            'Owner'::varchar(30) AS "SourceKind",
            '5190AF93-4C39-4429-BDAA-0AEB492A0256'::uuid AS "SourceEntityID",
            (i."ID")::text::varchar(250) AS "SourceRecordKey",
            NULL::timestamptz AS "ExpiresAt"
        FROM new_tbl AS i
        WHERE i."ID" IS NOT NULL
  AND char_length((i."ID")::text) > 0
  AND (i."UserID")::uuid IS NOT NULL
    ) AS u
    GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

    RETURN NULL;
END;
$fn$;

COMMENT ON FUNCTION "__mj"."trgAIAgentRun_ProjectEntityAccessPolicy_func"() IS '@mj-rls-policy-hash: 8b042af1ac9fc42d3d3e077768e7c959d2aab1bae7c6cecb3b64b6e07c320931';

REVOKE ALL ON FUNCTION "__mj"."trgAIAgentRun_ProjectEntityAccessPolicy_func"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "trgAIAgentRun_ProjectEntityAccessPolicy_ins" ON "__mj"."AIAgentRun";

DROP TRIGGER IF EXISTS "trgAIAgentRun_ProjectEntityAccessPolicy_upd" ON "__mj"."AIAgentRun";

DROP TRIGGER IF EXISTS "trgAIAgentRun_ProjectEntityAccessPolicy_del" ON "__mj"."AIAgentRun";

CREATE TRIGGER "trgAIAgentRun_ProjectEntityAccessPolicy_ins"
AFTER INSERT ON "__mj"."AIAgentRun"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgAIAgentRun_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgAIAgentRun_ProjectEntityAccessPolicy_upd"
AFTER UPDATE ON "__mj"."AIAgentRun"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgAIAgentRun_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgAIAgentRun_ProjectEntityAccessPolicy_del"
AFTER DELETE ON "__mj"."AIAgentRun"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgAIAgentRun_ProjectEntityAccessPolicy_func"();

DO $mj_rls_priv$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass";
        GRANT SELECT ON "__mj"."AIAgentRun" TO "mj_rls_bypass";
        IF pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
            ALTER FUNCTION "__mj"."trgAIAgentRun_ProjectEntityAccessPolicy_func"() OWNER TO "mj_rls_bypass";
        END IF;
    END IF;
END $mj_rls_priv$;

-- Policy Projection Trigger: MJ: AI Agent Sessions (AIAgentSession)
CREATE OR REPLACE FUNCTION "__mj"."trgAIAgentSession_ProjectEntityAccessPolicy_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", "__mj", pg_temp
AS $fn$
-- @mj-rls-policy-hash: 282db125e04a094dc572b1b25d14633c17835cf93d8d884b58349e08e9b9b823
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '17198778-E25A-4457-80AF-9E8C4961DC29'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (o."ID")::text FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1 FROM new_tbl AS n INNER JOIN old_tbl AS o ON n."ID" = o."ID" WHERE n."ID" IS DISTINCT FROM o."ID" OR n."UserID" IS DISTINCT FROM o."UserID"
        ) THEN
            RETURN NULL;
        END IF;
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '17198778-E25A-4457-80AF-9E8C4961DC29'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (
              SELECT (o."ID")::text FROM old_tbl AS o
              UNION
              SELECT (n."ID")::text FROM new_tbl AS n
          );
    ELSE
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '17198778-E25A-4457-80AF-9E8C4961DC29'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (n."ID")::text FROM new_tbl AS n);
    END IF;

    INSERT INTO "__mj"."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        u."EntityID",
        u."RecordUUID",
        u."RecordKey",
        u."PrincipalType",
        u."PrincipalID",
        BOOL_OR(u."CanRead"),
        BOOL_OR(u."CanUpdate"),
        BOOL_OR(u."CanDelete"),
        BOOL_OR(u."CanShare"),
        CAST(MAX(u."MaxVisibilityTier") AS SMALLINT),
        BOOL_OR(u."InheritUpHierarchy"),
        BOOL_OR(u."PropagatesToLinked"),
        u."SourceKind",
        u."SourceEntityID",
        u."SourceRecordKey",
        MAX(u."ExpiresAt")
    FROM (
        SELECT
            '17198778-E25A-4457-80AF-9E8C4961DC29'::uuid AS "EntityID",
            i."ID" AS "RecordUUID",
            (i."ID")::text::varchar(350) AS "RecordKey",
            'User'::varchar(50) AS "PrincipalType",
            (i."UserID")::uuid AS "PrincipalID",
            TRUE AS "CanRead",
            TRUE AS "CanUpdate",
            TRUE AS "CanDelete",
            FALSE AS "CanShare",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "InheritUpHierarchy",
            TRUE AS "PropagatesToLinked",
            'Owner'::varchar(30) AS "SourceKind",
            '17198778-E25A-4457-80AF-9E8C4961DC29'::uuid AS "SourceEntityID",
            (i."ID")::text::varchar(250) AS "SourceRecordKey",
            NULL::timestamptz AS "ExpiresAt"
        FROM new_tbl AS i
        WHERE i."ID" IS NOT NULL
  AND char_length((i."ID")::text) > 0
  AND (i."UserID")::uuid IS NOT NULL
    ) AS u
    GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

    RETURN NULL;
END;
$fn$;

COMMENT ON FUNCTION "__mj"."trgAIAgentSession_ProjectEntityAccessPolicy_func"() IS '@mj-rls-policy-hash: 282db125e04a094dc572b1b25d14633c17835cf93d8d884b58349e08e9b9b823';

REVOKE ALL ON FUNCTION "__mj"."trgAIAgentSession_ProjectEntityAccessPolicy_func"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "trgAIAgentSession_ProjectEntityAccessPolicy_ins" ON "__mj"."AIAgentSession";

DROP TRIGGER IF EXISTS "trgAIAgentSession_ProjectEntityAccessPolicy_upd" ON "__mj"."AIAgentSession";

DROP TRIGGER IF EXISTS "trgAIAgentSession_ProjectEntityAccessPolicy_del" ON "__mj"."AIAgentSession";

CREATE TRIGGER "trgAIAgentSession_ProjectEntityAccessPolicy_ins"
AFTER INSERT ON "__mj"."AIAgentSession"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgAIAgentSession_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgAIAgentSession_ProjectEntityAccessPolicy_upd"
AFTER UPDATE ON "__mj"."AIAgentSession"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgAIAgentSession_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgAIAgentSession_ProjectEntityAccessPolicy_del"
AFTER DELETE ON "__mj"."AIAgentSession"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgAIAgentSession_ProjectEntityAccessPolicy_func"();

DO $mj_rls_priv$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass";
        GRANT SELECT ON "__mj"."AIAgentSession" TO "mj_rls_bypass";
        IF pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
            ALTER FUNCTION "__mj"."trgAIAgentSession_ProjectEntityAccessPolicy_func"() OWNER TO "mj_rls_bypass";
        END IF;
    END IF;
END $mj_rls_priv$;

-- Policy Projection Trigger: MJ: AI Agent User Policies (AIAgentUserPolicy)
CREATE OR REPLACE FUNCTION "__mj"."trgAIAgentUserPolicy_ProjectEntityAccessPolicy_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", "__mj", pg_temp
AS $fn$
-- @mj-rls-policy-hash: aa95f97a268397805412c38c57b26a1abd59ed16c034065ad0e6e97849fd4b56
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '62925804-D598-45A7-A338-B2604AE96F11'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (o."ID")::text FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1 FROM new_tbl AS n INNER JOIN old_tbl AS o ON n."ID" = o."ID" WHERE n."ID" IS DISTINCT FROM o."ID" OR n."UserID" IS DISTINCT FROM o."UserID"
        ) THEN
            RETURN NULL;
        END IF;
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '62925804-D598-45A7-A338-B2604AE96F11'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (
              SELECT (o."ID")::text FROM old_tbl AS o
              UNION
              SELECT (n."ID")::text FROM new_tbl AS n
          );
    ELSE
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '62925804-D598-45A7-A338-B2604AE96F11'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (n."ID")::text FROM new_tbl AS n);
    END IF;

    INSERT INTO "__mj"."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        u."EntityID",
        u."RecordUUID",
        u."RecordKey",
        u."PrincipalType",
        u."PrincipalID",
        BOOL_OR(u."CanRead"),
        BOOL_OR(u."CanUpdate"),
        BOOL_OR(u."CanDelete"),
        BOOL_OR(u."CanShare"),
        CAST(MAX(u."MaxVisibilityTier") AS SMALLINT),
        BOOL_OR(u."InheritUpHierarchy"),
        BOOL_OR(u."PropagatesToLinked"),
        u."SourceKind",
        u."SourceEntityID",
        u."SourceRecordKey",
        MAX(u."ExpiresAt")
    FROM (
        SELECT
            '62925804-D598-45A7-A338-B2604AE96F11'::uuid AS "EntityID",
            i."ID" AS "RecordUUID",
            (i."ID")::text::varchar(350) AS "RecordKey",
            'User'::varchar(50) AS "PrincipalType",
            (i."UserID")::uuid AS "PrincipalID",
            TRUE AS "CanRead",
            TRUE AS "CanUpdate",
            TRUE AS "CanDelete",
            FALSE AS "CanShare",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "InheritUpHierarchy",
            TRUE AS "PropagatesToLinked",
            'Owner'::varchar(30) AS "SourceKind",
            '62925804-D598-45A7-A338-B2604AE96F11'::uuid AS "SourceEntityID",
            (i."ID")::text::varchar(250) AS "SourceRecordKey",
            NULL::timestamptz AS "ExpiresAt"
        FROM new_tbl AS i
        WHERE i."ID" IS NOT NULL
  AND char_length((i."ID")::text) > 0
  AND (i."UserID")::uuid IS NOT NULL
    ) AS u
    GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

    RETURN NULL;
END;
$fn$;

COMMENT ON FUNCTION "__mj"."trgAIAgentUserPolicy_ProjectEntityAccessPolicy_func"() IS '@mj-rls-policy-hash: aa95f97a268397805412c38c57b26a1abd59ed16c034065ad0e6e97849fd4b56';

REVOKE ALL ON FUNCTION "__mj"."trgAIAgentUserPolicy_ProjectEntityAccessPolicy_func"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "trgAIAgentUserPolicy_ProjectEntityAccessPolicy_ins" ON "__mj"."AIAgentUserPolicy";

DROP TRIGGER IF EXISTS "trgAIAgentUserPolicy_ProjectEntityAccessPolicy_upd" ON "__mj"."AIAgentUserPolicy";

DROP TRIGGER IF EXISTS "trgAIAgentUserPolicy_ProjectEntityAccessPolicy_del" ON "__mj"."AIAgentUserPolicy";

CREATE TRIGGER "trgAIAgentUserPolicy_ProjectEntityAccessPolicy_ins"
AFTER INSERT ON "__mj"."AIAgentUserPolicy"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgAIAgentUserPolicy_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgAIAgentUserPolicy_ProjectEntityAccessPolicy_upd"
AFTER UPDATE ON "__mj"."AIAgentUserPolicy"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgAIAgentUserPolicy_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgAIAgentUserPolicy_ProjectEntityAccessPolicy_del"
AFTER DELETE ON "__mj"."AIAgentUserPolicy"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgAIAgentUserPolicy_ProjectEntityAccessPolicy_func"();

DO $mj_rls_priv$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass";
        GRANT SELECT ON "__mj"."AIAgentUserPolicy" TO "mj_rls_bypass";
        IF pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
            ALTER FUNCTION "__mj"."trgAIAgentUserPolicy_ProjectEntityAccessPolicy_func"() OWNER TO "mj_rls_bypass";
        END IF;
    END IF;
END $mj_rls_priv$;

-- Policy Projection Trigger: MJ: Notetaker Templates (NotetakerTemplate)
CREATE OR REPLACE FUNCTION "__mj"."trgNotetakerTemplate_ProjectEntityAccessPolicy_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", "__mj", pg_temp
AS $fn$
-- @mj-rls-policy-hash: 3a18fbc4ff545e68fab742994bd79346fae434ab5ee10b26b74267a401202683
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '3E8F0511-B777-491B-8F20-B4F7DDD9C2F0'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (o."ID")::text FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1 FROM new_tbl AS n INNER JOIN old_tbl AS o ON n."ID" = o."ID" WHERE n."ID" IS DISTINCT FROM o."ID" OR n."OwnerUserID" IS DISTINCT FROM o."OwnerUserID" OR n."Scope" IS DISTINCT FROM o."Scope"
        ) THEN
            RETURN NULL;
        END IF;
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '3E8F0511-B777-491B-8F20-B4F7DDD9C2F0'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (
              SELECT (o."ID")::text FROM old_tbl AS o
              UNION
              SELECT (n."ID")::text FROM new_tbl AS n
          );
    ELSE
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '3E8F0511-B777-491B-8F20-B4F7DDD9C2F0'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (n."ID")::text FROM new_tbl AS n);
    END IF;

    INSERT INTO "__mj"."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        u."EntityID",
        u."RecordUUID",
        u."RecordKey",
        u."PrincipalType",
        u."PrincipalID",
        BOOL_OR(u."CanRead"),
        BOOL_OR(u."CanUpdate"),
        BOOL_OR(u."CanDelete"),
        BOOL_OR(u."CanShare"),
        CAST(MAX(u."MaxVisibilityTier") AS SMALLINT),
        BOOL_OR(u."InheritUpHierarchy"),
        BOOL_OR(u."PropagatesToLinked"),
        u."SourceKind",
        u."SourceEntityID",
        u."SourceRecordKey",
        MAX(u."ExpiresAt")
    FROM (
        SELECT
            '3E8F0511-B777-491B-8F20-B4F7DDD9C2F0'::uuid AS "EntityID",
            i."ID" AS "RecordUUID",
            (i."ID")::text::varchar(350) AS "RecordKey",
            'User'::varchar(50) AS "PrincipalType",
            (i."OwnerUserID")::uuid AS "PrincipalID",
            TRUE AS "CanRead",
            TRUE AS "CanUpdate",
            TRUE AS "CanDelete",
            FALSE AS "CanShare",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "InheritUpHierarchy",
            TRUE AS "PropagatesToLinked",
            'Owner'::varchar(30) AS "SourceKind",
            '3E8F0511-B777-491B-8F20-B4F7DDD9C2F0'::uuid AS "SourceEntityID",
            (i."ID")::text::varchar(250) AS "SourceRecordKey",
            NULL::timestamptz AS "ExpiresAt"
        FROM new_tbl AS i
        WHERE i."ID" IS NOT NULL
  AND char_length((i."ID")::text) > 0
  AND (i."OwnerUserID")::uuid IS NOT NULL
        UNION ALL
        SELECT
            '3E8F0511-B777-491B-8F20-B4F7DDD9C2F0'::uuid AS "EntityID",
            i."ID" AS "RecordUUID",
            (i."ID")::text::varchar(350) AS "RecordKey",
            'Public'::varchar(50) AS "PrincipalType",
            NULL::uuid AS "PrincipalID",
            TRUE AS "CanRead",
            FALSE AS "CanUpdate",
            FALSE AS "CanDelete",
            FALSE AS "CanShare",
            CAST(3 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "InheritUpHierarchy",
            TRUE AS "PropagatesToLinked",
            'Owner'::varchar(30) AS "SourceKind",
            '3E8F0511-B777-491B-8F20-B4F7DDD9C2F0'::uuid AS "SourceEntityID",
            (i."ID")::text::varchar(250) AS "SourceRecordKey",
            NULL::timestamptz AS "ExpiresAt"
        FROM new_tbl AS i
        WHERE i."ID" IS NOT NULL
  AND char_length((i."ID")::text) > 0
  AND (i."Scope" IN ('System', 'Organization'))
    ) AS u
    GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

    RETURN NULL;
END;
$fn$;

COMMENT ON FUNCTION "__mj"."trgNotetakerTemplate_ProjectEntityAccessPolicy_func"() IS '@mj-rls-policy-hash: 3a18fbc4ff545e68fab742994bd79346fae434ab5ee10b26b74267a401202683';

REVOKE ALL ON FUNCTION "__mj"."trgNotetakerTemplate_ProjectEntityAccessPolicy_func"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "trgNotetakerTemplate_ProjectEntityAccessPolicy_ins" ON "__mj"."NotetakerTemplate";

DROP TRIGGER IF EXISTS "trgNotetakerTemplate_ProjectEntityAccessPolicy_upd" ON "__mj"."NotetakerTemplate";

DROP TRIGGER IF EXISTS "trgNotetakerTemplate_ProjectEntityAccessPolicy_del" ON "__mj"."NotetakerTemplate";

CREATE TRIGGER "trgNotetakerTemplate_ProjectEntityAccessPolicy_ins"
AFTER INSERT ON "__mj"."NotetakerTemplate"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgNotetakerTemplate_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgNotetakerTemplate_ProjectEntityAccessPolicy_upd"
AFTER UPDATE ON "__mj"."NotetakerTemplate"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgNotetakerTemplate_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgNotetakerTemplate_ProjectEntityAccessPolicy_del"
AFTER DELETE ON "__mj"."NotetakerTemplate"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgNotetakerTemplate_ProjectEntityAccessPolicy_func"();

DO $mj_rls_priv$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass";
        GRANT SELECT ON "__mj"."NotetakerTemplate" TO "mj_rls_bypass";
        IF pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
            ALTER FUNCTION "__mj"."trgNotetakerTemplate_ProjectEntityAccessPolicy_func"() OWNER TO "mj_rls_bypass";
        END IF;
    END IF;
END $mj_rls_priv$;

-- Policy Projection Trigger: MJ: User Applications (UserApplication)
CREATE OR REPLACE FUNCTION "__mj"."trgUserApplication_ProjectEntityAccessPolicy_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", "__mj", pg_temp
AS $fn$
-- @mj-rls-policy-hash: 59a1db0c001bd5b83e48c7e6711f9ca629a036fcc8c62fbb76e033f4f451bd38
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'EC238F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (o."ID")::text FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1 FROM new_tbl AS n INNER JOIN old_tbl AS o ON n."ID" = o."ID" WHERE n."ID" IS DISTINCT FROM o."ID" OR n."UserID" IS DISTINCT FROM o."UserID"
        ) THEN
            RETURN NULL;
        END IF;
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'EC238F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (
              SELECT (o."ID")::text FROM old_tbl AS o
              UNION
              SELECT (n."ID")::text FROM new_tbl AS n
          );
    ELSE
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'EC238F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (n."ID")::text FROM new_tbl AS n);
    END IF;

    INSERT INTO "__mj"."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        u."EntityID",
        u."RecordUUID",
        u."RecordKey",
        u."PrincipalType",
        u."PrincipalID",
        BOOL_OR(u."CanRead"),
        BOOL_OR(u."CanUpdate"),
        BOOL_OR(u."CanDelete"),
        BOOL_OR(u."CanShare"),
        CAST(MAX(u."MaxVisibilityTier") AS SMALLINT),
        BOOL_OR(u."InheritUpHierarchy"),
        BOOL_OR(u."PropagatesToLinked"),
        u."SourceKind",
        u."SourceEntityID",
        u."SourceRecordKey",
        MAX(u."ExpiresAt")
    FROM (
        SELECT
            'EC238F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "EntityID",
            i."ID" AS "RecordUUID",
            (i."ID")::text::varchar(350) AS "RecordKey",
            'User'::varchar(50) AS "PrincipalType",
            (i."UserID")::uuid AS "PrincipalID",
            TRUE AS "CanRead",
            TRUE AS "CanUpdate",
            TRUE AS "CanDelete",
            FALSE AS "CanShare",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "InheritUpHierarchy",
            TRUE AS "PropagatesToLinked",
            'Owner'::varchar(30) AS "SourceKind",
            'EC238F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "SourceEntityID",
            (i."ID")::text::varchar(250) AS "SourceRecordKey",
            NULL::timestamptz AS "ExpiresAt"
        FROM new_tbl AS i
        WHERE i."ID" IS NOT NULL
  AND char_length((i."ID")::text) > 0
  AND (i."UserID")::uuid IS NOT NULL
    ) AS u
    GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

    RETURN NULL;
END;
$fn$;

COMMENT ON FUNCTION "__mj"."trgUserApplication_ProjectEntityAccessPolicy_func"() IS '@mj-rls-policy-hash: 59a1db0c001bd5b83e48c7e6711f9ca629a036fcc8c62fbb76e033f4f451bd38';

REVOKE ALL ON FUNCTION "__mj"."trgUserApplication_ProjectEntityAccessPolicy_func"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "trgUserApplication_ProjectEntityAccessPolicy_ins" ON "__mj"."UserApplication";

DROP TRIGGER IF EXISTS "trgUserApplication_ProjectEntityAccessPolicy_upd" ON "__mj"."UserApplication";

DROP TRIGGER IF EXISTS "trgUserApplication_ProjectEntityAccessPolicy_del" ON "__mj"."UserApplication";

CREATE TRIGGER "trgUserApplication_ProjectEntityAccessPolicy_ins"
AFTER INSERT ON "__mj"."UserApplication"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserApplication_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgUserApplication_ProjectEntityAccessPolicy_upd"
AFTER UPDATE ON "__mj"."UserApplication"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserApplication_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgUserApplication_ProjectEntityAccessPolicy_del"
AFTER DELETE ON "__mj"."UserApplication"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserApplication_ProjectEntityAccessPolicy_func"();

DO $mj_rls_priv$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass";
        GRANT SELECT ON "__mj"."UserApplication" TO "mj_rls_bypass";
        IF pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
            ALTER FUNCTION "__mj"."trgUserApplication_ProjectEntityAccessPolicy_func"() OWNER TO "mj_rls_bypass";
        END IF;
    END IF;
END $mj_rls_priv$;

-- Policy Projection Trigger: MJ: User Connected Accounts (UserConnectedAccount)
CREATE OR REPLACE FUNCTION "__mj"."trgUserConnectedAccount_ProjectEntityAccessPolicy_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", "__mj", pg_temp
AS $fn$
-- @mj-rls-policy-hash: 3b17e2a6d275e49a2103a0a8dc249a8d4aa30856503809938d02d2c2c2d654ec
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (o."ID")::text FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1 FROM new_tbl AS n INNER JOIN old_tbl AS o ON n."ID" = o."ID" WHERE n."ID" IS DISTINCT FROM o."ID" OR n."UserID" IS DISTINCT FROM o."UserID"
        ) THEN
            RETURN NULL;
        END IF;
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (
              SELECT (o."ID")::text FROM old_tbl AS o
              UNION
              SELECT (n."ID")::text FROM new_tbl AS n
          );
    ELSE
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (n."ID")::text FROM new_tbl AS n);
    END IF;

    INSERT INTO "__mj"."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        u."EntityID",
        u."RecordUUID",
        u."RecordKey",
        u."PrincipalType",
        u."PrincipalID",
        BOOL_OR(u."CanRead"),
        BOOL_OR(u."CanUpdate"),
        BOOL_OR(u."CanDelete"),
        BOOL_OR(u."CanShare"),
        CAST(MAX(u."MaxVisibilityTier") AS SMALLINT),
        BOOL_OR(u."InheritUpHierarchy"),
        BOOL_OR(u."PropagatesToLinked"),
        u."SourceKind",
        u."SourceEntityID",
        u."SourceRecordKey",
        MAX(u."ExpiresAt")
    FROM (
        SELECT
            'B37E9516-3933-4B91-899B-9B192F025C71'::uuid AS "EntityID",
            i."ID" AS "RecordUUID",
            (i."ID")::text::varchar(350) AS "RecordKey",
            'User'::varchar(50) AS "PrincipalType",
            (i."UserID")::uuid AS "PrincipalID",
            TRUE AS "CanRead",
            TRUE AS "CanUpdate",
            TRUE AS "CanDelete",
            FALSE AS "CanShare",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "InheritUpHierarchy",
            TRUE AS "PropagatesToLinked",
            'Owner'::varchar(30) AS "SourceKind",
            'B37E9516-3933-4B91-899B-9B192F025C71'::uuid AS "SourceEntityID",
            (i."ID")::text::varchar(250) AS "SourceRecordKey",
            NULL::timestamptz AS "ExpiresAt"
        FROM new_tbl AS i
        WHERE i."ID" IS NOT NULL
  AND char_length((i."ID")::text) > 0
  AND (i."UserID")::uuid IS NOT NULL
    ) AS u
    GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

    RETURN NULL;
END;
$fn$;

COMMENT ON FUNCTION "__mj"."trgUserConnectedAccount_ProjectEntityAccessPolicy_func"() IS '@mj-rls-policy-hash: 3b17e2a6d275e49a2103a0a8dc249a8d4aa30856503809938d02d2c2c2d654ec';

REVOKE ALL ON FUNCTION "__mj"."trgUserConnectedAccount_ProjectEntityAccessPolicy_func"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "trgUserConnectedAccount_ProjectEntityAccessPolicy_ins" ON "__mj"."UserConnectedAccount";

DROP TRIGGER IF EXISTS "trgUserConnectedAccount_ProjectEntityAccessPolicy_upd" ON "__mj"."UserConnectedAccount";

DROP TRIGGER IF EXISTS "trgUserConnectedAccount_ProjectEntityAccessPolicy_del" ON "__mj"."UserConnectedAccount";

CREATE TRIGGER "trgUserConnectedAccount_ProjectEntityAccessPolicy_ins"
AFTER INSERT ON "__mj"."UserConnectedAccount"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserConnectedAccount_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgUserConnectedAccount_ProjectEntityAccessPolicy_upd"
AFTER UPDATE ON "__mj"."UserConnectedAccount"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserConnectedAccount_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgUserConnectedAccount_ProjectEntityAccessPolicy_del"
AFTER DELETE ON "__mj"."UserConnectedAccount"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserConnectedAccount_ProjectEntityAccessPolicy_func"();

DO $mj_rls_priv$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass";
        GRANT SELECT ON "__mj"."UserConnectedAccount" TO "mj_rls_bypass";
        IF pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
            ALTER FUNCTION "__mj"."trgUserConnectedAccount_ProjectEntityAccessPolicy_func"() OWNER TO "mj_rls_bypass";
        END IF;
    END IF;
END $mj_rls_priv$;

-- Policy Projection Trigger: MJ: User Connected Account Bindings (UserConnectedAccountBinding)
CREATE OR REPLACE FUNCTION "__mj"."trgUserConnectedAccountBinding_ProjectEntityAccessPolicy_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", "__mj", pg_temp
AS $fn$
-- @mj-rls-policy-hash: 8d8822a761a2d39f5dfcabb9b6d67eef215c8f680e9205c897ef6ae14ee59f02
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (o."ID")::text FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1 FROM new_tbl AS n INNER JOIN old_tbl AS o ON n."ID" = o."ID" WHERE n."ID" IS DISTINCT FROM o."ID" OR n."UserID" IS DISTINCT FROM o."UserID"
        ) THEN
            RETURN NULL;
        END IF;
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (
              SELECT (o."ID")::text FROM old_tbl AS o
              UNION
              SELECT (n."ID")::text FROM new_tbl AS n
          );
    ELSE
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (n."ID")::text FROM new_tbl AS n);
    END IF;

    INSERT INTO "__mj"."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        u."EntityID",
        u."RecordUUID",
        u."RecordKey",
        u."PrincipalType",
        u."PrincipalID",
        BOOL_OR(u."CanRead"),
        BOOL_OR(u."CanUpdate"),
        BOOL_OR(u."CanDelete"),
        BOOL_OR(u."CanShare"),
        CAST(MAX(u."MaxVisibilityTier") AS SMALLINT),
        BOOL_OR(u."InheritUpHierarchy"),
        BOOL_OR(u."PropagatesToLinked"),
        u."SourceKind",
        u."SourceEntityID",
        u."SourceRecordKey",
        MAX(u."ExpiresAt")
    FROM (
        SELECT
            '4C1492B5-6101-4041-BAC1-91B0ADB5E622'::uuid AS "EntityID",
            i."ID" AS "RecordUUID",
            (i."ID")::text::varchar(350) AS "RecordKey",
            'User'::varchar(50) AS "PrincipalType",
            (i."UserID")::uuid AS "PrincipalID",
            TRUE AS "CanRead",
            TRUE AS "CanUpdate",
            TRUE AS "CanDelete",
            FALSE AS "CanShare",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "InheritUpHierarchy",
            TRUE AS "PropagatesToLinked",
            'Owner'::varchar(30) AS "SourceKind",
            '4C1492B5-6101-4041-BAC1-91B0ADB5E622'::uuid AS "SourceEntityID",
            (i."ID")::text::varchar(250) AS "SourceRecordKey",
            NULL::timestamptz AS "ExpiresAt"
        FROM new_tbl AS i
        WHERE i."ID" IS NOT NULL
  AND char_length((i."ID")::text) > 0
  AND (i."UserID")::uuid IS NOT NULL
    ) AS u
    GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

    RETURN NULL;
END;
$fn$;

COMMENT ON FUNCTION "__mj"."trgUserConnectedAccountBinding_ProjectEntityAccessPolicy_func"() IS '@mj-rls-policy-hash: 8d8822a761a2d39f5dfcabb9b6d67eef215c8f680e9205c897ef6ae14ee59f02';

REVOKE ALL ON FUNCTION "__mj"."trgUserConnectedAccountBinding_ProjectEntityAccessPolicy_func"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "trgUserConnectedAccountBinding_ProjectEntityAccessPolicy_ins" ON "__mj"."UserConnectedAccountBinding";

DROP TRIGGER IF EXISTS "trgUserConnectedAccountBinding_ProjectEntityAccessPolicy_upd" ON "__mj"."UserConnectedAccountBinding";

DROP TRIGGER IF EXISTS "trgUserConnectedAccountBinding_ProjectEntityAccessPolicy_del" ON "__mj"."UserConnectedAccountBinding";

CREATE TRIGGER "trgUserConnectedAccountBinding_ProjectEntityAccessPolicy_ins"
AFTER INSERT ON "__mj"."UserConnectedAccountBinding"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserConnectedAccountBinding_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgUserConnectedAccountBinding_ProjectEntityAccessPolicy_upd"
AFTER UPDATE ON "__mj"."UserConnectedAccountBinding"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserConnectedAccountBinding_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgUserConnectedAccountBinding_ProjectEntityAccessPolicy_del"
AFTER DELETE ON "__mj"."UserConnectedAccountBinding"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserConnectedAccountBinding_ProjectEntityAccessPolicy_func"();

DO $mj_rls_priv$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass";
        GRANT SELECT ON "__mj"."UserConnectedAccountBinding" TO "mj_rls_bypass";
        IF pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
            ALTER FUNCTION "__mj"."trgUserConnectedAccountBinding_ProjectEntityAccessPolicy_func"() OWNER TO "mj_rls_bypass";
        END IF;
    END IF;
END $mj_rls_priv$;

-- Policy Projection Trigger: MJ: User Favorites (UserFavorite)
CREATE OR REPLACE FUNCTION "__mj"."trgUserFavorite_ProjectEntityAccessPolicy_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", "__mj", pg_temp
AS $fn$
-- @mj-rls-policy-hash: 5b91dadeb8693d14da077dccced084ff51fb2f1afa723d341e5f026dfa5cc220
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'D6238F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (o."ID")::text FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1 FROM new_tbl AS n INNER JOIN old_tbl AS o ON n."ID" = o."ID" WHERE n."ID" IS DISTINCT FROM o."ID" OR n."UserID" IS DISTINCT FROM o."UserID"
        ) THEN
            RETURN NULL;
        END IF;
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'D6238F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (
              SELECT (o."ID")::text FROM old_tbl AS o
              UNION
              SELECT (n."ID")::text FROM new_tbl AS n
          );
    ELSE
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'D6238F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (n."ID")::text FROM new_tbl AS n);
    END IF;

    INSERT INTO "__mj"."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        u."EntityID",
        u."RecordUUID",
        u."RecordKey",
        u."PrincipalType",
        u."PrincipalID",
        BOOL_OR(u."CanRead"),
        BOOL_OR(u."CanUpdate"),
        BOOL_OR(u."CanDelete"),
        BOOL_OR(u."CanShare"),
        CAST(MAX(u."MaxVisibilityTier") AS SMALLINT),
        BOOL_OR(u."InheritUpHierarchy"),
        BOOL_OR(u."PropagatesToLinked"),
        u."SourceKind",
        u."SourceEntityID",
        u."SourceRecordKey",
        MAX(u."ExpiresAt")
    FROM (
        SELECT
            'D6238F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "EntityID",
            i."ID" AS "RecordUUID",
            (i."ID")::text::varchar(350) AS "RecordKey",
            'User'::varchar(50) AS "PrincipalType",
            (i."UserID")::uuid AS "PrincipalID",
            TRUE AS "CanRead",
            TRUE AS "CanUpdate",
            TRUE AS "CanDelete",
            FALSE AS "CanShare",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "InheritUpHierarchy",
            TRUE AS "PropagatesToLinked",
            'Owner'::varchar(30) AS "SourceKind",
            'D6238F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "SourceEntityID",
            (i."ID")::text::varchar(250) AS "SourceRecordKey",
            NULL::timestamptz AS "ExpiresAt"
        FROM new_tbl AS i
        WHERE i."ID" IS NOT NULL
  AND char_length((i."ID")::text) > 0
  AND (i."UserID")::uuid IS NOT NULL
    ) AS u
    GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

    RETURN NULL;
END;
$fn$;

COMMENT ON FUNCTION "__mj"."trgUserFavorite_ProjectEntityAccessPolicy_func"() IS '@mj-rls-policy-hash: 5b91dadeb8693d14da077dccced084ff51fb2f1afa723d341e5f026dfa5cc220';

REVOKE ALL ON FUNCTION "__mj"."trgUserFavorite_ProjectEntityAccessPolicy_func"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "trgUserFavorite_ProjectEntityAccessPolicy_ins" ON "__mj"."UserFavorite";

DROP TRIGGER IF EXISTS "trgUserFavorite_ProjectEntityAccessPolicy_upd" ON "__mj"."UserFavorite";

DROP TRIGGER IF EXISTS "trgUserFavorite_ProjectEntityAccessPolicy_del" ON "__mj"."UserFavorite";

CREATE TRIGGER "trgUserFavorite_ProjectEntityAccessPolicy_ins"
AFTER INSERT ON "__mj"."UserFavorite"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserFavorite_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgUserFavorite_ProjectEntityAccessPolicy_upd"
AFTER UPDATE ON "__mj"."UserFavorite"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserFavorite_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgUserFavorite_ProjectEntityAccessPolicy_del"
AFTER DELETE ON "__mj"."UserFavorite"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserFavorite_ProjectEntityAccessPolicy_func"();

DO $mj_rls_priv$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass";
        GRANT SELECT ON "__mj"."UserFavorite" TO "mj_rls_bypass";
        IF pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
            ALTER FUNCTION "__mj"."trgUserFavorite_ProjectEntityAccessPolicy_func"() OWNER TO "mj_rls_bypass";
        END IF;
    END IF;
END $mj_rls_priv$;

-- Policy Projection Trigger: MJ: User Notification Preferences (UserNotificationPreference)
CREATE OR REPLACE FUNCTION "__mj"."trgUserNotificationPreference_ProjectEntityAccessPolicy_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", "__mj", pg_temp
AS $fn$
-- @mj-rls-policy-hash: 08bffdaaaefe05bee079bc64107a9fa8626dacd25703afb4b1b440f944c5232b
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '4B35F25F-D5E7-4489-B722-29B75AF384A8'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (o."ID")::text FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1 FROM new_tbl AS n INNER JOIN old_tbl AS o ON n."ID" = o."ID" WHERE n."ID" IS DISTINCT FROM o."ID" OR n."UserID" IS DISTINCT FROM o."UserID"
        ) THEN
            RETURN NULL;
        END IF;
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '4B35F25F-D5E7-4489-B722-29B75AF384A8'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (
              SELECT (o."ID")::text FROM old_tbl AS o
              UNION
              SELECT (n."ID")::text FROM new_tbl AS n
          );
    ELSE
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '4B35F25F-D5E7-4489-B722-29B75AF384A8'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (n."ID")::text FROM new_tbl AS n);
    END IF;

    INSERT INTO "__mj"."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        u."EntityID",
        u."RecordUUID",
        u."RecordKey",
        u."PrincipalType",
        u."PrincipalID",
        BOOL_OR(u."CanRead"),
        BOOL_OR(u."CanUpdate"),
        BOOL_OR(u."CanDelete"),
        BOOL_OR(u."CanShare"),
        CAST(MAX(u."MaxVisibilityTier") AS SMALLINT),
        BOOL_OR(u."InheritUpHierarchy"),
        BOOL_OR(u."PropagatesToLinked"),
        u."SourceKind",
        u."SourceEntityID",
        u."SourceRecordKey",
        MAX(u."ExpiresAt")
    FROM (
        SELECT
            '4B35F25F-D5E7-4489-B722-29B75AF384A8'::uuid AS "EntityID",
            i."ID" AS "RecordUUID",
            (i."ID")::text::varchar(350) AS "RecordKey",
            'User'::varchar(50) AS "PrincipalType",
            (i."UserID")::uuid AS "PrincipalID",
            TRUE AS "CanRead",
            TRUE AS "CanUpdate",
            TRUE AS "CanDelete",
            FALSE AS "CanShare",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "InheritUpHierarchy",
            TRUE AS "PropagatesToLinked",
            'Owner'::varchar(30) AS "SourceKind",
            '4B35F25F-D5E7-4489-B722-29B75AF384A8'::uuid AS "SourceEntityID",
            (i."ID")::text::varchar(250) AS "SourceRecordKey",
            NULL::timestamptz AS "ExpiresAt"
        FROM new_tbl AS i
        WHERE i."ID" IS NOT NULL
  AND char_length((i."ID")::text) > 0
  AND (i."UserID")::uuid IS NOT NULL
    ) AS u
    GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

    RETURN NULL;
END;
$fn$;

COMMENT ON FUNCTION "__mj"."trgUserNotificationPreference_ProjectEntityAccessPolicy_func"() IS '@mj-rls-policy-hash: 08bffdaaaefe05bee079bc64107a9fa8626dacd25703afb4b1b440f944c5232b';

REVOKE ALL ON FUNCTION "__mj"."trgUserNotificationPreference_ProjectEntityAccessPolicy_func"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "trgUserNotificationPreference_ProjectEntityAccessPolicy_ins" ON "__mj"."UserNotificationPreference";

DROP TRIGGER IF EXISTS "trgUserNotificationPreference_ProjectEntityAccessPolicy_upd" ON "__mj"."UserNotificationPreference";

DROP TRIGGER IF EXISTS "trgUserNotificationPreference_ProjectEntityAccessPolicy_del" ON "__mj"."UserNotificationPreference";

CREATE TRIGGER "trgUserNotificationPreference_ProjectEntityAccessPolicy_ins"
AFTER INSERT ON "__mj"."UserNotificationPreference"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserNotificationPreference_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgUserNotificationPreference_ProjectEntityAccessPolicy_upd"
AFTER UPDATE ON "__mj"."UserNotificationPreference"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserNotificationPreference_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgUserNotificationPreference_ProjectEntityAccessPolicy_del"
AFTER DELETE ON "__mj"."UserNotificationPreference"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserNotificationPreference_ProjectEntityAccessPolicy_func"();

DO $mj_rls_priv$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass";
        GRANT SELECT ON "__mj"."UserNotificationPreference" TO "mj_rls_bypass";
        IF pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
            ALTER FUNCTION "__mj"."trgUserNotificationPreference_ProjectEntityAccessPolicy_func"() OWNER TO "mj_rls_bypass";
        END IF;
    END IF;
END $mj_rls_priv$;

-- Policy Projection Trigger: MJ: User Notifications (UserNotification)
CREATE OR REPLACE FUNCTION "__mj"."trgUserNotification_ProjectEntityAccessPolicy_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", "__mj", pg_temp
AS $fn$
-- @mj-rls-policy-hash: 3304d999b5217045ad5d7984469c9d19de54f0cce0a156d98208727a4306be14
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '14248F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (o."ID")::text FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1 FROM new_tbl AS n INNER JOIN old_tbl AS o ON n."ID" = o."ID" WHERE n."ID" IS DISTINCT FROM o."ID" OR n."UserID" IS DISTINCT FROM o."UserID"
        ) THEN
            RETURN NULL;
        END IF;
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '14248F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (
              SELECT (o."ID")::text FROM old_tbl AS o
              UNION
              SELECT (n."ID")::text FROM new_tbl AS n
          );
    ELSE
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '14248F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (n."ID")::text FROM new_tbl AS n);
    END IF;

    INSERT INTO "__mj"."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        u."EntityID",
        u."RecordUUID",
        u."RecordKey",
        u."PrincipalType",
        u."PrincipalID",
        BOOL_OR(u."CanRead"),
        BOOL_OR(u."CanUpdate"),
        BOOL_OR(u."CanDelete"),
        BOOL_OR(u."CanShare"),
        CAST(MAX(u."MaxVisibilityTier") AS SMALLINT),
        BOOL_OR(u."InheritUpHierarchy"),
        BOOL_OR(u."PropagatesToLinked"),
        u."SourceKind",
        u."SourceEntityID",
        u."SourceRecordKey",
        MAX(u."ExpiresAt")
    FROM (
        SELECT
            '14248F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "EntityID",
            i."ID" AS "RecordUUID",
            (i."ID")::text::varchar(350) AS "RecordKey",
            'User'::varchar(50) AS "PrincipalType",
            (i."UserID")::uuid AS "PrincipalID",
            TRUE AS "CanRead",
            TRUE AS "CanUpdate",
            FALSE AS "CanDelete",
            FALSE AS "CanShare",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "InheritUpHierarchy",
            TRUE AS "PropagatesToLinked",
            'Owner'::varchar(30) AS "SourceKind",
            '14248F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "SourceEntityID",
            (i."ID")::text::varchar(250) AS "SourceRecordKey",
            NULL::timestamptz AS "ExpiresAt"
        FROM new_tbl AS i
        WHERE i."ID" IS NOT NULL
  AND char_length((i."ID")::text) > 0
  AND (i."UserID")::uuid IS NOT NULL
    ) AS u
    GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

    RETURN NULL;
END;
$fn$;

COMMENT ON FUNCTION "__mj"."trgUserNotification_ProjectEntityAccessPolicy_func"() IS '@mj-rls-policy-hash: 3304d999b5217045ad5d7984469c9d19de54f0cce0a156d98208727a4306be14';

REVOKE ALL ON FUNCTION "__mj"."trgUserNotification_ProjectEntityAccessPolicy_func"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "trgUserNotification_ProjectEntityAccessPolicy_ins" ON "__mj"."UserNotification";

DROP TRIGGER IF EXISTS "trgUserNotification_ProjectEntityAccessPolicy_upd" ON "__mj"."UserNotification";

DROP TRIGGER IF EXISTS "trgUserNotification_ProjectEntityAccessPolicy_del" ON "__mj"."UserNotification";

CREATE TRIGGER "trgUserNotification_ProjectEntityAccessPolicy_ins"
AFTER INSERT ON "__mj"."UserNotification"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserNotification_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgUserNotification_ProjectEntityAccessPolicy_upd"
AFTER UPDATE ON "__mj"."UserNotification"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserNotification_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgUserNotification_ProjectEntityAccessPolicy_del"
AFTER DELETE ON "__mj"."UserNotification"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserNotification_ProjectEntityAccessPolicy_func"();

DO $mj_rls_priv$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass";
        GRANT SELECT ON "__mj"."UserNotification" TO "mj_rls_bypass";
        IF pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
            ALTER FUNCTION "__mj"."trgUserNotification_ProjectEntityAccessPolicy_func"() OWNER TO "mj_rls_bypass";
        END IF;
    END IF;
END $mj_rls_priv$;

-- Policy Projection Trigger: MJ: User Record Logs (UserRecordLog)
CREATE OR REPLACE FUNCTION "__mj"."trgUserRecordLog_ProjectEntityAccessPolicy_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", "__mj", pg_temp
AS $fn$
-- @mj-rls-policy-hash: 696c2ba832f8e10cdaf3c6a9057ebd37033083997ec7739cbb2d0c90245c8066
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'E3238F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (o."ID")::text FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1 FROM new_tbl AS n INNER JOIN old_tbl AS o ON n."ID" = o."ID" WHERE n."ID" IS DISTINCT FROM o."ID" OR n."UserID" IS DISTINCT FROM o."UserID"
        ) THEN
            RETURN NULL;
        END IF;
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'E3238F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (
              SELECT (o."ID")::text FROM old_tbl AS o
              UNION
              SELECT (n."ID")::text FROM new_tbl AS n
          );
    ELSE
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'E3238F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (n."ID")::text FROM new_tbl AS n);
    END IF;

    INSERT INTO "__mj"."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        u."EntityID",
        u."RecordUUID",
        u."RecordKey",
        u."PrincipalType",
        u."PrincipalID",
        BOOL_OR(u."CanRead"),
        BOOL_OR(u."CanUpdate"),
        BOOL_OR(u."CanDelete"),
        BOOL_OR(u."CanShare"),
        CAST(MAX(u."MaxVisibilityTier") AS SMALLINT),
        BOOL_OR(u."InheritUpHierarchy"),
        BOOL_OR(u."PropagatesToLinked"),
        u."SourceKind",
        u."SourceEntityID",
        u."SourceRecordKey",
        MAX(u."ExpiresAt")
    FROM (
        SELECT
            'E3238F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "EntityID",
            i."ID" AS "RecordUUID",
            (i."ID")::text::varchar(350) AS "RecordKey",
            'User'::varchar(50) AS "PrincipalType",
            (i."UserID")::uuid AS "PrincipalID",
            TRUE AS "CanRead",
            TRUE AS "CanUpdate",
            TRUE AS "CanDelete",
            FALSE AS "CanShare",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "InheritUpHierarchy",
            TRUE AS "PropagatesToLinked",
            'Owner'::varchar(30) AS "SourceKind",
            'E3238F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "SourceEntityID",
            (i."ID")::text::varchar(250) AS "SourceRecordKey",
            NULL::timestamptz AS "ExpiresAt"
        FROM new_tbl AS i
        WHERE i."ID" IS NOT NULL
  AND char_length((i."ID")::text) > 0
  AND (i."UserID")::uuid IS NOT NULL
    ) AS u
    GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

    RETURN NULL;
END;
$fn$;

COMMENT ON FUNCTION "__mj"."trgUserRecordLog_ProjectEntityAccessPolicy_func"() IS '@mj-rls-policy-hash: 696c2ba832f8e10cdaf3c6a9057ebd37033083997ec7739cbb2d0c90245c8066';

REVOKE ALL ON FUNCTION "__mj"."trgUserRecordLog_ProjectEntityAccessPolicy_func"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "trgUserRecordLog_ProjectEntityAccessPolicy_ins" ON "__mj"."UserRecordLog";

DROP TRIGGER IF EXISTS "trgUserRecordLog_ProjectEntityAccessPolicy_upd" ON "__mj"."UserRecordLog";

DROP TRIGGER IF EXISTS "trgUserRecordLog_ProjectEntityAccessPolicy_del" ON "__mj"."UserRecordLog";

CREATE TRIGGER "trgUserRecordLog_ProjectEntityAccessPolicy_ins"
AFTER INSERT ON "__mj"."UserRecordLog"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserRecordLog_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgUserRecordLog_ProjectEntityAccessPolicy_upd"
AFTER UPDATE ON "__mj"."UserRecordLog"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserRecordLog_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgUserRecordLog_ProjectEntityAccessPolicy_del"
AFTER DELETE ON "__mj"."UserRecordLog"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserRecordLog_ProjectEntityAccessPolicy_func"();

DO $mj_rls_priv$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass";
        GRANT SELECT ON "__mj"."UserRecordLog" TO "mj_rls_bypass";
        IF pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
            ALTER FUNCTION "__mj"."trgUserRecordLog_ProjectEntityAccessPolicy_func"() OWNER TO "mj_rls_bypass";
        END IF;
    END IF;
END $mj_rls_priv$;

-- Policy Projection Trigger: MJ: User Settings (UserSetting)
CREATE OR REPLACE FUNCTION "__mj"."trgUserSetting_ProjectEntityAccessPolicy_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", "__mj", pg_temp
AS $fn$
-- @mj-rls-policy-hash: 001c5d8110fa9f701bfbedf9d10da0ee56304f94fedfe91ea5dba214aa31eca2
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '2861DD69-94B4-475D-B3ED-F9663A25C58B'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (o."ID")::text FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1 FROM new_tbl AS n INNER JOIN old_tbl AS o ON n."ID" = o."ID" WHERE n."ID" IS DISTINCT FROM o."ID" OR n."UserID" IS DISTINCT FROM o."UserID"
        ) THEN
            RETURN NULL;
        END IF;
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '2861DD69-94B4-475D-B3ED-F9663A25C58B'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (
              SELECT (o."ID")::text FROM old_tbl AS o
              UNION
              SELECT (n."ID")::text FROM new_tbl AS n
          );
    ELSE
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '2861DD69-94B4-475D-B3ED-F9663A25C58B'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (n."ID")::text FROM new_tbl AS n);
    END IF;

    INSERT INTO "__mj"."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        u."EntityID",
        u."RecordUUID",
        u."RecordKey",
        u."PrincipalType",
        u."PrincipalID",
        BOOL_OR(u."CanRead"),
        BOOL_OR(u."CanUpdate"),
        BOOL_OR(u."CanDelete"),
        BOOL_OR(u."CanShare"),
        CAST(MAX(u."MaxVisibilityTier") AS SMALLINT),
        BOOL_OR(u."InheritUpHierarchy"),
        BOOL_OR(u."PropagatesToLinked"),
        u."SourceKind",
        u."SourceEntityID",
        u."SourceRecordKey",
        MAX(u."ExpiresAt")
    FROM (
        SELECT
            '2861DD69-94B4-475D-B3ED-F9663A25C58B'::uuid AS "EntityID",
            i."ID" AS "RecordUUID",
            (i."ID")::text::varchar(350) AS "RecordKey",
            'User'::varchar(50) AS "PrincipalType",
            (i."UserID")::uuid AS "PrincipalID",
            TRUE AS "CanRead",
            TRUE AS "CanUpdate",
            TRUE AS "CanDelete",
            FALSE AS "CanShare",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "InheritUpHierarchy",
            TRUE AS "PropagatesToLinked",
            'Owner'::varchar(30) AS "SourceKind",
            '2861DD69-94B4-475D-B3ED-F9663A25C58B'::uuid AS "SourceEntityID",
            (i."ID")::text::varchar(250) AS "SourceRecordKey",
            NULL::timestamptz AS "ExpiresAt"
        FROM new_tbl AS i
        WHERE i."ID" IS NOT NULL
  AND char_length((i."ID")::text) > 0
  AND (i."UserID")::uuid IS NOT NULL
    ) AS u
    GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

    RETURN NULL;
END;
$fn$;

COMMENT ON FUNCTION "__mj"."trgUserSetting_ProjectEntityAccessPolicy_func"() IS '@mj-rls-policy-hash: 001c5d8110fa9f701bfbedf9d10da0ee56304f94fedfe91ea5dba214aa31eca2';

REVOKE ALL ON FUNCTION "__mj"."trgUserSetting_ProjectEntityAccessPolicy_func"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "trgUserSetting_ProjectEntityAccessPolicy_ins" ON "__mj"."UserSetting";

DROP TRIGGER IF EXISTS "trgUserSetting_ProjectEntityAccessPolicy_upd" ON "__mj"."UserSetting";

DROP TRIGGER IF EXISTS "trgUserSetting_ProjectEntityAccessPolicy_del" ON "__mj"."UserSetting";

CREATE TRIGGER "trgUserSetting_ProjectEntityAccessPolicy_ins"
AFTER INSERT ON "__mj"."UserSetting"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserSetting_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgUserSetting_ProjectEntityAccessPolicy_upd"
AFTER UPDATE ON "__mj"."UserSetting"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserSetting_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgUserSetting_ProjectEntityAccessPolicy_del"
AFTER DELETE ON "__mj"."UserSetting"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserSetting_ProjectEntityAccessPolicy_func"();

DO $mj_rls_priv$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass";
        GRANT SELECT ON "__mj"."UserSetting" TO "mj_rls_bypass";
        IF pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
            ALTER FUNCTION "__mj"."trgUserSetting_ProjectEntityAccessPolicy_func"() OWNER TO "mj_rls_bypass";
        END IF;
    END IF;
END $mj_rls_priv$;

-- Policy Projection Trigger: MJ: User Work Surface Preferences (UserWorkSurfacePreference)
CREATE OR REPLACE FUNCTION "__mj"."trgUserWorkSurfacePreference_ProjectEntityAccessPolicy_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", "__mj", pg_temp
AS $fn$
-- @mj-rls-policy-hash: cf17e4582a66aa5df981a2a7d504148f60d585f4b01f991999782185cfccadcd
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (o."ID")::text FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1 FROM new_tbl AS n INNER JOIN old_tbl AS o ON n."ID" = o."ID" WHERE n."ID" IS DISTINCT FROM o."ID" OR n."UserID" IS DISTINCT FROM o."UserID"
        ) THEN
            RETURN NULL;
        END IF;
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (
              SELECT (o."ID")::text FROM old_tbl AS o
              UNION
              SELECT (n."ID")::text FROM new_tbl AS n
          );
    ELSE
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (n."ID")::text FROM new_tbl AS n);
    END IF;

    INSERT INTO "__mj"."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        u."EntityID",
        u."RecordUUID",
        u."RecordKey",
        u."PrincipalType",
        u."PrincipalID",
        BOOL_OR(u."CanRead"),
        BOOL_OR(u."CanUpdate"),
        BOOL_OR(u."CanDelete"),
        BOOL_OR(u."CanShare"),
        CAST(MAX(u."MaxVisibilityTier") AS SMALLINT),
        BOOL_OR(u."InheritUpHierarchy"),
        BOOL_OR(u."PropagatesToLinked"),
        u."SourceKind",
        u."SourceEntityID",
        u."SourceRecordKey",
        MAX(u."ExpiresAt")
    FROM (
        SELECT
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581'::uuid AS "EntityID",
            i."ID" AS "RecordUUID",
            (i."ID")::text::varchar(350) AS "RecordKey",
            'User'::varchar(50) AS "PrincipalType",
            (i."UserID")::uuid AS "PrincipalID",
            TRUE AS "CanRead",
            TRUE AS "CanUpdate",
            TRUE AS "CanDelete",
            FALSE AS "CanShare",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "InheritUpHierarchy",
            TRUE AS "PropagatesToLinked",
            'Owner'::varchar(30) AS "SourceKind",
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581'::uuid AS "SourceEntityID",
            (i."ID")::text::varchar(250) AS "SourceRecordKey",
            NULL::timestamptz AS "ExpiresAt"
        FROM new_tbl AS i
        WHERE i."ID" IS NOT NULL
  AND char_length((i."ID")::text) > 0
  AND (i."UserID")::uuid IS NOT NULL
    ) AS u
    GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

    RETURN NULL;
END;
$fn$;

COMMENT ON FUNCTION "__mj"."trgUserWorkSurfacePreference_ProjectEntityAccessPolicy_func"() IS '@mj-rls-policy-hash: cf17e4582a66aa5df981a2a7d504148f60d585f4b01f991999782185cfccadcd';

REVOKE ALL ON FUNCTION "__mj"."trgUserWorkSurfacePreference_ProjectEntityAccessPolicy_func"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "trgUserWorkSurfacePreference_ProjectEntityAccessPolicy_ins" ON "__mj"."UserWorkSurfacePreference";

DROP TRIGGER IF EXISTS "trgUserWorkSurfacePreference_ProjectEntityAccessPolicy_upd" ON "__mj"."UserWorkSurfacePreference";

DROP TRIGGER IF EXISTS "trgUserWorkSurfacePreference_ProjectEntityAccessPolicy_del" ON "__mj"."UserWorkSurfacePreference";

CREATE TRIGGER "trgUserWorkSurfacePreference_ProjectEntityAccessPolicy_ins"
AFTER INSERT ON "__mj"."UserWorkSurfacePreference"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserWorkSurfacePreference_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgUserWorkSurfacePreference_ProjectEntityAccessPolicy_upd"
AFTER UPDATE ON "__mj"."UserWorkSurfacePreference"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserWorkSurfacePreference_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgUserWorkSurfacePreference_ProjectEntityAccessPolicy_del"
AFTER DELETE ON "__mj"."UserWorkSurfacePreference"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgUserWorkSurfacePreference_ProjectEntityAccessPolicy_func"();

DO $mj_rls_priv$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass";
        GRANT SELECT ON "__mj"."UserWorkSurfacePreference" TO "mj_rls_bypass";
        IF pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
            ALTER FUNCTION "__mj"."trgUserWorkSurfacePreference_ProjectEntityAccessPolicy_func"() OWNER TO "mj_rls_bypass";
        END IF;
    END IF;
END $mj_rls_priv$;

-- Policy Projection Trigger: MJ: Work Activities (WorkActivity)
CREATE OR REPLACE FUNCTION "__mj"."trgWorkActivity_ProjectEntityAccessPolicy_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", "__mj", pg_temp
AS $fn$
-- @mj-rls-policy-hash: ba55010fcef962fe5103f1aacfd700df907fd8c2b24643e47a0e08e8be59d893
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (o."ID")::text FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1 FROM new_tbl AS n INNER JOIN old_tbl AS o ON n."ID" = o."ID" WHERE n."ID" IS DISTINCT FROM o."ID" OR n."OwnerUserID" IS DISTINCT FROM o."OwnerUserID"
        ) THEN
            RETURN NULL;
        END IF;
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (
              SELECT (o."ID")::text FROM old_tbl AS o
              UNION
              SELECT (n."ID")::text FROM new_tbl AS n
          );
    ELSE
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (n."ID")::text FROM new_tbl AS n);
    END IF;

    INSERT INTO "__mj"."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        u."EntityID",
        u."RecordUUID",
        u."RecordKey",
        u."PrincipalType",
        u."PrincipalID",
        BOOL_OR(u."CanRead"),
        BOOL_OR(u."CanUpdate"),
        BOOL_OR(u."CanDelete"),
        BOOL_OR(u."CanShare"),
        CAST(MAX(u."MaxVisibilityTier") AS SMALLINT),
        BOOL_OR(u."InheritUpHierarchy"),
        BOOL_OR(u."PropagatesToLinked"),
        u."SourceKind",
        u."SourceEntityID",
        u."SourceRecordKey",
        MAX(u."ExpiresAt")
    FROM (
        SELECT
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2'::uuid AS "EntityID",
            i."ID" AS "RecordUUID",
            (i."ID")::text::varchar(350) AS "RecordKey",
            'User'::varchar(50) AS "PrincipalType",
            (i."OwnerUserID")::uuid AS "PrincipalID",
            TRUE AS "CanRead",
            TRUE AS "CanUpdate",
            TRUE AS "CanDelete",
            FALSE AS "CanShare",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "InheritUpHierarchy",
            TRUE AS "PropagatesToLinked",
            'Owner'::varchar(30) AS "SourceKind",
            'C3438C1A-E6C6-44D2-8B6B-C121681388A2'::uuid AS "SourceEntityID",
            (i."ID")::text::varchar(250) AS "SourceRecordKey",
            NULL::timestamptz AS "ExpiresAt"
        FROM new_tbl AS i
        WHERE i."ID" IS NOT NULL
  AND char_length((i."ID")::text) > 0
  AND (i."OwnerUserID")::uuid IS NOT NULL
    ) AS u
    GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

    RETURN NULL;
END;
$fn$;

COMMENT ON FUNCTION "__mj"."trgWorkActivity_ProjectEntityAccessPolicy_func"() IS '@mj-rls-policy-hash: ba55010fcef962fe5103f1aacfd700df907fd8c2b24643e47a0e08e8be59d893';

REVOKE ALL ON FUNCTION "__mj"."trgWorkActivity_ProjectEntityAccessPolicy_func"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "trgWorkActivity_ProjectEntityAccessPolicy_ins" ON "__mj"."WorkActivity";

DROP TRIGGER IF EXISTS "trgWorkActivity_ProjectEntityAccessPolicy_upd" ON "__mj"."WorkActivity";

DROP TRIGGER IF EXISTS "trgWorkActivity_ProjectEntityAccessPolicy_del" ON "__mj"."WorkActivity";

CREATE TRIGGER "trgWorkActivity_ProjectEntityAccessPolicy_ins"
AFTER INSERT ON "__mj"."WorkActivity"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgWorkActivity_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgWorkActivity_ProjectEntityAccessPolicy_upd"
AFTER UPDATE ON "__mj"."WorkActivity"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgWorkActivity_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgWorkActivity_ProjectEntityAccessPolicy_del"
AFTER DELETE ON "__mj"."WorkActivity"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgWorkActivity_ProjectEntityAccessPolicy_func"();

DO $mj_rls_priv$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass";
        GRANT SELECT ON "__mj"."WorkActivity" TO "mj_rls_bypass";
        IF pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
            ALTER FUNCTION "__mj"."trgWorkActivity_ProjectEntityAccessPolicy_func"() OWNER TO "mj_rls_bypass";
        END IF;
    END IF;
END $mj_rls_priv$;

-- Policy Projection Trigger: MJ: Workspaces (Workspace)
CREATE OR REPLACE FUNCTION "__mj"."trgWorkspace_ProjectEntityAccessPolicy_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", "__mj", pg_temp
AS $fn$
-- @mj-rls-policy-hash: 1ab46a2b6998c573c98a73154b386c54b7406fe90ff03bdd1f45860c4a87359b
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '0E248F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (o."ID")::text FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1 FROM new_tbl AS n INNER JOIN old_tbl AS o ON n."ID" = o."ID" WHERE n."ID" IS DISTINCT FROM o."ID" OR n."UserID" IS DISTINCT FROM o."UserID"
        ) THEN
            RETURN NULL;
        END IF;
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '0E248F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (
              SELECT (o."ID")::text FROM old_tbl AS o
              UNION
              SELECT (n."ID")::text FROM new_tbl AS n
          );
    ELSE
        DELETE FROM "__mj"."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '0E248F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          AND rag."SourceKind" IN ('Owner')
          AND rag."SourceRecordKey" IN (SELECT DISTINCT (n."ID")::text FROM new_tbl AS n);
    END IF;

    INSERT INTO "__mj"."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        u."EntityID",
        u."RecordUUID",
        u."RecordKey",
        u."PrincipalType",
        u."PrincipalID",
        BOOL_OR(u."CanRead"),
        BOOL_OR(u."CanUpdate"),
        BOOL_OR(u."CanDelete"),
        BOOL_OR(u."CanShare"),
        CAST(MAX(u."MaxVisibilityTier") AS SMALLINT),
        BOOL_OR(u."InheritUpHierarchy"),
        BOOL_OR(u."PropagatesToLinked"),
        u."SourceKind",
        u."SourceEntityID",
        u."SourceRecordKey",
        MAX(u."ExpiresAt")
    FROM (
        SELECT
            '0E248F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "EntityID",
            i."ID" AS "RecordUUID",
            (i."ID")::text::varchar(350) AS "RecordKey",
            'User'::varchar(50) AS "PrincipalType",
            (i."UserID")::uuid AS "PrincipalID",
            TRUE AS "CanRead",
            TRUE AS "CanUpdate",
            TRUE AS "CanDelete",
            FALSE AS "CanShare",
            CAST(0 AS SMALLINT) AS "MaxVisibilityTier",
            FALSE AS "InheritUpHierarchy",
            TRUE AS "PropagatesToLinked",
            'Owner'::varchar(30) AS "SourceKind",
            '0E248F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "SourceEntityID",
            (i."ID")::text::varchar(250) AS "SourceRecordKey",
            NULL::timestamptz AS "ExpiresAt"
        FROM new_tbl AS i
        WHERE i."ID" IS NOT NULL
  AND char_length((i."ID")::text) > 0
  AND (i."UserID")::uuid IS NOT NULL
    ) AS u
    GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

    RETURN NULL;
END;
$fn$;

COMMENT ON FUNCTION "__mj"."trgWorkspace_ProjectEntityAccessPolicy_func"() IS '@mj-rls-policy-hash: 1ab46a2b6998c573c98a73154b386c54b7406fe90ff03bdd1f45860c4a87359b';

REVOKE ALL ON FUNCTION "__mj"."trgWorkspace_ProjectEntityAccessPolicy_func"() FROM PUBLIC;

DROP TRIGGER IF EXISTS "trgWorkspace_ProjectEntityAccessPolicy_ins" ON "__mj"."Workspace";

DROP TRIGGER IF EXISTS "trgWorkspace_ProjectEntityAccessPolicy_upd" ON "__mj"."Workspace";

DROP TRIGGER IF EXISTS "trgWorkspace_ProjectEntityAccessPolicy_del" ON "__mj"."Workspace";

CREATE TRIGGER "trgWorkspace_ProjectEntityAccessPolicy_ins"
AFTER INSERT ON "__mj"."Workspace"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgWorkspace_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgWorkspace_ProjectEntityAccessPolicy_upd"
AFTER UPDATE ON "__mj"."Workspace"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgWorkspace_ProjectEntityAccessPolicy_func"();

CREATE TRIGGER "trgWorkspace_ProjectEntityAccessPolicy_del"
AFTER DELETE ON "__mj"."Workspace"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION "__mj"."trgWorkspace_ProjectEntityAccessPolicy_func"();

DO $mj_rls_priv$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass";
        GRANT SELECT ON "__mj"."Workspace" TO "mj_rls_bypass";
        IF pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
            ALTER FUNCTION "__mj"."trgWorkspace_ProjectEntityAccessPolicy_func"() OWNER TO "mj_rls_bypass";
        END IF;
    END IF;
END $mj_rls_priv$;

-- Idempotent RecordAccessGrant Backfill for 15 Graduated Core Entities

DELETE FROM __mj."RecordAccessGrant"
WHERE "SourceEntityID" = '5190AF93-4C39-4429-BDAA-0AEB492A0256'::uuid
  AND "SourceKind" = 'Owner';
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID",
    BOOL_OR(u."CanRead"),
    BOOL_OR(u."CanUpdate"),
    BOOL_OR(u."CanDelete"),
    BOOL_OR(u."CanShare"),
    MAX(u."MaxVisibilityTier"),
    BOOL_OR(u."InheritUpHierarchy"),
    BOOL_OR(u."PropagatesToLinked"),
    u."SourceKind", u."SourceEntityID", u."SourceRecordKey", MAX(u."ExpiresAt")
FROM (
    SELECT
        '5190AF93-4C39-4429-BDAA-0AEB492A0256'::uuid AS "EntityID",
        src."ID" AS "RecordUUID",
        LOWER(src."ID"::text) AS "RecordKey",
        'User'::varchar(50) AS "PrincipalType",
        src."UserID" AS "PrincipalID",
        TRUE AS "CanRead",
        TRUE AS "CanUpdate",
        TRUE AS "CanDelete",
        FALSE AS "CanShare",
        0::smallint AS "MaxVisibilityTier",
        FALSE AS "InheritUpHierarchy",
        TRUE AS "PropagatesToLinked",
        'Owner'::varchar(30) AS "SourceKind",
        '5190AF93-4C39-4429-BDAA-0AEB492A0256'::uuid AS "SourceEntityID",
        LOWER(src."ID"::text) AS "SourceRecordKey",
        NULL::timestamptz AS "ExpiresAt"
    FROM __mj."AIAgentRun" AS src
    WHERE src."ID" IS NOT NULL
      AND src."UserID" IS NOT NULL
) AS u
GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

DELETE FROM __mj."RecordAccessGrant"
WHERE "SourceEntityID" = '17198778-E25A-4457-80AF-9E8C4961DC29'::uuid
  AND "SourceKind" = 'Owner';
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID",
    BOOL_OR(u."CanRead"),
    BOOL_OR(u."CanUpdate"),
    BOOL_OR(u."CanDelete"),
    BOOL_OR(u."CanShare"),
    MAX(u."MaxVisibilityTier"),
    BOOL_OR(u."InheritUpHierarchy"),
    BOOL_OR(u."PropagatesToLinked"),
    u."SourceKind", u."SourceEntityID", u."SourceRecordKey", MAX(u."ExpiresAt")
FROM (
    SELECT
        '17198778-E25A-4457-80AF-9E8C4961DC29'::uuid AS "EntityID",
        src."ID" AS "RecordUUID",
        LOWER(src."ID"::text) AS "RecordKey",
        'User'::varchar(50) AS "PrincipalType",
        src."UserID" AS "PrincipalID",
        TRUE AS "CanRead",
        TRUE AS "CanUpdate",
        TRUE AS "CanDelete",
        FALSE AS "CanShare",
        0::smallint AS "MaxVisibilityTier",
        FALSE AS "InheritUpHierarchy",
        TRUE AS "PropagatesToLinked",
        'Owner'::varchar(30) AS "SourceKind",
        '17198778-E25A-4457-80AF-9E8C4961DC29'::uuid AS "SourceEntityID",
        LOWER(src."ID"::text) AS "SourceRecordKey",
        NULL::timestamptz AS "ExpiresAt"
    FROM __mj."AIAgentSession" AS src
    WHERE src."ID" IS NOT NULL
      AND src."UserID" IS NOT NULL
) AS u
GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

DELETE FROM __mj."RecordAccessGrant"
WHERE "SourceEntityID" = '62925804-D598-45A7-A338-B2604AE96F11'::uuid
  AND "SourceKind" = 'Owner';
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID",
    BOOL_OR(u."CanRead"),
    BOOL_OR(u."CanUpdate"),
    BOOL_OR(u."CanDelete"),
    BOOL_OR(u."CanShare"),
    MAX(u."MaxVisibilityTier"),
    BOOL_OR(u."InheritUpHierarchy"),
    BOOL_OR(u."PropagatesToLinked"),
    u."SourceKind", u."SourceEntityID", u."SourceRecordKey", MAX(u."ExpiresAt")
FROM (
    SELECT
        '62925804-D598-45A7-A338-B2604AE96F11'::uuid AS "EntityID",
        src."ID" AS "RecordUUID",
        LOWER(src."ID"::text) AS "RecordKey",
        'User'::varchar(50) AS "PrincipalType",
        src."UserID" AS "PrincipalID",
        TRUE AS "CanRead",
        TRUE AS "CanUpdate",
        TRUE AS "CanDelete",
        FALSE AS "CanShare",
        0::smallint AS "MaxVisibilityTier",
        FALSE AS "InheritUpHierarchy",
        TRUE AS "PropagatesToLinked",
        'Owner'::varchar(30) AS "SourceKind",
        '62925804-D598-45A7-A338-B2604AE96F11'::uuid AS "SourceEntityID",
        LOWER(src."ID"::text) AS "SourceRecordKey",
        NULL::timestamptz AS "ExpiresAt"
    FROM __mj."AIAgentUserPolicy" AS src
    WHERE src."ID" IS NOT NULL
      AND src."UserID" IS NOT NULL
) AS u
GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

DELETE FROM __mj."RecordAccessGrant"
WHERE "SourceEntityID" = '3E8F0511-B777-491B-8F20-B4F7DDD9C2F0'::uuid
  AND "SourceKind" = 'Owner';
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID",
    BOOL_OR(u."CanRead"),
    BOOL_OR(u."CanUpdate"),
    BOOL_OR(u."CanDelete"),
    BOOL_OR(u."CanShare"),
    MAX(u."MaxVisibilityTier"),
    BOOL_OR(u."InheritUpHierarchy"),
    BOOL_OR(u."PropagatesToLinked"),
    u."SourceKind", u."SourceEntityID", u."SourceRecordKey", MAX(u."ExpiresAt")
FROM (
    SELECT
        '3E8F0511-B777-491B-8F20-B4F7DDD9C2F0'::uuid AS "EntityID",
        src."ID" AS "RecordUUID",
        LOWER(src."ID"::text) AS "RecordKey",
        'User'::varchar(50) AS "PrincipalType",
        src."OwnerUserID" AS "PrincipalID",
        TRUE AS "CanRead",
        TRUE AS "CanUpdate",
        TRUE AS "CanDelete",
        FALSE AS "CanShare",
        0::smallint AS "MaxVisibilityTier",
        FALSE AS "InheritUpHierarchy",
        TRUE AS "PropagatesToLinked",
        'Owner'::varchar(30) AS "SourceKind",
        '3E8F0511-B777-491B-8F20-B4F7DDD9C2F0'::uuid AS "SourceEntityID",
        LOWER(src."ID"::text) AS "SourceRecordKey",
        NULL::timestamptz AS "ExpiresAt"
    FROM __mj."NotetakerTemplate" AS src
    WHERE src."ID" IS NOT NULL
      AND src."OwnerUserID" IS NOT NULL
    UNION ALL
    SELECT
        '3E8F0511-B777-491B-8F20-B4F7DDD9C2F0'::uuid AS "EntityID",
        src."ID" AS "RecordUUID",
        LOWER(src."ID"::text) AS "RecordKey",
        'Public'::varchar(50) AS "PrincipalType",
        NULL::uuid AS "PrincipalID",
        TRUE AS "CanRead",
        FALSE AS "CanUpdate",
        FALSE AS "CanDelete",
        FALSE AS "CanShare",
        3::smallint AS "MaxVisibilityTier",
        FALSE AS "InheritUpHierarchy",
        TRUE AS "PropagatesToLinked",
        'Owner'::varchar(30) AS "SourceKind",
        '3E8F0511-B777-491B-8F20-B4F7DDD9C2F0'::uuid AS "SourceEntityID",
        LOWER(src."ID"::text) AS "SourceRecordKey",
        NULL::timestamptz AS "ExpiresAt"
    FROM __mj."NotetakerTemplate" AS src
    WHERE src."ID" IS NOT NULL
      AND src."Scope" IN ('System', 'Organization')
) AS u
GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

DELETE FROM __mj."RecordAccessGrant"
WHERE "SourceEntityID" = 'EC238F34-2837-EF11-86D4-6045BDEE16E6'::uuid
  AND "SourceKind" = 'Owner';
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID",
    BOOL_OR(u."CanRead"),
    BOOL_OR(u."CanUpdate"),
    BOOL_OR(u."CanDelete"),
    BOOL_OR(u."CanShare"),
    MAX(u."MaxVisibilityTier"),
    BOOL_OR(u."InheritUpHierarchy"),
    BOOL_OR(u."PropagatesToLinked"),
    u."SourceKind", u."SourceEntityID", u."SourceRecordKey", MAX(u."ExpiresAt")
FROM (
    SELECT
        'EC238F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "EntityID",
        src."ID" AS "RecordUUID",
        LOWER(src."ID"::text) AS "RecordKey",
        'User'::varchar(50) AS "PrincipalType",
        src."UserID" AS "PrincipalID",
        TRUE AS "CanRead",
        TRUE AS "CanUpdate",
        TRUE AS "CanDelete",
        FALSE AS "CanShare",
        0::smallint AS "MaxVisibilityTier",
        FALSE AS "InheritUpHierarchy",
        TRUE AS "PropagatesToLinked",
        'Owner'::varchar(30) AS "SourceKind",
        'EC238F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "SourceEntityID",
        LOWER(src."ID"::text) AS "SourceRecordKey",
        NULL::timestamptz AS "ExpiresAt"
    FROM __mj."UserApplication" AS src
    WHERE src."ID" IS NOT NULL
      AND src."UserID" IS NOT NULL
) AS u
GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

DELETE FROM __mj."RecordAccessGrant"
WHERE "SourceEntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'::uuid
  AND "SourceKind" = 'Owner';
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID",
    BOOL_OR(u."CanRead"),
    BOOL_OR(u."CanUpdate"),
    BOOL_OR(u."CanDelete"),
    BOOL_OR(u."CanShare"),
    MAX(u."MaxVisibilityTier"),
    BOOL_OR(u."InheritUpHierarchy"),
    BOOL_OR(u."PropagatesToLinked"),
    u."SourceKind", u."SourceEntityID", u."SourceRecordKey", MAX(u."ExpiresAt")
FROM (
    SELECT
        'B37E9516-3933-4B91-899B-9B192F025C71'::uuid AS "EntityID",
        src."ID" AS "RecordUUID",
        LOWER(src."ID"::text) AS "RecordKey",
        'User'::varchar(50) AS "PrincipalType",
        src."UserID" AS "PrincipalID",
        TRUE AS "CanRead",
        TRUE AS "CanUpdate",
        TRUE AS "CanDelete",
        FALSE AS "CanShare",
        0::smallint AS "MaxVisibilityTier",
        FALSE AS "InheritUpHierarchy",
        TRUE AS "PropagatesToLinked",
        'Owner'::varchar(30) AS "SourceKind",
        'B37E9516-3933-4B91-899B-9B192F025C71'::uuid AS "SourceEntityID",
        LOWER(src."ID"::text) AS "SourceRecordKey",
        NULL::timestamptz AS "ExpiresAt"
    FROM __mj."UserConnectedAccount" AS src
    WHERE src."ID" IS NOT NULL
      AND src."UserID" IS NOT NULL
) AS u
GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

DELETE FROM __mj."RecordAccessGrant"
WHERE "SourceEntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'::uuid
  AND "SourceKind" = 'Owner';
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID",
    BOOL_OR(u."CanRead"),
    BOOL_OR(u."CanUpdate"),
    BOOL_OR(u."CanDelete"),
    BOOL_OR(u."CanShare"),
    MAX(u."MaxVisibilityTier"),
    BOOL_OR(u."InheritUpHierarchy"),
    BOOL_OR(u."PropagatesToLinked"),
    u."SourceKind", u."SourceEntityID", u."SourceRecordKey", MAX(u."ExpiresAt")
FROM (
    SELECT
        '4C1492B5-6101-4041-BAC1-91B0ADB5E622'::uuid AS "EntityID",
        src."ID" AS "RecordUUID",
        LOWER(src."ID"::text) AS "RecordKey",
        'User'::varchar(50) AS "PrincipalType",
        src."UserID" AS "PrincipalID",
        TRUE AS "CanRead",
        TRUE AS "CanUpdate",
        TRUE AS "CanDelete",
        FALSE AS "CanShare",
        0::smallint AS "MaxVisibilityTier",
        FALSE AS "InheritUpHierarchy",
        TRUE AS "PropagatesToLinked",
        'Owner'::varchar(30) AS "SourceKind",
        '4C1492B5-6101-4041-BAC1-91B0ADB5E622'::uuid AS "SourceEntityID",
        LOWER(src."ID"::text) AS "SourceRecordKey",
        NULL::timestamptz AS "ExpiresAt"
    FROM __mj."UserConnectedAccountBinding" AS src
    WHERE src."ID" IS NOT NULL
      AND src."UserID" IS NOT NULL
) AS u
GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

DELETE FROM __mj."RecordAccessGrant"
WHERE "SourceEntityID" = 'D6238F34-2837-EF11-86D4-6045BDEE16E6'::uuid
  AND "SourceKind" = 'Owner';
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID",
    BOOL_OR(u."CanRead"),
    BOOL_OR(u."CanUpdate"),
    BOOL_OR(u."CanDelete"),
    BOOL_OR(u."CanShare"),
    MAX(u."MaxVisibilityTier"),
    BOOL_OR(u."InheritUpHierarchy"),
    BOOL_OR(u."PropagatesToLinked"),
    u."SourceKind", u."SourceEntityID", u."SourceRecordKey", MAX(u."ExpiresAt")
FROM (
    SELECT
        'D6238F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "EntityID",
        src."ID" AS "RecordUUID",
        LOWER(src."ID"::text) AS "RecordKey",
        'User'::varchar(50) AS "PrincipalType",
        src."UserID" AS "PrincipalID",
        TRUE AS "CanRead",
        TRUE AS "CanUpdate",
        TRUE AS "CanDelete",
        FALSE AS "CanShare",
        0::smallint AS "MaxVisibilityTier",
        FALSE AS "InheritUpHierarchy",
        TRUE AS "PropagatesToLinked",
        'Owner'::varchar(30) AS "SourceKind",
        'D6238F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "SourceEntityID",
        LOWER(src."ID"::text) AS "SourceRecordKey",
        NULL::timestamptz AS "ExpiresAt"
    FROM __mj."UserFavorite" AS src
    WHERE src."ID" IS NOT NULL
      AND src."UserID" IS NOT NULL
) AS u
GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

DELETE FROM __mj."RecordAccessGrant"
WHERE "SourceEntityID" = '4B35F25F-D5E7-4489-B722-29B75AF384A8'::uuid
  AND "SourceKind" = 'Owner';
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID",
    BOOL_OR(u."CanRead"),
    BOOL_OR(u."CanUpdate"),
    BOOL_OR(u."CanDelete"),
    BOOL_OR(u."CanShare"),
    MAX(u."MaxVisibilityTier"),
    BOOL_OR(u."InheritUpHierarchy"),
    BOOL_OR(u."PropagatesToLinked"),
    u."SourceKind", u."SourceEntityID", u."SourceRecordKey", MAX(u."ExpiresAt")
FROM (
    SELECT
        '4B35F25F-D5E7-4489-B722-29B75AF384A8'::uuid AS "EntityID",
        src."ID" AS "RecordUUID",
        LOWER(src."ID"::text) AS "RecordKey",
        'User'::varchar(50) AS "PrincipalType",
        src."UserID" AS "PrincipalID",
        TRUE AS "CanRead",
        TRUE AS "CanUpdate",
        TRUE AS "CanDelete",
        FALSE AS "CanShare",
        0::smallint AS "MaxVisibilityTier",
        FALSE AS "InheritUpHierarchy",
        TRUE AS "PropagatesToLinked",
        'Owner'::varchar(30) AS "SourceKind",
        '4B35F25F-D5E7-4489-B722-29B75AF384A8'::uuid AS "SourceEntityID",
        LOWER(src."ID"::text) AS "SourceRecordKey",
        NULL::timestamptz AS "ExpiresAt"
    FROM __mj."UserNotificationPreference" AS src
    WHERE src."ID" IS NOT NULL
      AND src."UserID" IS NOT NULL
) AS u
GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

DELETE FROM __mj."RecordAccessGrant"
WHERE "SourceEntityID" = '14248F34-2837-EF11-86D4-6045BDEE16E6'::uuid
  AND "SourceKind" = 'Owner';
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID",
    BOOL_OR(u."CanRead"),
    BOOL_OR(u."CanUpdate"),
    BOOL_OR(u."CanDelete"),
    BOOL_OR(u."CanShare"),
    MAX(u."MaxVisibilityTier"),
    BOOL_OR(u."InheritUpHierarchy"),
    BOOL_OR(u."PropagatesToLinked"),
    u."SourceKind", u."SourceEntityID", u."SourceRecordKey", MAX(u."ExpiresAt")
FROM (
    SELECT
        '14248F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "EntityID",
        src."ID" AS "RecordUUID",
        LOWER(src."ID"::text) AS "RecordKey",
        'User'::varchar(50) AS "PrincipalType",
        src."UserID" AS "PrincipalID",
        TRUE AS "CanRead",
        TRUE AS "CanUpdate",
        FALSE AS "CanDelete",
        FALSE AS "CanShare",
        0::smallint AS "MaxVisibilityTier",
        FALSE AS "InheritUpHierarchy",
        TRUE AS "PropagatesToLinked",
        'Owner'::varchar(30) AS "SourceKind",
        '14248F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "SourceEntityID",
        LOWER(src."ID"::text) AS "SourceRecordKey",
        NULL::timestamptz AS "ExpiresAt"
    FROM __mj."UserNotification" AS src
    WHERE src."ID" IS NOT NULL
      AND src."UserID" IS NOT NULL
) AS u
GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

DELETE FROM __mj."RecordAccessGrant"
WHERE "SourceEntityID" = 'E3238F34-2837-EF11-86D4-6045BDEE16E6'::uuid
  AND "SourceKind" = 'Owner';
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID",
    BOOL_OR(u."CanRead"),
    BOOL_OR(u."CanUpdate"),
    BOOL_OR(u."CanDelete"),
    BOOL_OR(u."CanShare"),
    MAX(u."MaxVisibilityTier"),
    BOOL_OR(u."InheritUpHierarchy"),
    BOOL_OR(u."PropagatesToLinked"),
    u."SourceKind", u."SourceEntityID", u."SourceRecordKey", MAX(u."ExpiresAt")
FROM (
    SELECT
        'E3238F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "EntityID",
        src."ID" AS "RecordUUID",
        LOWER(src."ID"::text) AS "RecordKey",
        'User'::varchar(50) AS "PrincipalType",
        src."UserID" AS "PrincipalID",
        TRUE AS "CanRead",
        TRUE AS "CanUpdate",
        TRUE AS "CanDelete",
        FALSE AS "CanShare",
        0::smallint AS "MaxVisibilityTier",
        FALSE AS "InheritUpHierarchy",
        TRUE AS "PropagatesToLinked",
        'Owner'::varchar(30) AS "SourceKind",
        'E3238F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "SourceEntityID",
        LOWER(src."ID"::text) AS "SourceRecordKey",
        NULL::timestamptz AS "ExpiresAt"
    FROM __mj."UserRecordLog" AS src
    WHERE src."ID" IS NOT NULL
      AND src."UserID" IS NOT NULL
) AS u
GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

DELETE FROM __mj."RecordAccessGrant"
WHERE "SourceEntityID" = '2861DD69-94B4-475D-B3ED-F9663A25C58B'::uuid
  AND "SourceKind" = 'Owner';
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID",
    BOOL_OR(u."CanRead"),
    BOOL_OR(u."CanUpdate"),
    BOOL_OR(u."CanDelete"),
    BOOL_OR(u."CanShare"),
    MAX(u."MaxVisibilityTier"),
    BOOL_OR(u."InheritUpHierarchy"),
    BOOL_OR(u."PropagatesToLinked"),
    u."SourceKind", u."SourceEntityID", u."SourceRecordKey", MAX(u."ExpiresAt")
FROM (
    SELECT
        '2861DD69-94B4-475D-B3ED-F9663A25C58B'::uuid AS "EntityID",
        src."ID" AS "RecordUUID",
        LOWER(src."ID"::text) AS "RecordKey",
        'User'::varchar(50) AS "PrincipalType",
        src."UserID" AS "PrincipalID",
        TRUE AS "CanRead",
        TRUE AS "CanUpdate",
        TRUE AS "CanDelete",
        FALSE AS "CanShare",
        0::smallint AS "MaxVisibilityTier",
        FALSE AS "InheritUpHierarchy",
        TRUE AS "PropagatesToLinked",
        'Owner'::varchar(30) AS "SourceKind",
        '2861DD69-94B4-475D-B3ED-F9663A25C58B'::uuid AS "SourceEntityID",
        LOWER(src."ID"::text) AS "SourceRecordKey",
        NULL::timestamptz AS "ExpiresAt"
    FROM __mj."UserSetting" AS src
    WHERE src."ID" IS NOT NULL
      AND src."UserID" IS NOT NULL
) AS u
GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

DELETE FROM __mj."RecordAccessGrant"
WHERE "SourceEntityID" = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'::uuid
  AND "SourceKind" = 'Owner';
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID",
    BOOL_OR(u."CanRead"),
    BOOL_OR(u."CanUpdate"),
    BOOL_OR(u."CanDelete"),
    BOOL_OR(u."CanShare"),
    MAX(u."MaxVisibilityTier"),
    BOOL_OR(u."InheritUpHierarchy"),
    BOOL_OR(u."PropagatesToLinked"),
    u."SourceKind", u."SourceEntityID", u."SourceRecordKey", MAX(u."ExpiresAt")
FROM (
    SELECT
        'FE0748AD-CE46-4B79-AAAC-BD39B752F581'::uuid AS "EntityID",
        src."ID" AS "RecordUUID",
        LOWER(src."ID"::text) AS "RecordKey",
        'User'::varchar(50) AS "PrincipalType",
        src."UserID" AS "PrincipalID",
        TRUE AS "CanRead",
        TRUE AS "CanUpdate",
        TRUE AS "CanDelete",
        FALSE AS "CanShare",
        0::smallint AS "MaxVisibilityTier",
        FALSE AS "InheritUpHierarchy",
        TRUE AS "PropagatesToLinked",
        'Owner'::varchar(30) AS "SourceKind",
        'FE0748AD-CE46-4B79-AAAC-BD39B752F581'::uuid AS "SourceEntityID",
        LOWER(src."ID"::text) AS "SourceRecordKey",
        NULL::timestamptz AS "ExpiresAt"
    FROM __mj."UserWorkSurfacePreference" AS src
    WHERE src."ID" IS NOT NULL
      AND src."UserID" IS NOT NULL
) AS u
GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

DELETE FROM __mj."RecordAccessGrant"
WHERE "SourceEntityID" = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'::uuid
  AND "SourceKind" = 'Owner';
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID",
    BOOL_OR(u."CanRead"),
    BOOL_OR(u."CanUpdate"),
    BOOL_OR(u."CanDelete"),
    BOOL_OR(u."CanShare"),
    MAX(u."MaxVisibilityTier"),
    BOOL_OR(u."InheritUpHierarchy"),
    BOOL_OR(u."PropagatesToLinked"),
    u."SourceKind", u."SourceEntityID", u."SourceRecordKey", MAX(u."ExpiresAt")
FROM (
    SELECT
        'C3438C1A-E6C6-44D2-8B6B-C121681388A2'::uuid AS "EntityID",
        src."ID" AS "RecordUUID",
        LOWER(src."ID"::text) AS "RecordKey",
        'User'::varchar(50) AS "PrincipalType",
        src."OwnerUserID" AS "PrincipalID",
        TRUE AS "CanRead",
        TRUE AS "CanUpdate",
        TRUE AS "CanDelete",
        FALSE AS "CanShare",
        0::smallint AS "MaxVisibilityTier",
        FALSE AS "InheritUpHierarchy",
        TRUE AS "PropagatesToLinked",
        'Owner'::varchar(30) AS "SourceKind",
        'C3438C1A-E6C6-44D2-8B6B-C121681388A2'::uuid AS "SourceEntityID",
        LOWER(src."ID"::text) AS "SourceRecordKey",
        NULL::timestamptz AS "ExpiresAt"
    FROM __mj."WorkActivity" AS src
    WHERE src."ID" IS NOT NULL
      AND src."OwnerUserID" IS NOT NULL
) AS u
GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

DELETE FROM __mj."RecordAccessGrant"
WHERE "SourceEntityID" = '0E248F34-2837-EF11-86D4-6045BDEE16E6'::uuid
  AND "SourceKind" = 'Owner';
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID",
    BOOL_OR(u."CanRead"),
    BOOL_OR(u."CanUpdate"),
    BOOL_OR(u."CanDelete"),
    BOOL_OR(u."CanShare"),
    MAX(u."MaxVisibilityTier"),
    BOOL_OR(u."InheritUpHierarchy"),
    BOOL_OR(u."PropagatesToLinked"),
    u."SourceKind", u."SourceEntityID", u."SourceRecordKey", MAX(u."ExpiresAt")
FROM (
    SELECT
        '0E248F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "EntityID",
        src."ID" AS "RecordUUID",
        LOWER(src."ID"::text) AS "RecordKey",
        'User'::varchar(50) AS "PrincipalType",
        src."UserID" AS "PrincipalID",
        TRUE AS "CanRead",
        TRUE AS "CanUpdate",
        TRUE AS "CanDelete",
        FALSE AS "CanShare",
        0::smallint AS "MaxVisibilityTier",
        FALSE AS "InheritUpHierarchy",
        TRUE AS "PropagatesToLinked",
        'Owner'::varchar(30) AS "SourceKind",
        '0E248F34-2837-EF11-86D4-6045BDEE16E6'::uuid AS "SourceEntityID",
        LOWER(src."ID"::text) AS "SourceRecordKey",
        NULL::timestamptz AS "ExpiresAt"
    FROM __mj."Workspace" AS src
    WHERE src."ID" IS NOT NULL
      AND src."UserID" IS NOT NULL
) AS u
GROUP BY u."EntityID", u."RecordUUID", u."RecordKey", u."PrincipalType", u."PrincipalID", u."SourceKind", u."SourceEntityID", u."SourceRecordKey";

UPDATE __mj."Entity"
SET "RecordAccessModel" = 'RecordGrant'
WHERE "Name" IN (
    'MJ: AI Agent Runs',
    'MJ: AI Agent Sessions',
    'MJ: AI Agent User Policies',
    'MJ: Notetaker Templates',
    'MJ: User Applications',
    'MJ: User Connected Accounts',
    'MJ: User Connected Account Bindings',
    'MJ: User Favorites',
    'MJ: User Notification Preferences',
    'MJ: User Notifications',
    'MJ: User Record Logs',
    'MJ: User Settings',
    'MJ: User Work Surface Preferences',
    'MJ: Work Activities',
    'MJ: Workspaces'
);

-- -----------------------------------------------------------------------------
-- 3. Pillar 4 Filtered Covering Indexes
-- -----------------------------------------------------------------------------
CREATE INDEX "IDX_RLS_AIAgentRunStep_TargetLogID_StepType"
    ON __mj."AIAgentRunStep" ("TargetLogID", "StepType")
    INCLUDE ("AgentRunID")
    WHERE "TargetLogID" IS NOT NULL;

CREATE INDEX "IDX_RLS_FileEntityRecordLink_FileID_EntityID_RecordUUID"
    ON __mj."FileEntityRecordLink" ("FileID", "EntityID", "RecordUUID");

CREATE INDEX "IDX_RLS_Conversation_ExternalID_Active"
    ON __mj."Conversation" ("ExternalID")
    INCLUDE ("ParentID", "__mj_DeletedAt")
    WHERE "ExternalID" IS NOT NULL;

-- Restore FORCE ROW LEVEL SECURITY on every __mj base table that had it before this migration.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN SELECT tbl FROM _mj_rls_perf_2100_forced_rls
  LOOP
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', r.tbl);
  END LOOP;
END $$;
