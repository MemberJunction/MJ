-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612072230__v6.3.x__RecordAccess_Core_Projections_And_Backfill.sql
-- ============================================================================
-- Slice 2: Core Projections, Hierarchy Closures & Initial Backfill
-- Plan: plans/mj-core-record-access-framework.md (Section 6.1 / Section 7 Slice 2)
--
-- Scope:
--   1. Least-privilege grants for mj_rls_bypass (SELECT on the 7 Core source
--      tables + DML on RecordAccessGrant / RecordHierarchyClosure) so SECURITY
--      DEFINER trigger functions read full source state under active RLS.
--   2. Canonical record-key & UUID parsing helper matching SQL Server & TS
--      CanonicalizeRecordKeyAndUUID bit-for-bit (raw UUID / 'ID|<uuid>' ->
--      RecordUUID + lowercase key; composite <= 350 -> lowercase key;
--      > 350 -> 'sha256:' + lowercase UTF-8 SHA-256 hex).
--   3. Projection & hierarchy closure triggers (SECURITY DEFINER, owned by
--      mj_rls_bypass when present, EXECUTE revoked from PUBLIC):
--        - __mj."AccessControlRule"    -> __mj."RecordAccessGrant" (SourceKind='AccessControlRule')
--        - __mj."ResourcePermission"   -> __mj."RecordAccessGrant" (SourceKind='ResourcePermission')
--        - __mj."ResourceType"         -> cascade refresh for EntityID changes
--        - __mj."ArtifactPermission"   -> __mj."RecordAccessGrant" (SourceKind='ArtifactPermission')
--        - __mj."CollectionPermission" -> __mj."RecordAccessGrant" (SourceKind='CollectionPermission')
--        - __mj."Collection" (OwnerID) -> __mj."RecordAccessGrant" (SourceKind='Owner')
--        - __mj."Employee" (SupervisorID) -> __mj."RecordHierarchyClosure" ('Reporting')
--        - __mj."Collection" (ParentID)   -> __mj."RecordHierarchyClosure" ('Containment')
--   4. Idempotent initial backfill for both Core hierarchy closures and all 5
--      Core grant sources + atomic Entity flip on MJ: Collections:
--        HasContainmentClosure = TRUE, RecordAccessModel = 'RecordGrant'.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

-- -----------------------------------------------------------------------------
-- 1. Least-privilege source-table & substrate grants for mj_rls_bypass
-- -----------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT SELECT ON __mj."AccessControlRule" TO mj_rls_bypass;
        GRANT SELECT ON __mj."ResourcePermission" TO mj_rls_bypass;
        GRANT SELECT ON __mj."ResourceType" TO mj_rls_bypass;
        GRANT SELECT ON __mj."ArtifactPermission" TO mj_rls_bypass;
        GRANT SELECT ON __mj."CollectionPermission" TO mj_rls_bypass;
        GRANT SELECT ON __mj."Collection" TO mj_rls_bypass;
        GRANT SELECT ON __mj."Employee" TO mj_rls_bypass;
        GRANT SELECT, INSERT, UPDATE, DELETE ON __mj."RecordAccessGrant" TO mj_rls_bypass;
        GRANT SELECT, INSERT, UPDATE, DELETE ON __mj."RecordHierarchyClosure" TO mj_rls_bypass;
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Stateless canonical record key & UUID normalizer
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION __mj."fn_mj_rls_canonicalize_record_key"(
    p_raw_key TEXT,
    OUT record_uuid UUID,
    OUT record_key VARCHAR(350)
)
RETURNS RECORD
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_trimmed TEXT;
    v_norm TEXT;
    v_uuid_text TEXT;
BEGIN
    IF p_raw_key IS NULL THEN
        record_uuid := NULL;
        record_key := NULL;
        RETURN;
    END IF;

    v_trimmed := btrim(p_raw_key, E' \t\r\n\f\v\u00a0');
    IF length(v_trimmed) = 0 THEN
        record_uuid := NULL;
        record_key := NULL;
        RETURN;
    END IF;

    v_norm := lower(v_trimmed);
    record_uuid := NULL;

    IF length(v_trimmed) = 39 AND upper(left(v_trimmed, 3)) = 'ID|' THEN
        v_uuid_text := substring(v_trimmed FROM 4 FOR 36);
        IF v_uuid_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
            record_uuid := v_uuid_text::uuid;
        END IF;
    ELSIF length(v_trimmed) = 36 THEN
        IF v_trimmed ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
            record_uuid := v_trimmed::uuid;
        END IF;
    END IF;

    IF record_uuid IS NOT NULL THEN
        record_key := lower(record_uuid::text);
    ELSIF octet_length(convert_to(v_norm, 'UTF8')) <= 350 THEN
        record_key := v_norm;
    ELSE
        record_key := 'sha256:' || encode(sha256(convert_to(v_norm, 'UTF8')), 'hex');
    END IF;
END;
$fn$;

GRANT EXECUTE ON FUNCTION __mj."fn_mj_rls_canonicalize_record_key"(TEXT) TO PUBLIC;

-- -----------------------------------------------------------------------------
-- 3. Trigger: __mj."AccessControlRule" -> __mj."RecordAccessGrant"
--    Excludes CanCreate-only rules intentionally (app-enforced pre-insert).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION __mj."trgAccessControlRule_ProjectRecordAccessGrant_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'F6B17CA4-F2D6-47E7-9F97-7B3D1C183826'::uuid
          AND rag."SourceKind" = 'AccessControlRule'
          AND rag."SourceRecordKey" IN (SELECT DISTINCT lower(o."ID"::text) FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'F6B17CA4-F2D6-47E7-9F97-7B3D1C183826'::uuid
          AND rag."SourceKind" = 'AccessControlRule'
          AND rag."SourceRecordKey" IN (
              SELECT lower(o."ID"::text) FROM old_tbl AS o
              UNION
              SELECT lower(n."ID"::text) FROM new_tbl AS n
          );
    ELSE
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'F6B17CA4-F2D6-47E7-9F97-7B3D1C183826'::uuid
          AND rag."SourceKind" = 'AccessControlRule'
          AND rag."SourceRecordKey" IN (SELECT DISTINCT lower(n."ID"::text) FROM new_tbl AS n);
    END IF;

    INSERT INTO __mj."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        i."EntityID",
        parsed.record_uuid,
        parsed.record_key,
        i."GranteeType",
        CASE WHEN i."GranteeType" IN ('Everyone', 'Public') THEN NULL::uuid ELSE i."GranteeID" END,
        i."CanRead",
        i."CanUpdate",
        i."CanDelete",
        i."CanShare",
        CASE
            WHEN i."GranteeType" IN ('Everyone', 'Public') THEN 3
            WHEN i."GranteeType" = 'Role' THEN 1
            ELSE 0
        END,
        FALSE,
        TRUE,
        'AccessControlRule',
        'F6B17CA4-F2D6-47E7-9F97-7B3D1C183826'::uuid,
        lower(i."ID"::text),
        i."ExpiresAt"
    FROM new_tbl AS i
    CROSS JOIN LATERAL __mj."fn_mj_rls_canonicalize_record_key"(i."RecordID") AS parsed
    WHERE (i."CanRead" OR i."CanUpdate" OR i."CanDelete" OR i."CanShare")
      AND parsed.record_key IS NOT NULL
      AND (i."GranteeType" IN ('Everyone', 'Public') OR i."GranteeID" IS NOT NULL);

    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgAccessControlRule_ProjectRecordAccessGrant" ON __mj."AccessControlRule";
DROP TRIGGER IF EXISTS "trgAccessControlRule_ProjectRecordAccessGrant_ins" ON __mj."AccessControlRule";
DROP TRIGGER IF EXISTS "trgAccessControlRule_ProjectRecordAccessGrant_upd" ON __mj."AccessControlRule";
DROP TRIGGER IF EXISTS "trgAccessControlRule_ProjectRecordAccessGrant_del" ON __mj."AccessControlRule";

CREATE TRIGGER "trgAccessControlRule_ProjectRecordAccessGrant_ins"
AFTER INSERT ON __mj."AccessControlRule"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgAccessControlRule_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgAccessControlRule_ProjectRecordAccessGrant_upd"
AFTER UPDATE ON __mj."AccessControlRule"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgAccessControlRule_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgAccessControlRule_ProjectRecordAccessGrant_del"
AFTER DELETE ON __mj."AccessControlRule"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgAccessControlRule_ProjectRecordAccessGrant_func"();

-- -----------------------------------------------------------------------------
-- 4. Trigger: __mj."ResourcePermission" & __mj."ResourceType" -> __mj."RecordAccessGrant"
--    Projects Approved permissions where StartSharingAt is null or <= NOW().
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION __mj."trgResourcePermission_ProjectRecordAccessGrant_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_now_utc TIMESTAMPTZ := clock_timestamp();
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '201852E1-4587-EF11-8473-6045BDF077EE'::uuid
          AND rag."SourceKind" = 'ResourcePermission'
          AND rag."SourceRecordKey" IN (SELECT DISTINCT lower(o."ID"::text) FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '201852E1-4587-EF11-8473-6045BDF077EE'::uuid
          AND rag."SourceKind" = 'ResourcePermission'
          AND rag."SourceRecordKey" IN (
              SELECT lower(o."ID"::text) FROM old_tbl AS o
              UNION
              SELECT lower(n."ID"::text) FROM new_tbl AS n
          );
    ELSE
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '201852E1-4587-EF11-8473-6045BDF077EE'::uuid
          AND rag."SourceKind" = 'ResourcePermission'
          AND rag."SourceRecordKey" IN (SELECT DISTINCT lower(n."ID"::text) FROM new_tbl AS n);
    END IF;

    INSERT INTO __mj."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        rt."EntityID",
        parsed.record_uuid,
        parsed.record_key,
        i."Type",
        CASE WHEN i."Type" = 'User' THEN i."UserID" ELSE i."RoleID" END,
        TRUE,
        (i."PermissionLevel" IN ('Edit', 'Owner')),
        (i."PermissionLevel" = 'Owner'),
        (i."PermissionLevel" = 'Owner'),
        CASE WHEN i."Type" = 'User' THEN 0 ELSE 1 END,
        FALSE,
        TRUE,
        'ResourcePermission',
        '201852E1-4587-EF11-8473-6045BDF077EE'::uuid,
        lower(i."ID"::text),
        i."EndSharingAt"
    FROM new_tbl AS i
    INNER JOIN __mj."ResourceType" AS rt
        ON rt."ID" = i."ResourceTypeID"
    CROSS JOIN LATERAL __mj."fn_mj_rls_canonicalize_record_key"(i."ResourceRecordID") AS parsed
    WHERE i."Status" = 'Approved'
      AND rt."EntityID" IS NOT NULL
      AND i."PermissionLevel" IN ('View', 'Edit', 'Owner')
      AND parsed.record_key IS NOT NULL
      AND ((i."Type" = 'User' AND i."UserID" IS NOT NULL) OR (i."Type" = 'Role' AND i."RoleID" IS NOT NULL))
      AND (i."StartSharingAt" IS NULL OR i."StartSharingAt" <= v_now_utc);

    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgResourcePermission_ProjectRecordAccessGrant" ON __mj."ResourcePermission";
DROP TRIGGER IF EXISTS "trgResourcePermission_ProjectRecordAccessGrant_ins" ON __mj."ResourcePermission";
DROP TRIGGER IF EXISTS "trgResourcePermission_ProjectRecordAccessGrant_upd" ON __mj."ResourcePermission";
DROP TRIGGER IF EXISTS "trgResourcePermission_ProjectRecordAccessGrant_del" ON __mj."ResourcePermission";

CREATE TRIGGER "trgResourcePermission_ProjectRecordAccessGrant_ins"
AFTER INSERT ON __mj."ResourcePermission"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgResourcePermission_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgResourcePermission_ProjectRecordAccessGrant_upd"
AFTER UPDATE ON __mj."ResourcePermission"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgResourcePermission_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgResourcePermission_ProjectRecordAccessGrant_del"
AFTER DELETE ON __mj."ResourcePermission"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgResourcePermission_ProjectRecordAccessGrant_func"();

CREATE OR REPLACE FUNCTION __mj."trgResourceType_ProjectRecordAccessGrant_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_now_utc TIMESTAMPTZ := clock_timestamp();
    v_affected_ids UUID[];
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM new_tbl AS n
        INNER JOIN old_tbl AS o ON o."ID" = n."ID"
        WHERE n."EntityID" IS DISTINCT FROM o."EntityID"
    ) THEN
        RETURN NULL;
    END IF;

    SELECT COALESCE(array_agg(rp."ID"), ARRAY[]::uuid[])
    INTO v_affected_ids
    FROM __mj."ResourcePermission" AS rp
    INNER JOIN new_tbl AS n ON n."ID" = rp."ResourceTypeID";

    IF COALESCE(array_length(v_affected_ids, 1), 0) = 0 THEN
        RETURN NULL;
    END IF;

    DELETE FROM __mj."RecordAccessGrant" AS rag
    WHERE rag."SourceEntityID" = '201852E1-4587-EF11-8473-6045BDF077EE'::uuid
      AND rag."SourceKind" = 'ResourcePermission'
      AND rag."SourceRecordKey" IN (
          SELECT lower(id::text) FROM unnest(v_affected_ids) AS id
      );

    INSERT INTO __mj."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        n."EntityID",
        parsed.record_uuid,
        parsed.record_key,
        rp."Type",
        CASE WHEN rp."Type" = 'User' THEN rp."UserID" ELSE rp."RoleID" END,
        TRUE,
        (rp."PermissionLevel" IN ('Edit', 'Owner')),
        (rp."PermissionLevel" = 'Owner'),
        (rp."PermissionLevel" = 'Owner'),
        CASE WHEN rp."Type" = 'User' THEN 0 ELSE 1 END,
        FALSE,
        TRUE,
        'ResourcePermission',
        '201852E1-4587-EF11-8473-6045BDF077EE'::uuid,
        lower(rp."ID"::text),
        rp."EndSharingAt"
    FROM __mj."ResourcePermission" AS rp
    INNER JOIN new_tbl AS n ON n."ID" = rp."ResourceTypeID"
    CROSS JOIN LATERAL __mj."fn_mj_rls_canonicalize_record_key"(rp."ResourceRecordID") AS parsed
    WHERE rp."ID" = ANY(v_affected_ids)
      AND rp."Status" = 'Approved'
      AND n."EntityID" IS NOT NULL
      AND rp."PermissionLevel" IN ('View', 'Edit', 'Owner')
      AND parsed.record_key IS NOT NULL
      AND ((rp."Type" = 'User' AND rp."UserID" IS NOT NULL) OR (rp."Type" = 'Role' AND rp."RoleID" IS NOT NULL))
      AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= v_now_utc);

    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgResourceType_ProjectRecordAccessGrant" ON __mj."ResourceType";
DROP TRIGGER IF EXISTS "trgResourceType_ProjectRecordAccessGrant_upd" ON __mj."ResourceType";

CREATE TRIGGER "trgResourceType_ProjectRecordAccessGrant_upd"
AFTER UPDATE ON __mj."ResourceType"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgResourceType_ProjectRecordAccessGrant_func"();

-- -----------------------------------------------------------------------------
-- 5. Trigger: __mj."ArtifactPermission" -> __mj."RecordAccessGrant"
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION __mj."trgArtifactPermission_ProjectRecordAccessGrant_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '19846E1A-FD8E-405F-A0FA-42A7AA44758D'::uuid
          AND rag."SourceKind" = 'ArtifactPermission'
          AND rag."SourceRecordKey" IN (SELECT DISTINCT lower(o."ID"::text) FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '19846E1A-FD8E-405F-A0FA-42A7AA44758D'::uuid
          AND rag."SourceKind" = 'ArtifactPermission'
          AND rag."SourceRecordKey" IN (
              SELECT lower(o."ID"::text) FROM old_tbl AS o
              UNION
              SELECT lower(n."ID"::text) FROM new_tbl AS n
          );
    ELSE
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '19846E1A-FD8E-405F-A0FA-42A7AA44758D'::uuid
          AND rag."SourceKind" = 'ArtifactPermission'
          AND rag."SourceRecordKey" IN (SELECT DISTINCT lower(n."ID"::text) FROM new_tbl AS n);
    END IF;

    INSERT INTO __mj."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid,
        i."ArtifactID",
        lower(i."ArtifactID"::text),
        'User',
        i."UserID",
        i."CanRead",
        i."CanEdit",
        i."CanDelete",
        i."CanShare",
        0,
        FALSE,
        TRUE,
        'ArtifactPermission',
        '19846E1A-FD8E-405F-A0FA-42A7AA44758D'::uuid,
        lower(i."ID"::text),
        NULL::timestamptz
    FROM new_tbl AS i
    WHERE (i."CanRead" OR i."CanEdit" OR i."CanDelete" OR i."CanShare");

    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgArtifactPermission_ProjectRecordAccessGrant" ON __mj."ArtifactPermission";
DROP TRIGGER IF EXISTS "trgArtifactPermission_ProjectRecordAccessGrant_ins" ON __mj."ArtifactPermission";
DROP TRIGGER IF EXISTS "trgArtifactPermission_ProjectRecordAccessGrant_upd" ON __mj."ArtifactPermission";
DROP TRIGGER IF EXISTS "trgArtifactPermission_ProjectRecordAccessGrant_del" ON __mj."ArtifactPermission";

CREATE TRIGGER "trgArtifactPermission_ProjectRecordAccessGrant_ins"
AFTER INSERT ON __mj."ArtifactPermission"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgArtifactPermission_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgArtifactPermission_ProjectRecordAccessGrant_upd"
AFTER UPDATE ON __mj."ArtifactPermission"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgArtifactPermission_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgArtifactPermission_ProjectRecordAccessGrant_del"
AFTER DELETE ON __mj."ArtifactPermission"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgArtifactPermission_ProjectRecordAccessGrant_func"();

-- -----------------------------------------------------------------------------
-- 6. Trigger: __mj."CollectionPermission" -> __mj."RecordAccessGrant"
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION __mj."trgCollectionPermission_ProjectRecordAccessGrant_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '55E5A944-6ECD-491D-A4E9-99E1453FEBDB'::uuid
          AND rag."SourceKind" = 'CollectionPermission'
          AND rag."SourceRecordKey" IN (SELECT DISTINCT lower(o."ID"::text) FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '55E5A944-6ECD-491D-A4E9-99E1453FEBDB'::uuid
          AND rag."SourceKind" = 'CollectionPermission'
          AND rag."SourceRecordKey" IN (
              SELECT lower(o."ID"::text) FROM old_tbl AS o
              UNION
              SELECT lower(n."ID"::text) FROM new_tbl AS n
          );
    ELSE
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '55E5A944-6ECD-491D-A4E9-99E1453FEBDB'::uuid
          AND rag."SourceKind" = 'CollectionPermission'
          AND rag."SourceRecordKey" IN (SELECT DISTINCT lower(n."ID"::text) FROM new_tbl AS n);
    END IF;

    INSERT INTO __mj."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'::uuid,
        i."CollectionID",
        lower(i."CollectionID"::text),
        'User',
        i."UserID",
        i."CanRead",
        i."CanEdit",
        i."CanDelete",
        i."CanShare",
        0,
        FALSE,
        TRUE,
        'CollectionPermission',
        '55E5A944-6ECD-491D-A4E9-99E1453FEBDB'::uuid,
        lower(i."ID"::text),
        NULL::timestamptz
    FROM new_tbl AS i
    WHERE (i."CanRead" OR i."CanEdit" OR i."CanDelete" OR i."CanShare");

    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgCollectionPermission_ProjectRecordAccessGrant" ON __mj."CollectionPermission";
DROP TRIGGER IF EXISTS "trgCollectionPermission_ProjectRecordAccessGrant_ins" ON __mj."CollectionPermission";
DROP TRIGGER IF EXISTS "trgCollectionPermission_ProjectRecordAccessGrant_upd" ON __mj."CollectionPermission";
DROP TRIGGER IF EXISTS "trgCollectionPermission_ProjectRecordAccessGrant_del" ON __mj."CollectionPermission";

CREATE TRIGGER "trgCollectionPermission_ProjectRecordAccessGrant_ins"
AFTER INSERT ON __mj."CollectionPermission"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgCollectionPermission_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgCollectionPermission_ProjectRecordAccessGrant_upd"
AFTER UPDATE ON __mj."CollectionPermission"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgCollectionPermission_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgCollectionPermission_ProjectRecordAccessGrant_del"
AFTER DELETE ON __mj."CollectionPermission"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgCollectionPermission_ProjectRecordAccessGrant_func"();

-- -----------------------------------------------------------------------------
-- 7. Trigger: __mj."Collection" (OwnerID) -> __mj."RecordAccessGrant" (SourceKind='Owner')
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION __mj."trgCollection_ProjectRecordAccessGrant_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'::uuid
          AND rag."SourceKind" = 'Owner'
          AND rag."SourceRecordKey" IN (SELECT DISTINCT lower(o."ID"::text) FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1
            FROM new_tbl AS n
            INNER JOIN old_tbl AS o ON o."ID" = n."ID"
            WHERE n."OwnerID" IS DISTINCT FROM o."OwnerID"
        ) THEN
            RETURN NULL;
        END IF;

        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'::uuid
          AND rag."SourceKind" = 'Owner'
          AND rag."SourceRecordKey" IN (
              SELECT lower(o."ID"::text) FROM old_tbl AS o
              UNION
              SELECT lower(n."ID"::text) FROM new_tbl AS n
          );
    ELSE
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'::uuid
          AND rag."SourceKind" = 'Owner'
          AND rag."SourceRecordKey" IN (SELECT DISTINCT lower(n."ID"::text) FROM new_tbl AS n);
    END IF;

    INSERT INTO __mj."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'::uuid,
        i."ID",
        lower(i."ID"::text),
        'User',
        i."OwnerID",
        TRUE,
        TRUE,
        TRUE,
        TRUE,
        0,
        FALSE,
        TRUE,
        'Owner',
        'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'::uuid,
        lower(i."ID"::text),
        NULL::timestamptz
    FROM new_tbl AS i
    WHERE i."OwnerID" IS NOT NULL;

    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgCollection_ProjectRecordAccessGrant" ON __mj."Collection";
DROP TRIGGER IF EXISTS "trgCollection_ProjectRecordAccessGrant_ins" ON __mj."Collection";
DROP TRIGGER IF EXISTS "trgCollection_ProjectRecordAccessGrant_upd" ON __mj."Collection";
DROP TRIGGER IF EXISTS "trgCollection_ProjectRecordAccessGrant_del" ON __mj."Collection";

CREATE TRIGGER "trgCollection_ProjectRecordAccessGrant_ins"
AFTER INSERT ON __mj."Collection"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgCollection_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgCollection_ProjectRecordAccessGrant_upd"
AFTER UPDATE ON __mj."Collection"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgCollection_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgCollection_ProjectRecordAccessGrant_del"
AFTER DELETE ON __mj."Collection"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgCollection_ProjectRecordAccessGrant_func"();

-- -----------------------------------------------------------------------------
-- 8. Shared Deadlock-Free Kahn Topological-Wave Closure Helper & Triggers
--    Reads/writes RecordHierarchyClosure + transition arrays only under
--    pg_advisory_xact_lock; never scans source entity tables.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION __mj."fn_mj_rls_apply_hierarchy_closure_delta"(
    p_entity_id UUID,
    p_scope VARCHAR(30),
    p_max_depth INT,
    p_label TEXT,
    p_deleted_ids UUID[],
    p_inserted_ids UUID[],
    p_inserted_parents UUID[],
    p_moved_ids UUID[],
    p_moved_parents UUID[]
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_rem_child UUID[] := ARRAY[]::uuid[];
    v_rem_parent UUID[] := ARRAY[]::uuid[];
    v_wave_child UUID[];
    v_wave_parent UUID[];
BEGIN
    PERFORM pg_advisory_xact_lock(
        hashtext('MJ_RHC'),
        hashtext(p_entity_id::text || ':' || p_scope)
    );

    SELECT
        COALESCE(array_agg(r.child_id), ARRAY[]::uuid[]),
        COALESCE(array_agg(r.new_parent_id), ARRAY[]::uuid[])
    INTO v_rem_child, v_rem_parent
    FROM (
        SELECT t.id AS child_id, t.parent_id AS new_parent_id
        FROM unnest(p_inserted_ids, p_inserted_parents) AS t(id, parent_id)
        WHERE t.parent_id IS NOT NULL
        UNION ALL
        SELECT t.id AS child_id, t.parent_id AS new_parent_id
        FROM unnest(p_moved_ids, p_moved_parents) AS t(id, parent_id)
        WHERE t.parent_id IS NOT NULL
    ) AS r;

    IF EXISTS (
        SELECT 1
        FROM unnest(v_rem_child, v_rem_parent) AS r(child_id, new_parent_id)
        WHERE r.child_id = r.new_parent_id
    ) THEN
        RAISE EXCEPTION 'Hierarchy cycle detected in %: a record cannot be its own ancestor.', p_label
            USING ERRCODE = 'check_violation';
    END IF;

    IF COALESCE(array_length(p_deleted_ids, 1), 0) > 0 THEN
        DELETE FROM __mj."RecordHierarchyClosure" AS rhc
        WHERE rhc."EntityID" = p_entity_id
          AND rhc."InheritanceScope" = p_scope
          AND (
              rhc."AncestorUUID" = ANY(p_deleted_ids)
              OR rhc."DescendantUUID" = ANY(p_deleted_ids)
          );
    END IF;

    IF COALESCE(array_length(p_moved_ids, 1), 0) > 0 THEN
        DELETE FROM __mj."RecordHierarchyClosure" AS rhc
        WHERE rhc."EntityID" = p_entity_id
          AND rhc."InheritanceScope" = p_scope
          AND rhc."Depth" > 0
          AND EXISTS (
              SELECT 1
              FROM unnest(p_moved_ids) AS m(id)
              INNER JOIN __mj."RecordHierarchyClosure" AS up
                  ON up."EntityID" = p_entity_id
                 AND up."InheritanceScope" = p_scope
                 AND up."DescendantUUID" = m.id
                 AND up."AncestorUUID" = rhc."AncestorUUID"
                 AND up."Depth" > 0
              INNER JOIN __mj."RecordHierarchyClosure" AS dn
                  ON dn."EntityID" = p_entity_id
                 AND dn."InheritanceScope" = p_scope
                 AND dn."AncestorUUID" = m.id
                 AND dn."DescendantUUID" = rhc."DescendantUUID"
          );
    END IF;

    IF COALESCE(array_length(p_inserted_ids, 1), 0) > 0 THEN
        INSERT INTO __mj."RecordHierarchyClosure"
            ("EntityID", "AncestorUUID", "DescendantUUID", "AncestorKey", "DescendantKey", "Depth", "InheritanceScope")
        SELECT
            p_entity_id,
            ins.id,
            ins.id,
            lower(ins.id::text),
            lower(ins.id::text),
            0,
            p_scope
        FROM unnest(p_inserted_ids) AS ins(id)
        WHERE NOT EXISTS (
            SELECT 1 FROM __mj."RecordHierarchyClosure" AS ex
            WHERE ex."EntityID" = p_entity_id
              AND ex."InheritanceScope" = p_scope
              AND ex."AncestorKey" = lower(ins.id::text)
              AND ex."DescendantKey" = lower(ins.id::text)
        );
    END IF;

    WHILE COALESCE(array_length(v_rem_child, 1), 0) > 0 LOOP
        SELECT
            COALESCE(array_agg(r.child_id), ARRAY[]::uuid[]),
            COALESCE(array_agg(r.new_parent_id), ARRAY[]::uuid[])
        INTO v_wave_child, v_wave_parent
        FROM unnest(v_rem_child, v_rem_parent) AS r(child_id, new_parent_id)
        WHERE NOT (r.new_parent_id = ANY(v_rem_child));

        IF COALESCE(array_length(v_wave_child, 1), 0) = 0 THEN
            RAISE EXCEPTION 'Hierarchy cycle detected in %: cyclic parent chain.', p_label
                USING ERRCODE = 'check_violation';
        END IF;

        IF EXISTS (
            SELECT 1
            FROM unnest(v_wave_child, v_wave_parent) AS w(child_id, new_parent_id)
            INNER JOIN __mj."RecordHierarchyClosure" AS ex
                ON ex."EntityID" = p_entity_id
               AND ex."InheritanceScope" = p_scope
               AND ex."AncestorUUID" = w.child_id
               AND ex."DescendantUUID" = w.new_parent_id
        ) THEN
            RAISE EXCEPTION 'Hierarchy cycle detected in %: target parent is within subtree.', p_label
                USING ERRCODE = 'check_violation';
        END IF;

        IF EXISTS (
            SELECT 1
            FROM unnest(v_wave_child, v_wave_parent) AS w(child_id, new_parent_id)
            INNER JOIN __mj."RecordHierarchyClosure" AS anc
                ON anc."EntityID" = p_entity_id
               AND anc."InheritanceScope" = p_scope
               AND anc."DescendantUUID" = w.new_parent_id
            INNER JOIN __mj."RecordHierarchyClosure" AS dsc
                ON dsc."EntityID" = p_entity_id
               AND dsc."InheritanceScope" = p_scope
               AND dsc."AncestorUUID" = w.child_id
            WHERE anc."Depth" + 1 + dsc."Depth" > p_max_depth
        ) THEN
            RAISE EXCEPTION 'Hierarchy maximum depth (%) exceeded in %.', p_max_depth, p_label
                USING ERRCODE = 'check_violation';
        END IF;

        INSERT INTO __mj."RecordHierarchyClosure"
            ("EntityID", "AncestorUUID", "DescendantUUID", "AncestorKey", "DescendantKey", "Depth", "InheritanceScope")
        SELECT
            p_entity_id,
            anc."AncestorUUID",
            dsc."DescendantUUID",
            anc."AncestorKey",
            dsc."DescendantKey",
            MIN(anc."Depth" + 1 + dsc."Depth"),
            p_scope
        FROM unnest(v_wave_child, v_wave_parent) AS w(child_id, new_parent_id)
        INNER JOIN __mj."RecordHierarchyClosure" AS anc
            ON anc."EntityID" = p_entity_id
           AND anc."InheritanceScope" = p_scope
           AND anc."DescendantUUID" = w.new_parent_id
        INNER JOIN __mj."RecordHierarchyClosure" AS dsc
            ON dsc."EntityID" = p_entity_id
           AND dsc."InheritanceScope" = p_scope
           AND dsc."AncestorUUID" = w.child_id
        WHERE NOT EXISTS (
            SELECT 1 FROM __mj."RecordHierarchyClosure" AS ex
            WHERE ex."EntityID" = p_entity_id
              AND ex."InheritanceScope" = p_scope
              AND ex."AncestorKey" = anc."AncestorKey"
              AND ex."DescendantKey" = dsc."DescendantKey"
        )
        GROUP BY anc."AncestorUUID", dsc."DescendantUUID", anc."AncestorKey", dsc."DescendantKey";

        SELECT
            COALESCE(array_agg(r.child_id), ARRAY[]::uuid[]),
            COALESCE(array_agg(r.new_parent_id), ARRAY[]::uuid[])
        INTO v_rem_child, v_rem_parent
        FROM unnest(v_rem_child, v_rem_parent) AS r(child_id, new_parent_id)
        WHERE NOT (r.child_id = ANY(v_wave_child));
    END LOOP;
END;
$fn$;

CREATE OR REPLACE FUNCTION __mj."trgEmployee_MaintainHierarchyClosure_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_deleted_ids UUID[] := ARRAY[]::uuid[];
    v_inserted_ids UUID[] := ARRAY[]::uuid[];
    v_inserted_parents UUID[] := ARRAY[]::uuid[];
    v_moved_ids UUID[] := ARRAY[]::uuid[];
    v_moved_parents UUID[] := ARRAY[]::uuid[];
BEGIN
    IF TG_OP = 'DELETE' THEN
        SELECT COALESCE(array_agg(o."ID"), ARRAY[]::uuid[])
        INTO v_deleted_ids
        FROM old_tbl AS o;
    ELSIF TG_OP = 'INSERT' THEN
        SELECT
            COALESCE(array_agg(n."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(n."SupervisorID"), ARRAY[]::uuid[])
        INTO v_inserted_ids, v_inserted_parents
        FROM new_tbl AS n;
    ELSIF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1
            FROM new_tbl AS n
            INNER JOIN old_tbl AS o ON o."ID" = n."ID"
            WHERE n."SupervisorID" IS DISTINCT FROM o."SupervisorID"
        ) THEN
            RETURN NULL;
        END IF;

        SELECT COALESCE(array_agg(o."ID"), ARRAY[]::uuid[])
        INTO v_deleted_ids
        FROM old_tbl AS o
        WHERE NOT EXISTS (SELECT 1 FROM new_tbl AS n WHERE n."ID" = o."ID");

        SELECT
            COALESCE(array_agg(n."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(n."SupervisorID"), ARRAY[]::uuid[])
        INTO v_inserted_ids, v_inserted_parents
        FROM new_tbl AS n
        WHERE NOT EXISTS (SELECT 1 FROM old_tbl AS o WHERE o."ID" = n."ID");

        SELECT
            COALESCE(array_agg(n."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(n."SupervisorID"), ARRAY[]::uuid[])
        INTO v_moved_ids, v_moved_parents
        FROM new_tbl AS n
        INNER JOIN old_tbl AS o ON o."ID" = n."ID"
        WHERE n."SupervisorID" IS DISTINCT FROM o."SupervisorID";
    END IF;

    IF COALESCE(array_length(v_deleted_ids, 1), 0) = 0
       AND COALESCE(array_length(v_inserted_ids, 1), 0) = 0
       AND COALESCE(array_length(v_moved_ids, 1), 0) = 0 THEN
        RETURN NULL;
    END IF;

    PERFORM __mj."fn_mj_rls_apply_hierarchy_closure_delta"(
        'D5238F34-2837-EF11-86D4-6045BDEE16E6'::uuid,
        'Reporting',
        32,
        'MJ: Employees (SupervisorID)',
        v_deleted_ids,
        v_inserted_ids,
        v_inserted_parents,
        v_moved_ids,
        v_moved_parents
    );

    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgEmployee_MaintainHierarchyClosure" ON __mj."Employee";
DROP TRIGGER IF EXISTS "trgEmployee_MaintainHierarchyClosure_ins" ON __mj."Employee";
DROP TRIGGER IF EXISTS "trgEmployee_MaintainHierarchyClosure_upd" ON __mj."Employee";
DROP TRIGGER IF EXISTS "trgEmployee_MaintainHierarchyClosure_del" ON __mj."Employee";

CREATE TRIGGER "trgEmployee_MaintainHierarchyClosure_ins"
AFTER INSERT ON __mj."Employee"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgEmployee_MaintainHierarchyClosure_func"();

CREATE TRIGGER "trgEmployee_MaintainHierarchyClosure_upd"
AFTER UPDATE ON __mj."Employee"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgEmployee_MaintainHierarchyClosure_func"();

CREATE TRIGGER "trgEmployee_MaintainHierarchyClosure_del"
AFTER DELETE ON __mj."Employee"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgEmployee_MaintainHierarchyClosure_func"();

CREATE OR REPLACE FUNCTION __mj."trgCollection_MaintainHierarchyClosure_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_deleted_ids UUID[] := ARRAY[]::uuid[];
    v_inserted_ids UUID[] := ARRAY[]::uuid[];
    v_inserted_parents UUID[] := ARRAY[]::uuid[];
    v_moved_ids UUID[] := ARRAY[]::uuid[];
    v_moved_parents UUID[] := ARRAY[]::uuid[];
BEGIN
    IF TG_OP = 'DELETE' THEN
        SELECT COALESCE(array_agg(o."ID"), ARRAY[]::uuid[])
        INTO v_deleted_ids
        FROM old_tbl AS o;
    ELSIF TG_OP = 'INSERT' THEN
        SELECT
            COALESCE(array_agg(n."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(n."ParentID"), ARRAY[]::uuid[])
        INTO v_inserted_ids, v_inserted_parents
        FROM new_tbl AS n;
    ELSIF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1
            FROM new_tbl AS n
            INNER JOIN old_tbl AS o ON o."ID" = n."ID"
            WHERE n."ParentID" IS DISTINCT FROM o."ParentID"
        ) THEN
            RETURN NULL;
        END IF;

        SELECT COALESCE(array_agg(o."ID"), ARRAY[]::uuid[])
        INTO v_deleted_ids
        FROM old_tbl AS o
        WHERE NOT EXISTS (SELECT 1 FROM new_tbl AS n WHERE n."ID" = o."ID");

        SELECT
            COALESCE(array_agg(n."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(n."ParentID"), ARRAY[]::uuid[])
        INTO v_inserted_ids, v_inserted_parents
        FROM new_tbl AS n
        WHERE NOT EXISTS (SELECT 1 FROM old_tbl AS o WHERE o."ID" = n."ID");

        SELECT
            COALESCE(array_agg(n."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(n."ParentID"), ARRAY[]::uuid[])
        INTO v_moved_ids, v_moved_parents
        FROM new_tbl AS n
        INNER JOIN old_tbl AS o ON o."ID" = n."ID"
        WHERE n."ParentID" IS DISTINCT FROM o."ParentID";
    END IF;

    IF COALESCE(array_length(v_deleted_ids, 1), 0) = 0
       AND COALESCE(array_length(v_inserted_ids, 1), 0) = 0
       AND COALESCE(array_length(v_moved_ids, 1), 0) = 0 THEN
        RETURN NULL;
    END IF;

    PERFORM __mj."fn_mj_rls_apply_hierarchy_closure_delta"(
        'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'::uuid,
        'Containment',
        32,
        'MJ: Collections (ParentID)',
        v_deleted_ids,
        v_inserted_ids,
        v_inserted_parents,
        v_moved_ids,
        v_moved_parents
    );

    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgCollection_MaintainHierarchyClosure" ON __mj."Collection";
DROP TRIGGER IF EXISTS "trgCollection_MaintainHierarchyClosure_ins" ON __mj."Collection";
DROP TRIGGER IF EXISTS "trgCollection_MaintainHierarchyClosure_upd" ON __mj."Collection";
DROP TRIGGER IF EXISTS "trgCollection_MaintainHierarchyClosure_del" ON __mj."Collection";

CREATE TRIGGER "trgCollection_MaintainHierarchyClosure_ins"
AFTER INSERT ON __mj."Collection"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgCollection_MaintainHierarchyClosure_func"();

CREATE TRIGGER "trgCollection_MaintainHierarchyClosure_upd"
AFTER UPDATE ON __mj."Collection"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgCollection_MaintainHierarchyClosure_func"();

CREATE TRIGGER "trgCollection_MaintainHierarchyClosure_del"
AFTER DELETE ON __mj."Collection"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgCollection_MaintainHierarchyClosure_func"();

-- Lock down SECURITY DEFINER functions and bind ownership to mj_rls_bypass
REVOKE ALL ON FUNCTION __mj."trgAccessControlRule_ProjectRecordAccessGrant_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgResourcePermission_ProjectRecordAccessGrant_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgResourceType_ProjectRecordAccessGrant_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgArtifactPermission_ProjectRecordAccessGrant_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgCollectionPermission_ProjectRecordAccessGrant_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgCollection_ProjectRecordAccessGrant_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."fn_mj_rls_apply_hierarchy_closure_delta"(UUID, VARCHAR, INT, TEXT, UUID[], UUID[], UUID[], UUID[], UUID[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgEmployee_MaintainHierarchyClosure_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgCollection_MaintainHierarchyClosure_func"() FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass')
       AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
        ALTER FUNCTION __mj."trgAccessControlRule_ProjectRecordAccessGrant_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgResourcePermission_ProjectRecordAccessGrant_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgResourceType_ProjectRecordAccessGrant_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgArtifactPermission_ProjectRecordAccessGrant_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgCollectionPermission_ProjectRecordAccessGrant_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgCollection_ProjectRecordAccessGrant_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."fn_mj_rls_apply_hierarchy_closure_delta"(UUID, VARCHAR, INT, TEXT, UUID[], UUID[], UUID[], UUID[], UUID[]) OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgEmployee_MaintainHierarchyClosure_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgCollection_MaintainHierarchyClosure_func"() OWNER TO mj_rls_bypass;
        GRANT EXECUTE ON FUNCTION __mj."fn_mj_rls_apply_hierarchy_closure_delta"(UUID, VARCHAR, INT, TEXT, UUID[], UUID[], UUID[], UUID[], UUID[]) TO mj_rls_bypass;
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 9. Idempotent Initial Backfill (Closures + 5 Core Grant Sources) & Model Flip
-- -----------------------------------------------------------------------------

-- 9a. Reconcile MJ: Employees [Reporting] closure
DO $$
DECLARE
    v_violations INT;
BEGIN
    CREATE TEMP TABLE _mj_emp_walk ON COMMIT DROP AS
    WITH RECURSIVE "EmpWalk" AS (
        SELECT
            e."ID" AS "AncestorUUID",
            e."ID" AS "DescendantUUID",
            0 AS "Depth",
            COALESCE(e."SupervisorID" = e."ID", FALSE) AS "IsCycle"
        FROM __mj."Employee" AS e
        UNION ALL
        SELECT
            w."AncestorUUID",
            c."ID" AS "DescendantUUID",
            w."Depth" + 1,
            COALESCE(c."ID" = w."AncestorUUID", FALSE) AS "IsCycle"
        FROM "EmpWalk" AS w
        INNER JOIN __mj."Employee" AS c
            ON c."SupervisorID" = w."DescendantUUID"
        WHERE w."Depth" < 33 AND NOT w."IsCycle"
    )
    SELECT "AncestorUUID", "DescendantUUID", "Depth", "IsCycle"
    FROM "EmpWalk";

    SELECT COUNT(*) INTO v_violations
    FROM _mj_emp_walk
    WHERE "IsCycle" OR "Depth" > 32;

    IF v_violations > 0 THEN
        RAISE EXCEPTION 'Hierarchy integrity violation in MJ: Employees (SupervisorID) backfill: % cycle or depth > 32 edge(s) detected.', v_violations
            USING ERRCODE = 'check_violation';
    END IF;

    DELETE FROM __mj."RecordHierarchyClosure" AS rhc
    WHERE rhc."EntityID" = 'D5238F34-2837-EF11-86D4-6045BDEE16E6'::uuid
      AND rhc."InheritanceScope" = 'Reporting';

    INSERT INTO __mj."RecordHierarchyClosure"
        ("EntityID", "AncestorUUID", "DescendantUUID", "AncestorKey", "DescendantKey", "Depth", "InheritanceScope")
    SELECT
        'D5238F34-2837-EF11-86D4-6045BDEE16E6'::uuid,
        w."AncestorUUID",
        w."DescendantUUID",
        lower(w."AncestorUUID"::text),
        lower(w."DescendantUUID"::text),
        w."Depth",
        'Reporting'
    FROM _mj_emp_walk AS w
    WHERE NOT w."IsCycle" AND w."Depth" <= 32;

    DROP TABLE IF EXISTS _mj_emp_walk;
END $$;

-- 9b. Reconcile MJ: Collections [Containment] closure
DO $$
DECLARE
    v_violations INT;
BEGIN
    CREATE TEMP TABLE _mj_coll_walk ON COMMIT DROP AS
    WITH RECURSIVE "CollWalk" AS (
        SELECT
            c."ID" AS "AncestorUUID",
            c."ID" AS "DescendantUUID",
            0 AS "Depth",
            COALESCE(c."ParentID" = c."ID", FALSE) AS "IsCycle"
        FROM __mj."Collection" AS c
        UNION ALL
        SELECT
            w."AncestorUUID",
            ch."ID" AS "DescendantUUID",
            w."Depth" + 1,
            COALESCE(ch."ID" = w."AncestorUUID", FALSE) AS "IsCycle"
        FROM "CollWalk" AS w
        INNER JOIN __mj."Collection" AS ch
            ON ch."ParentID" = w."DescendantUUID"
        WHERE w."Depth" < 33 AND NOT w."IsCycle"
    )
    SELECT "AncestorUUID", "DescendantUUID", "Depth", "IsCycle"
    FROM "CollWalk";

    SELECT COUNT(*) INTO v_violations
    FROM _mj_coll_walk
    WHERE "IsCycle" OR "Depth" > 32;

    IF v_violations > 0 THEN
        RAISE EXCEPTION 'Hierarchy integrity violation in MJ: Collections (ParentID) backfill: % cycle or depth > 32 edge(s) detected.', v_violations
            USING ERRCODE = 'check_violation';
    END IF;

    DELETE FROM __mj."RecordHierarchyClosure" AS rhc
    WHERE rhc."EntityID" = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'::uuid
      AND rhc."InheritanceScope" = 'Containment';

    INSERT INTO __mj."RecordHierarchyClosure"
        ("EntityID", "AncestorUUID", "DescendantUUID", "AncestorKey", "DescendantKey", "Depth", "InheritanceScope")
    SELECT
        'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'::uuid,
        w."AncestorUUID",
        w."DescendantUUID",
        lower(w."AncestorUUID"::text),
        lower(w."DescendantUUID"::text),
        w."Depth",
        'Containment'
    FROM _mj_coll_walk AS w
    WHERE NOT w."IsCycle" AND w."Depth" <= 32;

    DROP TABLE IF EXISTS _mj_coll_walk;
END $$;

-- 9c. Clean stale Core-source grants & re-project all 5 Core grant sources
DELETE FROM __mj."RecordAccessGrant"
WHERE ("SourceEntityID" = 'F6B17CA4-F2D6-47E7-9F97-7B3D1C183826'::uuid AND "SourceKind" = 'AccessControlRule')
   OR ("SourceEntityID" = '201852E1-4587-EF11-8473-6045BDF077EE'::uuid AND "SourceKind" = 'ResourcePermission')
   OR ("SourceEntityID" = '19846E1A-FD8E-405F-A0FA-42A7AA44758D'::uuid AND "SourceKind" = 'ArtifactPermission')
   OR ("SourceEntityID" = '55E5A944-6ECD-491D-A4E9-99E1453FEBDB'::uuid AND "SourceKind" = 'CollectionPermission')
   OR ("SourceEntityID" = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'::uuid AND "SourceKind" = 'Owner');

-- Source 1: AccessControlRule
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    acr."EntityID",
    parsed.record_uuid,
    parsed.record_key,
    acr."GranteeType",
    CASE WHEN acr."GranteeType" IN ('Everyone', 'Public') THEN NULL::uuid ELSE acr."GranteeID" END,
    acr."CanRead",
    acr."CanUpdate",
    acr."CanDelete",
    acr."CanShare",
    CASE
        WHEN acr."GranteeType" IN ('Everyone', 'Public') THEN 3
        WHEN acr."GranteeType" = 'Role' THEN 1
        ELSE 0
    END,
    FALSE,
    TRUE,
    'AccessControlRule',
    'F6B17CA4-F2D6-47E7-9F97-7B3D1C183826'::uuid,
    lower(acr."ID"::text),
    acr."ExpiresAt"
FROM __mj."AccessControlRule" AS acr
CROSS JOIN LATERAL __mj."fn_mj_rls_canonicalize_record_key"(acr."RecordID") AS parsed
WHERE (acr."CanRead" OR acr."CanUpdate" OR acr."CanDelete" OR acr."CanShare")
  AND parsed.record_key IS NOT NULL
  AND (acr."GranteeType" IN ('Everyone', 'Public') OR acr."GranteeID" IS NOT NULL);

-- Source 2: ResourcePermission
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    rt."EntityID",
    parsed.record_uuid,
    parsed.record_key,
    rp."Type",
    CASE WHEN rp."Type" = 'User' THEN rp."UserID" ELSE rp."RoleID" END,
    TRUE,
    (rp."PermissionLevel" IN ('Edit', 'Owner')),
    (rp."PermissionLevel" = 'Owner'),
    (rp."PermissionLevel" = 'Owner'),
    CASE WHEN rp."Type" = 'User' THEN 0 ELSE 1 END,
    FALSE,
    TRUE,
    'ResourcePermission',
    '201852E1-4587-EF11-8473-6045BDF077EE'::uuid,
    lower(rp."ID"::text),
    rp."EndSharingAt"
FROM __mj."ResourcePermission" AS rp
INNER JOIN __mj."ResourceType" AS rt
    ON rt."ID" = rp."ResourceTypeID"
CROSS JOIN LATERAL __mj."fn_mj_rls_canonicalize_record_key"(rp."ResourceRecordID") AS parsed
WHERE rp."Status" = 'Approved'
  AND rt."EntityID" IS NOT NULL
  AND rp."PermissionLevel" IN ('View', 'Edit', 'Owner')
  AND parsed.record_key IS NOT NULL
  AND ((rp."Type" = 'User' AND rp."UserID" IS NOT NULL) OR (rp."Type" = 'Role' AND rp."RoleID" IS NOT NULL))
  AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= clock_timestamp());

-- Source 3: ArtifactPermission
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid,
    ap."ArtifactID",
    lower(ap."ArtifactID"::text),
    'User',
    ap."UserID",
    ap."CanRead",
    ap."CanEdit",
    ap."CanDelete",
    ap."CanShare",
    0,
    FALSE,
    TRUE,
    'ArtifactPermission',
    '19846E1A-FD8E-405F-A0FA-42A7AA44758D'::uuid,
    lower(ap."ID"::text),
    NULL::timestamptz
FROM __mj."ArtifactPermission" AS ap
WHERE (ap."CanRead" OR ap."CanEdit" OR ap."CanDelete" OR ap."CanShare");

-- Source 4: CollectionPermission
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'::uuid,
    cp."CollectionID",
    lower(cp."CollectionID"::text),
    'User',
    cp."UserID",
    cp."CanRead",
    cp."CanEdit",
    cp."CanDelete",
    cp."CanShare",
    0,
    FALSE,
    TRUE,
    'CollectionPermission',
    '55E5A944-6ECD-491D-A4E9-99E1453FEBDB'::uuid,
    lower(cp."ID"::text),
    NULL::timestamptz
FROM __mj."CollectionPermission" AS cp
WHERE (cp."CanRead" OR cp."CanEdit" OR cp."CanDelete" OR cp."CanShare");

-- Source 5: Collection OwnerID
INSERT INTO __mj."RecordAccessGrant"
    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
     "CanRead", "CanUpdate", "CanDelete", "CanShare",
     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
SELECT
    'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'::uuid,
    c."ID",
    lower(c."ID"::text),
    'User',
    c."OwnerID",
    TRUE,
    TRUE,
    TRUE,
    TRUE,
    0,
    FALSE,
    TRUE,
    'Owner',
    'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'::uuid,
    lower(c."ID"::text),
    NULL::timestamptz
FROM __mj."Collection" AS c
WHERE c."OwnerID" IS NOT NULL;

-- 9d. Atomic flip for MJ: Collections once Containment closure + Owner/Permission grants are backfilled
UPDATE __mj."Entity"
   SET "HasContainmentClosure" = TRUE,
       "RecordAccessModel" = 'RecordGrant'
 WHERE "ID" = 'FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'::uuid;
