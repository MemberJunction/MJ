-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612080030__v6.3.x__RecordAccess_Core_Polymorphic_Cutover.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

-- Temporarily disable FORCE ROW LEVEL SECURITY on __mj base tables for the duration of
-- this migration transaction so non-superuser managed-host owners (without BYPASSRLS) can
-- add persisted generated columns and run backfill queries cleanly; restored at end of file.
CREATE TEMP TABLE _mj_s4_0030_forced_rls (tbl regclass PRIMARY KEY) ON COMMIT DROP;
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
    INSERT INTO _mj_s4_0030_forced_rls (tbl) VALUES (r.tbl);
    EXECUTE format('ALTER TABLE %s NO FORCE ROW LEVEL SECURITY', r.tbl);
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 1. Persisted Computed UUID Columns & Indexes for Polymorphic Anchors / Links
-- -----------------------------------------------------------------------------
ALTER TABLE __mj."Conversation"
  ADD COLUMN "LinkedRecordUUID" UUID GENERATED ALWAYS AS ((
    CASE
      WHEN BTRIM(
        CAST(CASE
          WHEN LENGTH(CAST(LTRIM(RTRIM("LinkedRecordID")) AS TEXT)) = 39
          AND LOWER(LEFT(CAST(LTRIM(RTRIM("LinkedRecordID")) AS TEXT), 3)) = 'id|'
          THEN SUBSTRING(LTRIM(RTRIM("LinkedRecordID")) FROM 4 FOR 36)
          WHEN LENGTH(CAST(LTRIM(RTRIM("LinkedRecordID")) AS TEXT)) = 36
          THEN LTRIM(RTRIM("LinkedRecordID"))
          ELSE NULL
        END AS TEXT)
      ) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN CAST(BTRIM(
        CAST(CASE
          WHEN LENGTH(CAST(LTRIM(RTRIM("LinkedRecordID")) AS TEXT)) = 39
          AND LOWER(LEFT(CAST(LTRIM(RTRIM("LinkedRecordID")) AS TEXT), 3)) = 'id|'
          THEN SUBSTRING(LTRIM(RTRIM("LinkedRecordID")) FROM 4 FOR 36)
          WHEN LENGTH(CAST(LTRIM(RTRIM("LinkedRecordID")) AS TEXT)) = 36
          THEN LTRIM(RTRIM("LinkedRecordID"))
          ELSE NULL
        END AS TEXT)
      ) AS UUID)
      ELSE NULL
    END
  )) STORED;

CREATE INDEX "IX_Conversation_LinkedEntityID_LinkedRecordUUID"
  ON __mj."Conversation"("LinkedEntityID", "LinkedRecordUUID")
  WHERE "LinkedEntityID" IS NOT NULL;

ALTER TABLE __mj."Artifact"
  ADD COLUMN "DelegateRecordUUID" UUID GENERATED ALWAYS AS ((
    CASE
      WHEN BTRIM(
        CAST(CASE
          WHEN LENGTH(CAST(LTRIM(RTRIM("DelegateRecordID")) AS TEXT)) = 39
          AND LOWER(LEFT(CAST(LTRIM(RTRIM("DelegateRecordID")) AS TEXT), 3)) = 'id|'
          THEN SUBSTRING(LTRIM(RTRIM("DelegateRecordID")) FROM 4 FOR 36)
          WHEN LENGTH(CAST(LTRIM(RTRIM("DelegateRecordID")) AS TEXT)) = 36
          THEN LTRIM(RTRIM("DelegateRecordID"))
          ELSE NULL
        END AS TEXT)
      ) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN CAST(BTRIM(
        CAST(CASE
          WHEN LENGTH(CAST(LTRIM(RTRIM("DelegateRecordID")) AS TEXT)) = 39
          AND LOWER(LEFT(CAST(LTRIM(RTRIM("DelegateRecordID")) AS TEXT), 3)) = 'id|'
          THEN SUBSTRING(LTRIM(RTRIM("DelegateRecordID")) FROM 4 FOR 36)
          WHEN LENGTH(CAST(LTRIM(RTRIM("DelegateRecordID")) AS TEXT)) = 36
          THEN LTRIM(RTRIM("DelegateRecordID"))
          ELSE NULL
        END AS TEXT)
      ) AS UUID)
      ELSE NULL
    END
  )) STORED;

CREATE INDEX "IX_Artifact_DelegateEntityID_DelegateRecordUUID"
  ON __mj."Artifact"("DelegateEntityID", "DelegateRecordUUID")
  WHERE "DelegateEntityID" IS NOT NULL;

ALTER TABLE __mj."RecordArtifact"
  ADD COLUMN "RecordUUID" UUID GENERATED ALWAYS AS ((
    CASE
      WHEN BTRIM(
        CAST(CASE
          WHEN LENGTH(CAST(LTRIM(RTRIM("RecordID")) AS TEXT)) = 39
          AND LOWER(LEFT(CAST(LTRIM(RTRIM("RecordID")) AS TEXT), 3)) = 'id|'
          THEN SUBSTRING(LTRIM(RTRIM("RecordID")) FROM 4 FOR 36)
          WHEN LENGTH(CAST(LTRIM(RTRIM("RecordID")) AS TEXT)) = 36
          THEN LTRIM(RTRIM("RecordID"))
          ELSE NULL
        END AS TEXT)
      ) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN CAST(BTRIM(
        CAST(CASE
          WHEN LENGTH(CAST(LTRIM(RTRIM("RecordID")) AS TEXT)) = 39
          AND LOWER(LEFT(CAST(LTRIM(RTRIM("RecordID")) AS TEXT), 3)) = 'id|'
          THEN SUBSTRING(LTRIM(RTRIM("RecordID")) FROM 4 FOR 36)
          WHEN LENGTH(CAST(LTRIM(RTRIM("RecordID")) AS TEXT)) = 36
          THEN LTRIM(RTRIM("RecordID"))
          ELSE NULL
        END AS TEXT)
      ) AS UUID)
      ELSE NULL
    END
  )) STORED;

CREATE INDEX "IX_RecordArtifact_EntityID_RecordUUID"
  ON __mj."RecordArtifact"("EntityID", "RecordUUID") INCLUDE ("ArtifactID");

ALTER TABLE __mj."FileEntityRecordLink"
  ADD COLUMN "RecordUUID" UUID GENERATED ALWAYS AS ((
    CASE
      WHEN BTRIM(
        CAST(CASE
          WHEN LENGTH(CAST(LTRIM(RTRIM("RecordID")) AS TEXT)) = 39
          AND LOWER(LEFT(CAST(LTRIM(RTRIM("RecordID")) AS TEXT), 3)) = 'id|'
          THEN SUBSTRING(LTRIM(RTRIM("RecordID")) FROM 4 FOR 36)
          WHEN LENGTH(CAST(LTRIM(RTRIM("RecordID")) AS TEXT)) = 36
          THEN LTRIM(RTRIM("RecordID"))
          ELSE NULL
        END AS TEXT)
      ) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN CAST(BTRIM(
        CAST(CASE
          WHEN LENGTH(CAST(LTRIM(RTRIM("RecordID")) AS TEXT)) = 39
          AND LOWER(LEFT(CAST(LTRIM(RTRIM("RecordID")) AS TEXT), 3)) = 'id|'
          THEN SUBSTRING(LTRIM(RTRIM("RecordID")) FROM 4 FOR 36)
          WHEN LENGTH(CAST(LTRIM(RTRIM("RecordID")) AS TEXT)) = 36
          THEN LTRIM(RTRIM("RecordID"))
          ELSE NULL
        END AS TEXT)
      ) AS UUID)
      ELSE NULL
    END
  )) STORED;

CREATE INDEX "IX_FileEntityRecordLink_EntityID_RecordUUID"
  ON __mj."FileEntityRecordLink"("EntityID", "RecordUUID") INCLUDE ("FileID");

-- -----------------------------------------------------------------------------
-- 2. Denormalized CollectionArtifact.ArtifactID + Backfill + Covering Index
-- -----------------------------------------------------------------------------
ALTER TABLE __mj."CollectionArtifact"
  ADD COLUMN "ArtifactID" UUID NULL;

UPDATE __mj."CollectionArtifact" AS "ca"
   SET "ArtifactID" = "av"."ArtifactID"
  FROM __mj."ArtifactVersion" AS "av"
 WHERE "av"."ID" = "ca"."ArtifactVersionID"
   AND "ca"."ArtifactID" IS DISTINCT FROM "av"."ArtifactID";

CREATE INDEX "IX_CollectionArtifact_ArtifactID_CollectionID"
  ON __mj."CollectionArtifact"("ArtifactID", "CollectionID") INCLUDE ("ArtifactVersionID");

-- -----------------------------------------------------------------------------
-- 2b. Column Extended Properties
-- -----------------------------------------------------------------------------
COMMENT ON COLUMN __mj."Conversation"."LinkedRecordUUID" IS 'Persisted canonical UUID parsed from LinkedRecordID (supporting raw UUIDs and ID|<uuid> composite keys; NULL for non-UUID composite keys) for indexed polymorphic RecordAccessGrant joins.';

COMMENT ON COLUMN __mj."Artifact"."DelegateRecordUUID" IS 'Persisted canonical UUID parsed from DelegateRecordID (supporting raw UUIDs and ID|<uuid> composite keys; NULL for non-UUID composite keys) for indexed polymorphic RecordAccessGrant and containment closure joins.';

COMMENT ON COLUMN __mj."RecordArtifact"."RecordUUID" IS 'Persisted canonical UUID parsed from RecordID (supporting raw UUIDs and ID|<uuid> composite keys; NULL for non-UUID composite keys) for indexed polymorphic RecordAccessGrant joins.';

COMMENT ON COLUMN __mj."FileEntityRecordLink"."RecordUUID" IS 'Persisted canonical UUID parsed from RecordID (supporting raw UUIDs and ID|<uuid> composite keys; NULL for non-UUID composite keys) for indexed polymorphic RecordAccessGrant joins.';

COMMENT ON COLUMN __mj."CollectionArtifact"."ArtifactID" IS 'Denormalized parent Artifact.ID synchronized from ArtifactVersion.ArtifactID by database triggers to eliminate two-hop joins in Native RLS predicates on Artifact.';

-- -----------------------------------------------------------------------------
-- 3. Least-Privilege Trigger Role Grants (mj_rls_bypass)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        GRANT SELECT ON __mj."Project" TO mj_rls_bypass;
        GRANT SELECT ON __mj."Conversation" TO mj_rls_bypass;
        GRANT SELECT ON __mj."AgentChannelParticipant" TO mj_rls_bypass;
        GRANT SELECT ON __mj."Artifact" TO mj_rls_bypass;
        GRANT SELECT ON __mj."Transcript" TO mj_rls_bypass;
        GRANT SELECT ON __mj."NotetakerSession" TO mj_rls_bypass;
        GRANT SELECT ON __mj."NotetakerSessionParticipant" TO mj_rls_bypass;
        GRANT SELECT ON __mj."ArtifactVersion" TO mj_rls_bypass;
        GRANT SELECT, UPDATE ("ArtifactID") ON __mj."CollectionArtifact" TO mj_rls_bypass;
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 4. CollectionArtifact.ArtifactID Denormalization Sync Triggers
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION __mj."trgCollectionArtifact_SyncArtifactID_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_artifact_id UUID;
BEGIN
    IF TG_OP = 'UPDATE'
       AND NEW."ArtifactVersionID" IS NOT DISTINCT FROM OLD."ArtifactVersionID"
       AND NEW."ArtifactID" IS NOT DISTINCT FROM OLD."ArtifactID" THEN
        RETURN NEW;
    END IF;

    IF NEW."ArtifactVersionID" IS NULL THEN
        NEW."ArtifactID" := NULL;
        RETURN NEW;
    END IF;

    SELECT av."ArtifactID"
      INTO v_artifact_id
      FROM __mj."ArtifactVersion" AS av
     WHERE av."ID" = NEW."ArtifactVersionID";

    IF FOUND THEN
        NEW."ArtifactID" := v_artifact_id;
    END IF;

    RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgCollectionArtifact_SyncArtifactID" ON __mj."CollectionArtifact";
DROP TRIGGER IF EXISTS "trgCollectionArtifact_SyncArtifactID_row" ON __mj."CollectionArtifact";

CREATE TRIGGER "trgCollectionArtifact_SyncArtifactID_row"
BEFORE INSERT OR UPDATE ON __mj."CollectionArtifact"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgCollectionArtifact_SyncArtifactID_func"();

CREATE OR REPLACE FUNCTION __mj."trgArtifactVersion_SyncCollectionArtifactID_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM new_tbl AS n
        INNER JOIN old_tbl AS o ON o."ID" = n."ID"
        WHERE n."ArtifactID" IS DISTINCT FROM o."ArtifactID"
    ) THEN
        RETURN NULL;
    END IF;

    UPDATE __mj."CollectionArtifact" AS ca
       SET "ArtifactID" = n."ArtifactID"
      FROM new_tbl AS n
      INNER JOIN old_tbl AS o ON o."ID" = n."ID"
     WHERE ca."ArtifactVersionID" = n."ID"
       AND n."ArtifactID" IS DISTINCT FROM o."ArtifactID"
       AND ca."ArtifactID" IS DISTINCT FROM n."ArtifactID";

    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgArtifactVersion_SyncCollectionArtifactID" ON __mj."ArtifactVersion";
DROP TRIGGER IF EXISTS "trgArtifactVersion_SyncCollectionArtifactID_upd" ON __mj."ArtifactVersion";

CREATE TRIGGER "trgArtifactVersion_SyncCollectionArtifactID_upd"
AFTER UPDATE ON __mj."ArtifactVersion"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgArtifactVersion_SyncCollectionArtifactID_func"();

-- -----------------------------------------------------------------------------
-- 5. Trigger: __mj."Project" (OwnerUserID / Everyone) -> __mj."RecordAccessGrant"
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION __mj."trgProject_ProjectRecordAccessGrant_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'::uuid
          AND rag."SourceKind" = 'Owner'
          AND rag."SourceRecordKey" IN (SELECT DISTINCT lower(o."ID"::text) FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1
            FROM new_tbl AS n
            INNER JOIN old_tbl AS o ON o."ID" = n."ID"
            WHERE n."OwnerUserID" IS DISTINCT FROM o."OwnerUserID"
        ) THEN
            RETURN NULL;
        END IF;

        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'::uuid
          AND rag."SourceKind" = 'Owner'
          AND rag."SourceRecordKey" IN (
              SELECT lower(o."ID"::text) FROM old_tbl AS o
              UNION
              SELECT lower(n."ID"::text) FROM new_tbl AS n
          );
    ELSE
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'::uuid
          AND rag."SourceKind" = 'Owner'
          AND rag."SourceRecordKey" IN (SELECT DISTINCT lower(n."ID"::text) FROM new_tbl AS n);
    END IF;

    INSERT INTO __mj."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'::uuid,
        i."ID",
        lower(i."ID"::text),
        CASE WHEN i."OwnerUserID" IS NULL THEN 'Everyone' ELSE 'User' END,
        i."OwnerUserID",
        TRUE,
        (i."OwnerUserID" IS NOT NULL),
        (i."OwnerUserID" IS NOT NULL),
        (i."OwnerUserID" IS NOT NULL),
        CASE WHEN i."OwnerUserID" IS NULL THEN 3 ELSE 0 END,
        FALSE,
        TRUE,
        'Owner',
        'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'::uuid,
        lower(i."ID"::text),
        NULL::timestamptz
    FROM new_tbl AS i;

    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgProject_ProjectRecordAccessGrant" ON __mj."Project";
DROP TRIGGER IF EXISTS "trgProject_ProjectRecordAccessGrant_ins" ON __mj."Project";
DROP TRIGGER IF EXISTS "trgProject_ProjectRecordAccessGrant_upd" ON __mj."Project";
DROP TRIGGER IF EXISTS "trgProject_ProjectRecordAccessGrant_del" ON __mj."Project";

CREATE TRIGGER "trgProject_ProjectRecordAccessGrant_ins"
AFTER INSERT ON __mj."Project"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgProject_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgProject_ProjectRecordAccessGrant_upd"
AFTER UPDATE ON __mj."Project"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgProject_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgProject_ProjectRecordAccessGrant_del"
AFTER DELETE ON __mj."Project"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgProject_ProjectRecordAccessGrant_func"();

-- -----------------------------------------------------------------------------
-- 6. Updated Triggers: __mj."ResourcePermission" & __mj."ResourceType" -> __mj."RecordAccessGrant"
--    Slice 4: Conversation live/non-channel/non-anchored guard,
--    Transcript & NotetakerSession Shared VisibilityScope guard + write clamp.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION __mj."trgResourcePermission_ProjectRecordAccessGrant_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_now_utc TIMESTAMPTZ := clock_timestamp();
    v_tr_entity_id UUID := (SELECT e."ID" FROM __mj."Entity" AS e WHERE e."Name" = 'MJ: Transcripts' LIMIT 1);
    v_ns_entity_id UUID := (SELECT e."ID" FROM __mj."Entity" AS e WHERE e."Name" = 'MJ: Notetaker Sessions' LIMIT 1);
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
        (i."PermissionLevel" IN ('Edit', 'Owner')
            AND rt."EntityID" IS DISTINCT FROM v_tr_entity_id
            AND rt."EntityID" IS DISTINCT FROM v_ns_entity_id),
        (i."PermissionLevel" = 'Owner'
            AND rt."EntityID" IS DISTINCT FROM v_tr_entity_id
            AND rt."EntityID" IS DISTINCT FROM v_ns_entity_id),
        (i."PermissionLevel" = 'Owner'
            AND rt."EntityID" IS DISTINCT FROM v_tr_entity_id
            AND rt."EntityID" IS DISTINCT FROM v_ns_entity_id),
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
      AND (i."StartSharingAt" IS NULL OR i."StartSharingAt" <= v_now_utc)
      AND (
          rt."EntityID" <> '13248F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          OR EXISTS (
              SELECT 1
              FROM __mj."Conversation" AS c
              WHERE c."ID" = parsed.record_uuid
                AND c."__mj_DeletedAt" IS NULL
                AND c."TypeID" IS DISTINCT FROM '09E7A069-DB29-4329-BB29-4DF8CB998D94'::uuid
                AND (c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL)
          )
      )
      AND (
          v_tr_entity_id IS NULL
          OR rt."EntityID" <> v_tr_entity_id
          OR EXISTS (
              SELECT 1
              FROM __mj."Transcript" AS t
              WHERE t."ID" = parsed.record_uuid
                AND t."VisibilityScope" = 'Shared'
          )
      )
      AND (
          v_ns_entity_id IS NULL
          OR rt."EntityID" <> v_ns_entity_id
          OR EXISTS (
              SELECT 1
              FROM __mj."NotetakerSession" AS ns
              WHERE ns."ID" = parsed.record_uuid
                AND ns."VisibilityScope" = 'Shared'
          )
      );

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
    v_tr_entity_id UUID := (SELECT e."ID" FROM __mj."Entity" AS e WHERE e."Name" = 'MJ: Transcripts' LIMIT 1);
    v_ns_entity_id UUID := (SELECT e."ID" FROM __mj."Entity" AS e WHERE e."Name" = 'MJ: Notetaker Sessions' LIMIT 1);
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
        (rp."PermissionLevel" IN ('Edit', 'Owner')
            AND n."EntityID" IS DISTINCT FROM v_tr_entity_id
            AND n."EntityID" IS DISTINCT FROM v_ns_entity_id),
        (rp."PermissionLevel" = 'Owner'
            AND n."EntityID" IS DISTINCT FROM v_tr_entity_id
            AND n."EntityID" IS DISTINCT FROM v_ns_entity_id),
        (rp."PermissionLevel" = 'Owner'
            AND n."EntityID" IS DISTINCT FROM v_tr_entity_id
            AND n."EntityID" IS DISTINCT FROM v_ns_entity_id),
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
      AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= v_now_utc)
      AND (
          n."EntityID" <> '13248F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          OR EXISTS (
              SELECT 1
              FROM __mj."Conversation" AS c
              WHERE c."ID" = parsed.record_uuid
                AND c."__mj_DeletedAt" IS NULL
                AND c."TypeID" IS DISTINCT FROM '09E7A069-DB29-4329-BB29-4DF8CB998D94'::uuid
                AND (c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL)
          )
      )
      AND (
          v_tr_entity_id IS NULL
          OR n."EntityID" <> v_tr_entity_id
          OR EXISTS (
              SELECT 1
              FROM __mj."Transcript" AS t
              WHERE t."ID" = parsed.record_uuid
                AND t."VisibilityScope" = 'Shared'
          )
      )
      AND (
          v_ns_entity_id IS NULL
          OR n."EntityID" <> v_ns_entity_id
          OR EXISTS (
              SELECT 1
              FROM __mj."NotetakerSession" AS ns
              WHERE ns."ID" = parsed.record_uuid
                AND ns."VisibilityScope" = 'Shared'
          )
      );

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
-- 7. Trigger: __mj."Conversation" -> __mj."RecordAccessGrant" (+ ACP & RP cascades)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION __mj."trgConversation_ProjectRecordAccessGrant_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_now_utc TIMESTAMPTZ := clock_timestamp();
    v_conv_ids UUID[];
    v_conv_keys TEXT[];
    v_acp_ids UUID[];
    v_acp_keys TEXT[];
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1
            FROM new_tbl AS n
            INNER JOIN old_tbl AS o ON o."ID" = n."ID"
            WHERE n."UserID" IS DISTINCT FROM o."UserID"
               OR n."__mj_DeletedAt" IS DISTINCT FROM o."__mj_DeletedAt"
               OR n."TypeID" IS DISTINCT FROM o."TypeID"
               OR n."AnchorType" IS DISTINCT FROM o."AnchorType"
               OR n."LinkedEntityID" IS DISTINCT FROM o."LinkedEntityID"
               OR n."LinkedRecordID" IS DISTINCT FROM o."LinkedRecordID"
        ) THEN
            RETURN NULL;
        END IF;
    END IF;

    IF TG_OP = 'DELETE' THEN
        SELECT
            COALESCE(array_agg(DISTINCT o."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(DISTINCT lower(o."ID"::text)), ARRAY[]::text[])
        INTO v_conv_ids, v_conv_keys
        FROM old_tbl AS o;
    ELSIF TG_OP = 'UPDATE' THEN
        SELECT
            COALESCE(array_agg(DISTINCT src.id), ARRAY[]::uuid[]),
            COALESCE(array_agg(DISTINCT lower(src.id::text)), ARRAY[]::text[])
        INTO v_conv_ids, v_conv_keys
        FROM (
            SELECT o."ID" AS id FROM old_tbl AS o
            UNION
            SELECT n."ID" AS id FROM new_tbl AS n
        ) AS src;
    ELSE
        SELECT
            COALESCE(array_agg(DISTINCT n."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(DISTINCT lower(n."ID"::text)), ARRAY[]::text[])
        INTO v_conv_ids, v_conv_keys
        FROM new_tbl AS n;
    END IF;

    IF COALESCE(array_length(v_conv_ids, 1), 0) = 0 THEN
        RETURN NULL;
    END IF;

    -- 7a. ConversationOwner grants
    DELETE FROM __mj."RecordAccessGrant" AS rag
    WHERE rag."SourceEntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6'::uuid
      AND rag."SourceKind" = 'Owner'
      AND rag."SourceRecordKey" = ANY(v_conv_keys);

    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        INSERT INTO __mj."RecordAccessGrant"
            ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
             "CanRead", "CanUpdate", "CanDelete", "CanShare",
             "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
             "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
        SELECT
            '13248F34-2837-EF11-86D4-6045BDEE16E6'::uuid,
            i."ID",
            lower(i."ID"::text),
            'User',
            i."UserID",
            TRUE,
            TRUE,
            TRUE,
            TRUE,
            0,
            FALSE,
            TRUE,
            'Owner',
            '13248F34-2837-EF11-86D4-6045BDEE16E6'::uuid,
            lower(i."ID"::text),
            NULL::timestamptz
        FROM new_tbl AS i
        WHERE i."__mj_DeletedAt" IS NULL
          AND (i."AnchorType" IS NULL OR i."LinkedEntityID" IS NULL OR i."LinkedRecordID" IS NULL)
          AND i."UserID" IS NOT NULL;
    END IF;

    -- 7b. Refresh AgentChannelParticipant Team grants when Conversation state changes
    SELECT
        COALESCE(array_agg(acp."ID"), ARRAY[]::uuid[]),
        COALESCE(array_agg(lower(acp."ID"::text)), ARRAY[]::text[])
    INTO v_acp_ids, v_acp_keys
    FROM __mj."AgentChannelParticipant" AS acp
    WHERE acp."AgentChannelID" = ANY(v_conv_ids);

    IF COALESCE(array_length(v_acp_ids, 1), 0) > 0 THEN
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'D4B4E749-81D8-4341-AE73-19B866CC20E6'::uuid
          AND rag."SourceKind" = 'Team'
          AND rag."SourceRecordKey" = ANY(v_acp_keys);

        IF TG_OP IN ('INSERT', 'UPDATE') THEN
            INSERT INTO __mj."RecordAccessGrant"
                ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
                 "CanRead", "CanUpdate", "CanDelete", "CanShare",
                 "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
                 "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
            SELECT
                '13248F34-2837-EF11-86D4-6045BDEE16E6'::uuid,
                acp."AgentChannelID",
                lower(acp."AgentChannelID"::text),
                'User',
                acp."UserID",
                TRUE,
                TRUE,
                FALSE,
                FALSE,
                1,
                FALSE,
                TRUE,
                'Team',
                'D4B4E749-81D8-4341-AE73-19B866CC20E6'::uuid,
                lower(acp."ID"::text),
                NULL::timestamptz
            FROM __mj."AgentChannelParticipant" AS acp
            INNER JOIN new_tbl AS c ON c."ID" = acp."AgentChannelID"
            WHERE acp."ID" = ANY(v_acp_ids)
              AND c."__mj_DeletedAt" IS NULL
              AND c."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94'::uuid
              AND (c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL)
              AND acp."UserID" IS NOT NULL;
        END IF;
    END IF;

    -- 7c. Refresh ResourcePermission grants targeting affected Conversations
    DELETE FROM __mj."RecordAccessGrant" AS rag
    WHERE rag."SourceEntityID" = '201852E1-4587-EF11-8473-6045BDF077EE'::uuid
      AND rag."SourceKind" = 'ResourcePermission'
      AND rag."EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6'::uuid
      AND rag."RecordUUID" = ANY(v_conv_ids);

    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        INSERT INTO __mj."RecordAccessGrant"
            ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
             "CanRead", "CanUpdate", "CanDelete", "CanShare",
             "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
             "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
        SELECT
            rt."EntityID",
            parsed.record_uuid,
            lower(parsed.record_uuid::text),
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
        INNER JOIN new_tbl AS c
            ON c."ID" = parsed.record_uuid
        WHERE rt."EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          AND rp."Status" = 'Approved'
          AND rp."PermissionLevel" IN ('View', 'Edit', 'Owner')
          AND parsed.record_uuid IS NOT NULL
          AND ((rp."Type" = 'User' AND rp."UserID" IS NOT NULL) OR (rp."Type" = 'Role' AND rp."RoleID" IS NOT NULL))
          AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= v_now_utc)
          AND c."__mj_DeletedAt" IS NULL
          AND c."TypeID" IS DISTINCT FROM '09E7A069-DB29-4329-BB29-4DF8CB998D94'::uuid
          AND (c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL);
    END IF;

    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgConversation_ProjectRecordAccessGrant" ON __mj."Conversation";
DROP TRIGGER IF EXISTS "trgConversation_ProjectRecordAccessGrant_ins" ON __mj."Conversation";
DROP TRIGGER IF EXISTS "trgConversation_ProjectRecordAccessGrant_upd" ON __mj."Conversation";
DROP TRIGGER IF EXISTS "trgConversation_ProjectRecordAccessGrant_del" ON __mj."Conversation";

CREATE TRIGGER "trgConversation_ProjectRecordAccessGrant_ins"
AFTER INSERT ON __mj."Conversation"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgConversation_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgConversation_ProjectRecordAccessGrant_upd"
AFTER UPDATE ON __mj."Conversation"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgConversation_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgConversation_ProjectRecordAccessGrant_del"
AFTER DELETE ON __mj."Conversation"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgConversation_ProjectRecordAccessGrant_func"();

-- -----------------------------------------------------------------------------
-- 8. Trigger: __mj."AgentChannelParticipant" -> __mj."RecordAccessGrant"
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION __mj."trgAgentChannelParticipant_ProjectRecordAccessGrant_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF TG_OP = 'DELETE' THEN
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'D4B4E749-81D8-4341-AE73-19B866CC20E6'::uuid
          AND rag."SourceKind" = 'Team'
          AND rag."SourceRecordKey" IN (SELECT DISTINCT lower(o."ID"::text) FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1
            FROM new_tbl AS n
            INNER JOIN old_tbl AS o ON o."ID" = n."ID"
            WHERE n."AgentChannelID" IS DISTINCT FROM o."AgentChannelID"
               OR n."UserID" IS DISTINCT FROM o."UserID"
        ) THEN
            RETURN NULL;
        END IF;

        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'D4B4E749-81D8-4341-AE73-19B866CC20E6'::uuid
          AND rag."SourceKind" = 'Team'
          AND rag."SourceRecordKey" IN (
              SELECT lower(o."ID"::text) FROM old_tbl AS o
              UNION
              SELECT lower(n."ID"::text) FROM new_tbl AS n
          );
    ELSE
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'D4B4E749-81D8-4341-AE73-19B866CC20E6'::uuid
          AND rag."SourceKind" = 'Team'
          AND rag."SourceRecordKey" IN (SELECT DISTINCT lower(n."ID"::text) FROM new_tbl AS n);
    END IF;

    INSERT INTO __mj."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        '13248F34-2837-EF11-86D4-6045BDEE16E6'::uuid,
        i."AgentChannelID",
        lower(i."AgentChannelID"::text),
        'User',
        i."UserID",
        TRUE,
        TRUE,
        FALSE,
        FALSE,
        1,
        FALSE,
        TRUE,
        'Team',
        'D4B4E749-81D8-4341-AE73-19B866CC20E6'::uuid,
        lower(i."ID"::text),
        NULL::timestamptz
    FROM new_tbl AS i
    INNER JOIN __mj."Conversation" AS c
        ON c."ID" = i."AgentChannelID"
    WHERE c."__mj_DeletedAt" IS NULL
      AND c."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94'::uuid
      AND (c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL)
      AND i."UserID" IS NOT NULL;

    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgAgentChannelParticipant_ProjectRecordAccessGrant" ON __mj."AgentChannelParticipant";
DROP TRIGGER IF EXISTS "trgAgentChannelParticipant_ProjectRecordAccessGrant_ins" ON __mj."AgentChannelParticipant";
DROP TRIGGER IF EXISTS "trgAgentChannelParticipant_ProjectRecordAccessGrant_upd" ON __mj."AgentChannelParticipant";
DROP TRIGGER IF EXISTS "trgAgentChannelParticipant_ProjectRecordAccessGrant_del" ON __mj."AgentChannelParticipant";

CREATE TRIGGER "trgAgentChannelParticipant_ProjectRecordAccessGrant_ins"
AFTER INSERT ON __mj."AgentChannelParticipant"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgAgentChannelParticipant_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgAgentChannelParticipant_ProjectRecordAccessGrant_upd"
AFTER UPDATE ON __mj."AgentChannelParticipant"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgAgentChannelParticipant_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgAgentChannelParticipant_ProjectRecordAccessGrant_del"
AFTER DELETE ON __mj."AgentChannelParticipant"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgAgentChannelParticipant_ProjectRecordAccessGrant_func"();

-- -----------------------------------------------------------------------------
-- 9. Updated Trigger: __mj."ArtifactPermission" -> __mj."RecordAccessGrant"
--    Clamps writes on delegated artifacts & gates on Shared NotetakerSession.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION __mj."trgArtifactPermission_ProjectRecordAccessGrant_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_ns_entity_id UUID := (SELECT e."ID" FROM __mj."Entity" AS e WHERE e."Name" = 'MJ: Notetaker Sessions' LIMIT 1);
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
        TRUE,
        CASE WHEN a."DelegateEntityID" IS NOT NULL AND a."DelegateRecordID" IS NOT NULL THEN FALSE ELSE i."CanEdit" END,
        CASE WHEN a."DelegateEntityID" IS NOT NULL AND a."DelegateRecordID" IS NOT NULL THEN FALSE ELSE i."CanDelete" END,
        CASE WHEN a."DelegateEntityID" IS NOT NULL AND a."DelegateRecordID" IS NOT NULL THEN FALSE ELSE i."CanShare" END,
        0,
        FALSE,
        TRUE,
        'ArtifactPermission',
        '19846E1A-FD8E-405F-A0FA-42A7AA44758D'::uuid,
        lower(i."ID"::text),
        NULL::timestamptz
    FROM new_tbl AS i
    INNER JOIN __mj."Artifact" AS a
        ON a."ID" = i."ArtifactID"
    WHERE (i."CanRead" OR i."CanEdit" OR i."CanDelete" OR i."CanShare")
      AND (
          (a."DelegateEntityID" IS NULL OR a."DelegateRecordID" IS NULL)
          OR (
              v_ns_entity_id IS NOT NULL
              AND a."DelegateEntityID" = v_ns_entity_id
              AND EXISTS (
                  SELECT 1
                  FROM __mj."NotetakerSession" AS ns
                  WHERE ns."ID" = a."DelegateRecordUUID"
                    AND ns."VisibilityScope" = 'Shared'
              )
          )
      );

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
-- 10. Trigger: __mj."Artifact" -> __mj."RecordAccessGrant" (Owner + AP cascade)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION __mj."trgArtifact_ProjectRecordAccessGrant_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_ns_entity_id UUID := (SELECT e."ID" FROM __mj."Entity" AS e WHERE e."Name" = 'MJ: Notetaker Sessions' LIMIT 1);
    v_art_ids UUID[];
    v_art_keys TEXT[];
    v_ap_ids UUID[];
    v_ap_keys TEXT[];
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1
            FROM new_tbl AS n
            INNER JOIN old_tbl AS o ON o."ID" = n."ID"
            WHERE n."UserID" IS DISTINCT FROM o."UserID"
               OR n."DelegateEntityID" IS DISTINCT FROM o."DelegateEntityID"
               OR n."DelegateRecordID" IS DISTINCT FROM o."DelegateRecordID"
        ) THEN
            RETURN NULL;
        END IF;
    END IF;

    IF TG_OP = 'DELETE' THEN
        SELECT
            COALESCE(array_agg(DISTINCT o."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(DISTINCT lower(o."ID"::text)), ARRAY[]::text[])
        INTO v_art_ids, v_art_keys
        FROM old_tbl AS o;
    ELSIF TG_OP = 'UPDATE' THEN
        SELECT
            COALESCE(array_agg(DISTINCT src.id), ARRAY[]::uuid[]),
            COALESCE(array_agg(DISTINCT lower(src.id::text)), ARRAY[]::text[])
        INTO v_art_ids, v_art_keys
        FROM (
            SELECT o."ID" AS id FROM old_tbl AS o
            UNION
            SELECT n."ID" AS id FROM new_tbl AS n
        ) AS src;
    ELSE
        SELECT
            COALESCE(array_agg(DISTINCT n."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(DISTINCT lower(n."ID"::text)), ARRAY[]::text[])
        INTO v_art_ids, v_art_keys
        FROM new_tbl AS n;
    END IF;

    IF COALESCE(array_length(v_art_ids, 1), 0) = 0 THEN
        RETURN NULL;
    END IF;

    -- 10a. ArtifactOwner projection
    DELETE FROM __mj."RecordAccessGrant" AS rag
    WHERE rag."SourceEntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid
      AND rag."SourceKind" = 'Owner'
      AND rag."SourceRecordKey" = ANY(v_art_keys);

    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        INSERT INTO __mj."RecordAccessGrant"
            ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
             "CanRead", "CanUpdate", "CanDelete", "CanShare",
             "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
             "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
        SELECT
            'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid,
            i."ID",
            lower(i."ID"::text),
            'User',
            i."UserID",
            TRUE,
            (i."DelegateEntityID" IS NULL OR i."DelegateRecordID" IS NULL),
            (i."DelegateEntityID" IS NULL OR i."DelegateRecordID" IS NULL),
            (i."DelegateEntityID" IS NULL OR i."DelegateRecordID" IS NULL),
            0,
            FALSE,
            TRUE,
            'Owner',
            'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid,
            lower(i."ID"::text),
            NULL::timestamptz
        FROM new_tbl AS i
        WHERE i."UserID" IS NOT NULL
          AND (
              (i."DelegateEntityID" IS NULL OR i."DelegateRecordID" IS NULL)
              OR (
                  v_ns_entity_id IS NOT NULL
                  AND i."DelegateEntityID" = v_ns_entity_id
                  AND EXISTS (
                      SELECT 1
                      FROM __mj."NotetakerSession" AS ns
                      WHERE ns."ID" = i."DelegateRecordUUID"
                        AND ns."VisibilityScope" = 'Shared'
                  )
              )
          );
    END IF;

    -- 10b. Re-project ArtifactPermission grants if Delegate fields changed
    SELECT
        COALESCE(array_agg(ap."ID"), ARRAY[]::uuid[]),
        COALESCE(array_agg(lower(ap."ID"::text)), ARRAY[]::text[])
    INTO v_ap_ids, v_ap_keys
    FROM __mj."ArtifactPermission" AS ap
    WHERE ap."ArtifactID" = ANY(v_art_ids);

    IF COALESCE(array_length(v_ap_ids, 1), 0) > 0 THEN
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = '19846E1A-FD8E-405F-A0FA-42A7AA44758D'::uuid
          AND rag."SourceKind" = 'ArtifactPermission'
          AND rag."SourceRecordKey" = ANY(v_ap_keys);

        IF TG_OP IN ('INSERT', 'UPDATE') THEN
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
                TRUE,
                CASE WHEN a."DelegateEntityID" IS NOT NULL AND a."DelegateRecordID" IS NOT NULL THEN FALSE ELSE ap."CanEdit" END,
                CASE WHEN a."DelegateEntityID" IS NOT NULL AND a."DelegateRecordID" IS NOT NULL THEN FALSE ELSE ap."CanDelete" END,
                CASE WHEN a."DelegateEntityID" IS NOT NULL AND a."DelegateRecordID" IS NOT NULL THEN FALSE ELSE ap."CanShare" END,
                0,
                FALSE,
                TRUE,
                'ArtifactPermission',
                '19846E1A-FD8E-405F-A0FA-42A7AA44758D'::uuid,
                lower(ap."ID"::text),
                NULL::timestamptz
            FROM __mj."ArtifactPermission" AS ap
            INNER JOIN new_tbl AS a ON a."ID" = ap."ArtifactID"
            WHERE ap."ID" = ANY(v_ap_ids)
              AND (ap."CanRead" OR ap."CanEdit" OR ap."CanDelete" OR ap."CanShare")
              AND (
                  (a."DelegateEntityID" IS NULL OR a."DelegateRecordID" IS NULL)
                  OR (
                      v_ns_entity_id IS NOT NULL
                      AND a."DelegateEntityID" = v_ns_entity_id
                      AND EXISTS (
                          SELECT 1
                          FROM __mj."NotetakerSession" AS ns
                          WHERE ns."ID" = a."DelegateRecordUUID"
                            AND ns."VisibilityScope" = 'Shared'
                      )
                  )
              );
        END IF;
    END IF;

    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgArtifact_ProjectRecordAccessGrant" ON __mj."Artifact";
DROP TRIGGER IF EXISTS "trgArtifact_ProjectRecordAccessGrant_ins" ON __mj."Artifact";
DROP TRIGGER IF EXISTS "trgArtifact_ProjectRecordAccessGrant_upd" ON __mj."Artifact";
DROP TRIGGER IF EXISTS "trgArtifact_ProjectRecordAccessGrant_del" ON __mj."Artifact";

CREATE TRIGGER "trgArtifact_ProjectRecordAccessGrant_ins"
AFTER INSERT ON __mj."Artifact"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgArtifact_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgArtifact_ProjectRecordAccessGrant_upd"
AFTER UPDATE ON __mj."Artifact"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgArtifact_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgArtifact_ProjectRecordAccessGrant_del"
AFTER DELETE ON __mj."Artifact"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgArtifact_ProjectRecordAccessGrant_func"();

-- -----------------------------------------------------------------------------
-- 11. Trigger: __mj."Artifact" (self-anchored DelegateRecordUUID) -> __mj."RecordHierarchyClosure" [Containment]
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION __mj."trgArtifact_MaintainHierarchyClosure_func"()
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
            COALESCE(array_agg(
                CASE WHEN n."DelegateEntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid
                     THEN n."DelegateRecordUUID"
                     ELSE NULL::uuid
                END
            ), ARRAY[]::uuid[])
        INTO v_inserted_ids, v_inserted_parents
        FROM new_tbl AS n;
    ELSIF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1
            FROM new_tbl AS n
            INNER JOIN old_tbl AS o ON o."ID" = n."ID"
            WHERE (CASE WHEN n."DelegateEntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid THEN n."DelegateRecordUUID" ELSE NULL::uuid END)
                  IS DISTINCT FROM
                  (CASE WHEN o."DelegateEntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid THEN o."DelegateRecordUUID" ELSE NULL::uuid END)
        ) THEN
            RETURN NULL;
        END IF;

        SELECT COALESCE(array_agg(o."ID"), ARRAY[]::uuid[])
        INTO v_deleted_ids
        FROM old_tbl AS o
        WHERE NOT EXISTS (SELECT 1 FROM new_tbl AS n WHERE n."ID" = o."ID");

        SELECT
            COALESCE(array_agg(n."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(
                CASE WHEN n."DelegateEntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid
                     THEN n."DelegateRecordUUID"
                     ELSE NULL::uuid
                END
            ), ARRAY[]::uuid[])
        INTO v_inserted_ids, v_inserted_parents
        FROM new_tbl AS n
        WHERE NOT EXISTS (SELECT 1 FROM old_tbl AS o WHERE o."ID" = n."ID");

        SELECT
            COALESCE(array_agg(n."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(
                CASE WHEN n."DelegateEntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid
                     THEN n."DelegateRecordUUID"
                     ELSE NULL::uuid
                END
            ), ARRAY[]::uuid[])
        INTO v_moved_ids, v_moved_parents
        FROM new_tbl AS n
        INNER JOIN old_tbl AS o ON o."ID" = n."ID"
        WHERE (CASE WHEN n."DelegateEntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid THEN n."DelegateRecordUUID" ELSE NULL::uuid END)
              IS DISTINCT FROM
              (CASE WHEN o."DelegateEntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid THEN o."DelegateRecordUUID" ELSE NULL::uuid END);
    END IF;

    IF COALESCE(array_length(v_deleted_ids, 1), 0) = 0
       AND COALESCE(array_length(v_inserted_ids, 1), 0) = 0
       AND COALESCE(array_length(v_moved_ids, 1), 0) = 0 THEN
        RETURN NULL;
    END IF;

    PERFORM __mj."fn_mj_rls_apply_hierarchy_closure_delta"(
        'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid,
        'Containment',
        32,
        'MJ: Artifacts (DelegateRecordUUID)',
        v_deleted_ids,
        v_inserted_ids,
        v_inserted_parents,
        v_moved_ids,
        v_moved_parents
    );

    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgArtifact_MaintainHierarchyClosure" ON __mj."Artifact";
DROP TRIGGER IF EXISTS "trgArtifact_MaintainHierarchyClosure_ins" ON __mj."Artifact";
DROP TRIGGER IF EXISTS "trgArtifact_MaintainHierarchyClosure_upd" ON __mj."Artifact";
DROP TRIGGER IF EXISTS "trgArtifact_MaintainHierarchyClosure_del" ON __mj."Artifact";

CREATE TRIGGER "trgArtifact_MaintainHierarchyClosure_ins"
AFTER INSERT ON __mj."Artifact"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgArtifact_MaintainHierarchyClosure_func"();

CREATE TRIGGER "trgArtifact_MaintainHierarchyClosure_upd"
AFTER UPDATE ON __mj."Artifact"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgArtifact_MaintainHierarchyClosure_func"();

CREATE TRIGGER "trgArtifact_MaintainHierarchyClosure_del"
AFTER DELETE ON __mj."Artifact"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgArtifact_MaintainHierarchyClosure_func"();

-- -----------------------------------------------------------------------------
-- 12. Trigger: __mj."Transcript" -> __mj."RecordAccessGrant" (Owner + Participant & RP Cascades)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION __mj."trgTranscript_ProjectRecordAccessGrant_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_now_utc TIMESTAMPTZ := clock_timestamp();
    v_tr_entity_id UUID := (SELECT e."ID" FROM __mj."Entity" AS e WHERE e."Name" = 'MJ: Transcripts' LIMIT 1);
    v_nsp_entity_id UUID := (SELECT e."ID" FROM __mj."Entity" AS e WHERE e."Name" = 'MJ: Notetaker Session Participants' LIMIT 1);
    v_tr_ids UUID[];
    v_tr_keys TEXT[];
    v_nsp_ids UUID[];
    v_nsp_keys TEXT[];
BEGIN
    IF v_tr_entity_id IS NULL THEN
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1
            FROM new_tbl AS n
            INNER JOIN old_tbl AS o ON o."ID" = n."ID"
            WHERE n."OwnerUserID" IS DISTINCT FROM o."OwnerUserID"
               OR n."VisibilityScope" IS DISTINCT FROM o."VisibilityScope"
        ) THEN
            RETURN NULL;
        END IF;
    END IF;

    IF TG_OP = 'DELETE' THEN
        SELECT
            COALESCE(array_agg(DISTINCT o."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(DISTINCT lower(o."ID"::text)), ARRAY[]::text[])
        INTO v_tr_ids, v_tr_keys
        FROM old_tbl AS o;
    ELSIF TG_OP = 'UPDATE' THEN
        SELECT
            COALESCE(array_agg(DISTINCT src.id), ARRAY[]::uuid[]),
            COALESCE(array_agg(DISTINCT lower(src.id::text)), ARRAY[]::text[])
        INTO v_tr_ids, v_tr_keys
        FROM (
            SELECT o."ID" AS id FROM old_tbl AS o
            UNION
            SELECT n."ID" AS id FROM new_tbl AS n
        ) AS src;
    ELSE
        SELECT
            COALESCE(array_agg(DISTINCT n."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(DISTINCT lower(n."ID"::text)), ARRAY[]::text[])
        INTO v_tr_ids, v_tr_keys
        FROM new_tbl AS n;
    END IF;

    IF COALESCE(array_length(v_tr_ids, 1), 0) = 0 THEN
        RETURN NULL;
    END IF;

    -- 12a. TranscriptOwner grants
    DELETE FROM __mj."RecordAccessGrant" AS rag
    WHERE rag."SourceEntityID" = v_tr_entity_id
      AND rag."SourceKind" = 'Owner'
      AND rag."SourceRecordKey" = ANY(v_tr_keys);

    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        INSERT INTO __mj."RecordAccessGrant"
            ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
             "CanRead", "CanUpdate", "CanDelete", "CanShare",
             "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
             "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
        SELECT
            v_tr_entity_id,
            i."ID",
            lower(i."ID"::text),
            'User',
            i."OwnerUserID",
            TRUE,
            TRUE,
            TRUE,
            TRUE,
            0,
            FALSE,
            TRUE,
            'Owner',
            v_tr_entity_id,
            lower(i."ID"::text),
            NULL::timestamptz
        FROM new_tbl AS i
        WHERE i."OwnerUserID" IS NOT NULL;
    END IF;

    -- 12b. TranscriptParticipant Team grants
    IF v_nsp_entity_id IS NOT NULL THEN
        SELECT
            COALESCE(array_agg(DISTINCT nsp."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(DISTINCT lower(nsp."ID"::text)), ARRAY[]::text[])
        INTO v_nsp_ids, v_nsp_keys
        FROM __mj."NotetakerSessionParticipant" AS nsp
        INNER JOIN __mj."NotetakerSession" AS ns ON ns."ID" = nsp."NotetakerSessionID"
        WHERE ns."TranscriptID" = ANY(v_tr_ids);

        IF COALESCE(array_length(v_nsp_ids, 1), 0) > 0 THEN
            DELETE FROM __mj."RecordAccessGrant" AS rag
            WHERE rag."SourceEntityID" = v_nsp_entity_id
              AND rag."SourceKind" = 'Team'
              AND rag."EntityID" = v_tr_entity_id
              AND rag."SourceRecordKey" = ANY(v_nsp_keys);

            IF TG_OP IN ('INSERT', 'UPDATE') THEN
                INSERT INTO __mj."RecordAccessGrant"
                    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
                     "CanRead", "CanUpdate", "CanDelete", "CanShare",
                     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
                     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
                SELECT
                    v_tr_entity_id,
                    ns."TranscriptID",
                    lower(ns."TranscriptID"::text),
                    'User',
                    nsp."UserID",
                    TRUE,
                    FALSE,
                    FALSE,
                    FALSE,
                    1,
                    FALSE,
                    TRUE,
                    'Team',
                    v_nsp_entity_id,
                    lower(nsp."ID"::text),
                    NULL::timestamptz
                FROM __mj."NotetakerSessionParticipant" AS nsp
                INNER JOIN __mj."NotetakerSession" AS ns ON ns."ID" = nsp."NotetakerSessionID"
                INNER JOIN new_tbl AS t ON t."ID" = ns."TranscriptID"
                WHERE nsp."ID" = ANY(v_nsp_ids)
                  AND ns."TranscriptID" IS NOT NULL
                  AND ns."OwnerUserID" = t."OwnerUserID"
                  AND t."VisibilityScope" IN ('Participants', 'Shared')
                  AND nsp."CanRead"
                  AND nsp."UserID" IS NOT NULL;
            END IF;
        END IF;
    END IF;

    -- 12c. ResourcePermission cascade targeting Transcript
    DELETE FROM __mj."RecordAccessGrant" AS rag
    WHERE rag."SourceEntityID" = '201852E1-4587-EF11-8473-6045BDF077EE'::uuid
      AND rag."SourceKind" = 'ResourcePermission'
      AND rag."EntityID" = v_tr_entity_id
      AND rag."RecordUUID" = ANY(v_tr_ids);

    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        INSERT INTO __mj."RecordAccessGrant"
            ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
             "CanRead", "CanUpdate", "CanDelete", "CanShare",
             "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
             "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
        SELECT
            rt."EntityID",
            parsed.record_uuid,
            lower(parsed.record_uuid::text),
            rp."Type",
            CASE WHEN rp."Type" = 'User' THEN rp."UserID" ELSE rp."RoleID" END,
            TRUE,
            FALSE,
            FALSE,
            FALSE,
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
        INNER JOIN new_tbl AS t ON t."ID" = parsed.record_uuid
        WHERE rt."EntityID" = v_tr_entity_id
          AND rp."Status" = 'Approved'
          AND rp."PermissionLevel" IN ('View', 'Edit', 'Owner')
          AND parsed.record_uuid IS NOT NULL
          AND ((rp."Type" = 'User' AND rp."UserID" IS NOT NULL) OR (rp."Type" = 'Role' AND rp."RoleID" IS NOT NULL))
          AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= v_now_utc)
          AND t."VisibilityScope" = 'Shared';
    END IF;

    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgTranscript_ProjectRecordAccessGrant" ON __mj."Transcript";
DROP TRIGGER IF EXISTS "trgTranscript_ProjectRecordAccessGrant_ins" ON __mj."Transcript";
DROP TRIGGER IF EXISTS "trgTranscript_ProjectRecordAccessGrant_upd" ON __mj."Transcript";
DROP TRIGGER IF EXISTS "trgTranscript_ProjectRecordAccessGrant_del" ON __mj."Transcript";

CREATE TRIGGER "trgTranscript_ProjectRecordAccessGrant_ins"
AFTER INSERT ON __mj."Transcript"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgTranscript_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgTranscript_ProjectRecordAccessGrant_upd"
AFTER UPDATE ON __mj."Transcript"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgTranscript_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgTranscript_ProjectRecordAccessGrant_del"
AFTER DELETE ON __mj."Transcript"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgTranscript_ProjectRecordAccessGrant_func"();

-- -----------------------------------------------------------------------------
-- 13. Trigger: __mj."NotetakerSession" -> __mj."RecordAccessGrant" (Owner + NS/Transcript/RP/Artifact Cascades)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION __mj."trgNotetakerSession_ProjectRecordAccessGrant_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_now_utc TIMESTAMPTZ := clock_timestamp();
    v_ns_entity_id UUID := (SELECT e."ID" FROM __mj."Entity" AS e WHERE e."Name" = 'MJ: Notetaker Sessions' LIMIT 1);
    v_tr_entity_id UUID := (SELECT e."ID" FROM __mj."Entity" AS e WHERE e."Name" = 'MJ: Transcripts' LIMIT 1);
    v_nsp_entity_id UUID := (SELECT e."ID" FROM __mj."Entity" AS e WHERE e."Name" = 'MJ: Notetaker Session Participants' LIMIT 1);
    v_ns_ids UUID[];
    v_ns_keys TEXT[];
    v_nsp_ids UUID[];
    v_nsp_keys TEXT[];
    v_art_ids UUID[];
    v_art_keys TEXT[];
    v_ap_ids UUID[];
    v_ap_keys TEXT[];
BEGIN
    IF v_ns_entity_id IS NULL THEN
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1
            FROM new_tbl AS n
            INNER JOIN old_tbl AS o ON o."ID" = n."ID"
            WHERE n."OwnerUserID" IS DISTINCT FROM o."OwnerUserID"
               OR n."VisibilityScope" IS DISTINCT FROM o."VisibilityScope"
               OR n."TranscriptID" IS DISTINCT FROM o."TranscriptID"
        ) THEN
            RETURN NULL;
        END IF;
    END IF;

    IF TG_OP = 'DELETE' THEN
        SELECT
            COALESCE(array_agg(DISTINCT o."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(DISTINCT lower(o."ID"::text)), ARRAY[]::text[])
        INTO v_ns_ids, v_ns_keys
        FROM old_tbl AS o;
    ELSIF TG_OP = 'UPDATE' THEN
        SELECT
            COALESCE(array_agg(DISTINCT src.id), ARRAY[]::uuid[]),
            COALESCE(array_agg(DISTINCT lower(src.id::text)), ARRAY[]::text[])
        INTO v_ns_ids, v_ns_keys
        FROM (
            SELECT o."ID" AS id FROM old_tbl AS o
            UNION
            SELECT n."ID" AS id FROM new_tbl AS n
        ) AS src;
    ELSE
        SELECT
            COALESCE(array_agg(DISTINCT n."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(DISTINCT lower(n."ID"::text)), ARRAY[]::text[])
        INTO v_ns_ids, v_ns_keys
        FROM new_tbl AS n;
    END IF;

    IF COALESCE(array_length(v_ns_ids, 1), 0) = 0 THEN
        RETURN NULL;
    END IF;

    -- 13a. NotetakerSessionOwner grants
    DELETE FROM __mj."RecordAccessGrant" AS rag
    WHERE rag."SourceEntityID" = v_ns_entity_id
      AND rag."SourceKind" = 'Owner'
      AND rag."SourceRecordKey" = ANY(v_ns_keys);

    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        INSERT INTO __mj."RecordAccessGrant"
            ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
             "CanRead", "CanUpdate", "CanDelete", "CanShare",
             "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
             "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
        SELECT
            v_ns_entity_id,
            i."ID",
            lower(i."ID"::text),
            'User',
            i."OwnerUserID",
            TRUE,
            TRUE,
            TRUE,
            TRUE,
            0,
            FALSE,
            TRUE,
            'Owner',
            v_ns_entity_id,
            lower(i."ID"::text),
            NULL::timestamptz
        FROM new_tbl AS i
        WHERE i."OwnerUserID" IS NOT NULL;
    END IF;

    -- 13b. NotetakerSessionParticipant & TranscriptParticipant Team grants
    IF v_nsp_entity_id IS NOT NULL THEN
        SELECT
            COALESCE(array_agg(DISTINCT nsp."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(DISTINCT lower(nsp."ID"::text)), ARRAY[]::text[])
        INTO v_nsp_ids, v_nsp_keys
        FROM __mj."NotetakerSessionParticipant" AS nsp
        WHERE nsp."NotetakerSessionID" = ANY(v_ns_ids);

        IF COALESCE(array_length(v_nsp_ids, 1), 0) > 0 THEN
            DELETE FROM __mj."RecordAccessGrant" AS rag
            WHERE rag."SourceEntityID" = v_nsp_entity_id
              AND rag."SourceKind" = 'Team'
              AND (rag."EntityID" = v_ns_entity_id OR (v_tr_entity_id IS NOT NULL AND rag."EntityID" = v_tr_entity_id))
              AND rag."SourceRecordKey" = ANY(v_nsp_keys);

            IF TG_OP IN ('INSERT', 'UPDATE') THEN
                -- NotetakerSessionParticipant -> NotetakerSession
                INSERT INTO __mj."RecordAccessGrant"
                    ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
                     "CanRead", "CanUpdate", "CanDelete", "CanShare",
                     "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
                     "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
                SELECT
                    v_ns_entity_id,
                    nsp."NotetakerSessionID",
                    lower(nsp."NotetakerSessionID"::text),
                    'User',
                    nsp."UserID",
                    TRUE,
                    FALSE,
                    FALSE,
                    FALSE,
                    1,
                    FALSE,
                    TRUE,
                    'Team',
                    v_nsp_entity_id,
                    lower(nsp."ID"::text),
                    NULL::timestamptz
                FROM __mj."NotetakerSessionParticipant" AS nsp
                INNER JOIN new_tbl AS ns ON ns."ID" = nsp."NotetakerSessionID"
                WHERE nsp."ID" = ANY(v_nsp_ids)
                  AND ns."VisibilityScope" IN ('Participants', 'Shared')
                  AND nsp."CanRead"
                  AND nsp."UserID" IS NOT NULL;

                -- TranscriptParticipant -> Transcript
                IF v_tr_entity_id IS NOT NULL THEN
                    INSERT INTO __mj."RecordAccessGrant"
                        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
                         "CanRead", "CanUpdate", "CanDelete", "CanShare",
                         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
                         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
                    SELECT
                        v_tr_entity_id,
                        ns."TranscriptID",
                        lower(ns."TranscriptID"::text),
                        'User',
                        nsp."UserID",
                        TRUE,
                        FALSE,
                        FALSE,
                        FALSE,
                        1,
                        FALSE,
                        TRUE,
                        'Team',
                        v_nsp_entity_id,
                        lower(nsp."ID"::text),
                        NULL::timestamptz
                    FROM __mj."NotetakerSessionParticipant" AS nsp
                    INNER JOIN new_tbl AS ns ON ns."ID" = nsp."NotetakerSessionID"
                    INNER JOIN __mj."Transcript" AS t ON t."ID" = ns."TranscriptID"
                    WHERE nsp."ID" = ANY(v_nsp_ids)
                      AND ns."TranscriptID" IS NOT NULL
                      AND ns."OwnerUserID" = t."OwnerUserID"
                      AND t."VisibilityScope" IN ('Participants', 'Shared')
                      AND nsp."CanRead"
                      AND nsp."UserID" IS NOT NULL;
                END IF;
            END IF;
        END IF;
    END IF;

    -- 13c. ResourcePermission cascade targeting NotetakerSession
    DELETE FROM __mj."RecordAccessGrant" AS rag
    WHERE rag."SourceEntityID" = '201852E1-4587-EF11-8473-6045BDF077EE'::uuid
      AND rag."SourceKind" = 'ResourcePermission'
      AND rag."EntityID" = v_ns_entity_id
      AND rag."RecordUUID" = ANY(v_ns_ids);

    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        INSERT INTO __mj."RecordAccessGrant"
            ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
             "CanRead", "CanUpdate", "CanDelete", "CanShare",
             "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
             "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
        SELECT
            rt."EntityID",
            parsed.record_uuid,
            lower(parsed.record_uuid::text),
            rp."Type",
            CASE WHEN rp."Type" = 'User' THEN rp."UserID" ELSE rp."RoleID" END,
            TRUE,
            FALSE,
            FALSE,
            FALSE,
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
        INNER JOIN new_tbl AS ns ON ns."ID" = parsed.record_uuid
        WHERE rt."EntityID" = v_ns_entity_id
          AND rp."Status" = 'Approved'
          AND rp."PermissionLevel" IN ('View', 'Edit', 'Owner')
          AND parsed.record_uuid IS NOT NULL
          AND ((rp."Type" = 'User' AND rp."UserID" IS NOT NULL) OR (rp."Type" = 'Role' AND rp."RoleID" IS NOT NULL))
          AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= v_now_utc)
          AND ns."VisibilityScope" = 'Shared';
    END IF;

    -- 13d. ArtifactOwner & ArtifactPermission cascades for Artifacts delegated to affected sessions
    SELECT
        COALESCE(array_agg(a."ID"), ARRAY[]::uuid[]),
        COALESCE(array_agg(lower(a."ID"::text)), ARRAY[]::text[])
    INTO v_art_ids, v_art_keys
    FROM __mj."Artifact" AS a
    WHERE a."DelegateEntityID" = v_ns_entity_id
      AND a."DelegateRecordUUID" = ANY(v_ns_ids);

    IF COALESCE(array_length(v_art_ids, 1), 0) > 0 THEN
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid
          AND rag."SourceKind" = 'Owner'
          AND rag."SourceRecordKey" = ANY(v_art_keys);

        IF TG_OP IN ('INSERT', 'UPDATE') THEN
            INSERT INTO __mj."RecordAccessGrant"
                ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
                 "CanRead", "CanUpdate", "CanDelete", "CanShare",
                 "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
                 "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
            SELECT
                'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid,
                a."ID",
                lower(a."ID"::text),
                'User',
                a."UserID",
                TRUE,
                FALSE,
                FALSE,
                FALSE,
                0,
                FALSE,
                TRUE,
                'Owner',
                'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid,
                lower(a."ID"::text),
                NULL::timestamptz
            FROM __mj."Artifact" AS a
            INNER JOIN new_tbl AS ns ON ns."ID" = a."DelegateRecordUUID"
            WHERE a."ID" = ANY(v_art_ids)
              AND a."DelegateEntityID" = v_ns_entity_id
              AND a."UserID" IS NOT NULL
              AND ns."VisibilityScope" = 'Shared';
        END IF;

        SELECT
            COALESCE(array_agg(ap."ID"), ARRAY[]::uuid[]),
            COALESCE(array_agg(lower(ap."ID"::text)), ARRAY[]::text[])
        INTO v_ap_ids, v_ap_keys
        FROM __mj."ArtifactPermission" AS ap
        WHERE ap."ArtifactID" = ANY(v_art_ids);

        IF COALESCE(array_length(v_ap_ids, 1), 0) > 0 THEN
            DELETE FROM __mj."RecordAccessGrant" AS rag
            WHERE rag."SourceEntityID" = '19846E1A-FD8E-405F-A0FA-42A7AA44758D'::uuid
              AND rag."SourceKind" = 'ArtifactPermission'
              AND rag."SourceRecordKey" = ANY(v_ap_keys);

            IF TG_OP IN ('INSERT', 'UPDATE') THEN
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
                    TRUE,
                    FALSE,
                    FALSE,
                    FALSE,
                    0,
                    FALSE,
                    TRUE,
                    'ArtifactPermission',
                    '19846E1A-FD8E-405F-A0FA-42A7AA44758D'::uuid,
                    lower(ap."ID"::text),
                    NULL::timestamptz
                FROM __mj."ArtifactPermission" AS ap
                INNER JOIN __mj."Artifact" AS a ON a."ID" = ap."ArtifactID"
                INNER JOIN new_tbl AS ns ON ns."ID" = a."DelegateRecordUUID"
                WHERE ap."ID" = ANY(v_ap_ids)
                  AND a."DelegateEntityID" = v_ns_entity_id
                  AND (ap."CanRead" OR ap."CanEdit" OR ap."CanDelete" OR ap."CanShare")
                  AND ns."VisibilityScope" = 'Shared';
            END IF;
        END IF;
    END IF;

    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgNotetakerSession_ProjectRecordAccessGrant" ON __mj."NotetakerSession";
DROP TRIGGER IF EXISTS "trgNotetakerSession_ProjectRecordAccessGrant_ins" ON __mj."NotetakerSession";
DROP TRIGGER IF EXISTS "trgNotetakerSession_ProjectRecordAccessGrant_upd" ON __mj."NotetakerSession";
DROP TRIGGER IF EXISTS "trgNotetakerSession_ProjectRecordAccessGrant_del" ON __mj."NotetakerSession";

CREATE TRIGGER "trgNotetakerSession_ProjectRecordAccessGrant_ins"
AFTER INSERT ON __mj."NotetakerSession"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgNotetakerSession_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgNotetakerSession_ProjectRecordAccessGrant_upd"
AFTER UPDATE ON __mj."NotetakerSession"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgNotetakerSession_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgNotetakerSession_ProjectRecordAccessGrant_del"
AFTER DELETE ON __mj."NotetakerSession"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgNotetakerSession_ProjectRecordAccessGrant_func"();

-- -----------------------------------------------------------------------------
-- 14. Trigger: __mj."NotetakerSessionParticipant" -> __mj."RecordAccessGrant" (NS + Transcript)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION __mj."trgNotetakerSessionParticipant_ProjectRecordAccessGrant_func"()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
DECLARE
    v_ns_entity_id UUID := (SELECT e."ID" FROM __mj."Entity" AS e WHERE e."Name" = 'MJ: Notetaker Sessions' LIMIT 1);
    v_tr_entity_id UUID := (SELECT e."ID" FROM __mj."Entity" AS e WHERE e."Name" = 'MJ: Transcripts' LIMIT 1);
    v_nsp_entity_id UUID := (SELECT e."ID" FROM __mj."Entity" AS e WHERE e."Name" = 'MJ: Notetaker Session Participants' LIMIT 1);
BEGIN
    IF v_nsp_entity_id IS NULL THEN
        RETURN NULL;
    END IF;

    IF TG_OP = 'DELETE' THEN
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = v_nsp_entity_id
          AND rag."SourceKind" = 'Team'
          AND rag."SourceRecordKey" IN (SELECT DISTINCT lower(o."ID"::text) FROM old_tbl AS o);
        RETURN NULL;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NOT EXISTS (
            SELECT 1
            FROM new_tbl AS n
            INNER JOIN old_tbl AS o ON o."ID" = n."ID"
            WHERE n."NotetakerSessionID" IS DISTINCT FROM o."NotetakerSessionID"
               OR n."UserID" IS DISTINCT FROM o."UserID"
               OR n."CanRead" IS DISTINCT FROM o."CanRead"
        ) THEN
            RETURN NULL;
        END IF;

        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = v_nsp_entity_id
          AND rag."SourceKind" = 'Team'
          AND rag."SourceRecordKey" IN (
              SELECT lower(o."ID"::text) FROM old_tbl AS o
              UNION
              SELECT lower(n."ID"::text) FROM new_tbl AS n
          );
    ELSE
        DELETE FROM __mj."RecordAccessGrant" AS rag
        WHERE rag."SourceEntityID" = v_nsp_entity_id
          AND rag."SourceKind" = 'Team'
          AND rag."SourceRecordKey" IN (SELECT DISTINCT lower(n."ID"::text) FROM new_tbl AS n);
    END IF;

    IF v_ns_entity_id IS NOT NULL THEN
        INSERT INTO __mj."RecordAccessGrant"
            ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
             "CanRead", "CanUpdate", "CanDelete", "CanShare",
             "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
             "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
        SELECT
            v_ns_entity_id,
            i."NotetakerSessionID",
            lower(i."NotetakerSessionID"::text),
            'User',
            i."UserID",
            TRUE,
            FALSE,
            FALSE,
            FALSE,
            1,
            FALSE,
            TRUE,
            'Team',
            v_nsp_entity_id,
            lower(i."ID"::text),
            NULL::timestamptz
        FROM new_tbl AS i
        INNER JOIN __mj."NotetakerSession" AS ns
            ON ns."ID" = i."NotetakerSessionID"
        WHERE ns."VisibilityScope" IN ('Participants', 'Shared')
          AND i."CanRead"
          AND i."UserID" IS NOT NULL;
    END IF;

    IF v_tr_entity_id IS NOT NULL THEN
        INSERT INTO __mj."RecordAccessGrant"
            ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
             "CanRead", "CanUpdate", "CanDelete", "CanShare",
             "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
             "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
        SELECT
            v_tr_entity_id,
            ns."TranscriptID",
            lower(ns."TranscriptID"::text),
            'User',
            i."UserID",
            TRUE,
            FALSE,
            FALSE,
            FALSE,
            1,
            FALSE,
            TRUE,
            'Team',
            v_nsp_entity_id,
            lower(i."ID"::text),
            NULL::timestamptz
        FROM new_tbl AS i
        INNER JOIN __mj."NotetakerSession" AS ns
            ON ns."ID" = i."NotetakerSessionID"
        INNER JOIN __mj."Transcript" AS t
            ON t."ID" = ns."TranscriptID"
        WHERE ns."TranscriptID" IS NOT NULL
          AND ns."OwnerUserID" = t."OwnerUserID"
          AND t."VisibilityScope" IN ('Participants', 'Shared')
          AND i."CanRead"
          AND i."UserID" IS NOT NULL;
    END IF;

    RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS "trgNotetakerSessionParticipant_ProjectRecordAccessGrant" ON __mj."NotetakerSessionParticipant";
DROP TRIGGER IF EXISTS "trgNotetakerSessionParticipant_ProjectRecordAccessGrant_ins" ON __mj."NotetakerSessionParticipant";
DROP TRIGGER IF EXISTS "trgNotetakerSessionParticipant_ProjectRecordAccessGrant_upd" ON __mj."NotetakerSessionParticipant";
DROP TRIGGER IF EXISTS "trgNotetakerSessionParticipant_ProjectRecordAccessGrant_del" ON __mj."NotetakerSessionParticipant";

CREATE TRIGGER "trgNotetakerSessionParticipant_ProjectRecordAccessGrant_ins"
AFTER INSERT ON __mj."NotetakerSessionParticipant"
REFERENCING NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgNotetakerSessionParticipant_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgNotetakerSessionParticipant_ProjectRecordAccessGrant_upd"
AFTER UPDATE ON __mj."NotetakerSessionParticipant"
REFERENCING OLD TABLE AS old_tbl NEW TABLE AS new_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgNotetakerSessionParticipant_ProjectRecordAccessGrant_func"();

CREATE TRIGGER "trgNotetakerSessionParticipant_ProjectRecordAccessGrant_del"
AFTER DELETE ON __mj."NotetakerSessionParticipant"
REFERENCING OLD TABLE AS old_tbl
FOR EACH STATEMENT
EXECUTE FUNCTION __mj."trgNotetakerSessionParticipant_ProjectRecordAccessGrant_func"();

-- Lock down SECURITY DEFINER trigger functions and bind ownership to mj_rls_bypass
REVOKE ALL ON FUNCTION __mj."trgCollectionArtifact_SyncArtifactID_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgArtifactVersion_SyncCollectionArtifactID_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgProject_ProjectRecordAccessGrant_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgResourcePermission_ProjectRecordAccessGrant_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgResourceType_ProjectRecordAccessGrant_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgConversation_ProjectRecordAccessGrant_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgAgentChannelParticipant_ProjectRecordAccessGrant_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgArtifactPermission_ProjectRecordAccessGrant_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgArtifact_ProjectRecordAccessGrant_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgArtifact_MaintainHierarchyClosure_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgTranscript_ProjectRecordAccessGrant_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgNotetakerSession_ProjectRecordAccessGrant_func"() FROM PUBLIC;
REVOKE ALL ON FUNCTION __mj."trgNotetakerSessionParticipant_ProjectRecordAccessGrant_func"() FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass')
       AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER') THEN
        ALTER FUNCTION __mj."trgCollectionArtifact_SyncArtifactID_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgArtifactVersion_SyncCollectionArtifactID_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgProject_ProjectRecordAccessGrant_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgResourcePermission_ProjectRecordAccessGrant_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgResourceType_ProjectRecordAccessGrant_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgConversation_ProjectRecordAccessGrant_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgAgentChannelParticipant_ProjectRecordAccessGrant_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgArtifactPermission_ProjectRecordAccessGrant_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgArtifact_ProjectRecordAccessGrant_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgArtifact_MaintainHierarchyClosure_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgTranscript_ProjectRecordAccessGrant_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgNotetakerSession_ProjectRecordAccessGrant_func"() OWNER TO mj_rls_bypass;
        ALTER FUNCTION __mj."trgNotetakerSessionParticipant_ProjectRecordAccessGrant_func"() OWNER TO mj_rls_bypass;
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 15. Atomic Backfill of Artifact Closure & Core Grant Sources + Model Flips
-- -----------------------------------------------------------------------------

-- 15a. Reconcile MJ: Artifacts [Containment] closure
DO $$
DECLARE
    v_violations INT;
BEGIN
    CREATE TEMP TABLE _mj_art_walk ON COMMIT DROP AS
    WITH RECURSIVE "ArtWalk" AS (
        SELECT
            a."ID" AS "AncestorUUID",
            a."ID" AS "DescendantUUID",
            0 AS "Depth",
            (a."DelegateEntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid
             AND a."DelegateRecordUUID" = a."ID") AS "IsCycle"
        FROM __mj."Artifact" AS a
        UNION ALL
        SELECT
            w."AncestorUUID",
            c."ID" AS "DescendantUUID",
            w."Depth" + 1,
            (c."ID" = w."AncestorUUID") AS "IsCycle"
        FROM "ArtWalk" AS w
        INNER JOIN __mj."Artifact" AS c
            ON c."DelegateEntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid
           AND c."DelegateRecordUUID" IS NOT NULL
           AND c."DelegateRecordUUID" = w."DescendantUUID"
        WHERE w."Depth" < 33 AND NOT COALESCE(w."IsCycle", FALSE)
    )
    SELECT "AncestorUUID", "DescendantUUID", "Depth", COALESCE("IsCycle", FALSE) AS "IsCycle"
    FROM "ArtWalk";

    SELECT COUNT(*) INTO v_violations
    FROM _mj_art_walk
    WHERE "IsCycle" OR "Depth" > 32;

    IF v_violations > 0 THEN
        RAISE EXCEPTION 'Hierarchy integrity violation in MJ: Artifacts (DelegateRecordUUID) backfill: cycle or depth > 32 detected (% edge(s)).', v_violations
            USING ERRCODE = 'check_violation';
    END IF;

    DELETE FROM __mj."RecordHierarchyClosure" AS rhc
    WHERE rhc."EntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid
      AND rhc."InheritanceScope" = 'Containment';

    INSERT INTO __mj."RecordHierarchyClosure"
        ("EntityID", "AncestorUUID", "DescendantUUID", "AncestorKey", "DescendantKey", "Depth", "InheritanceScope")
    SELECT
        'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid,
        w."AncestorUUID",
        w."DescendantUUID",
        lower(w."AncestorUUID"::text),
        lower(w."DescendantUUID"::text),
        w."Depth",
        'Containment'
    FROM _mj_art_walk AS w
    WHERE NOT w."IsCycle" AND w."Depth" <= 32;

    DROP TABLE IF EXISTS _mj_art_walk;
END $$;

-- 15b. Clean & backfill updated/new Core grant sources
DO $$
DECLARE
    v_tr_entity_id UUID := (SELECT e."ID" FROM __mj."Entity" AS e WHERE e."Name" = 'MJ: Transcripts' LIMIT 1);
    v_ns_entity_id UUID := (SELECT e."ID" FROM __mj."Entity" AS e WHERE e."Name" = 'MJ: Notetaker Sessions' LIMIT 1);
    v_nsp_entity_id UUID := (SELECT e."ID" FROM __mj."Entity" AS e WHERE e."Name" = 'MJ: Notetaker Session Participants' LIMIT 1);
    v_now_utc TIMESTAMPTZ := clock_timestamp();
BEGIN
    DELETE FROM __mj."RecordAccessGrant"
    WHERE ("SourceEntityID" = '201852E1-4587-EF11-8473-6045BDF077EE'::uuid AND "SourceKind" = 'ResourcePermission')
       OR ("SourceEntityID" = '19846E1A-FD8E-405F-A0FA-42A7AA44758D'::uuid AND "SourceKind" = 'ArtifactPermission')
       OR ("SourceEntityID" = 'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'::uuid AND "SourceKind" = 'Owner')
       OR ("SourceEntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6'::uuid AND "SourceKind" = 'Owner')
       OR ("SourceEntityID" = 'D4B4E749-81D8-4341-AE73-19B866CC20E6'::uuid AND "SourceKind" = 'Team')
       OR ("SourceEntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid AND "SourceKind" = 'Owner')
       OR (v_tr_entity_id IS NOT NULL AND "SourceEntityID" = v_tr_entity_id AND "SourceKind" = 'Owner')
       OR (v_ns_entity_id IS NOT NULL AND "SourceEntityID" = v_ns_entity_id AND "SourceKind" = 'Owner')
       OR (v_nsp_entity_id IS NOT NULL AND "SourceEntityID" = v_nsp_entity_id AND "SourceKind" = 'Team');

    -- Source: ResourcePermission (with Slice 4 Conversation/Transcript/Notetaker guards)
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
        (rp."PermissionLevel" IN ('Edit', 'Owner')
            AND rt."EntityID" IS DISTINCT FROM v_tr_entity_id
            AND rt."EntityID" IS DISTINCT FROM v_ns_entity_id),
        (rp."PermissionLevel" = 'Owner'
            AND rt."EntityID" IS DISTINCT FROM v_tr_entity_id
            AND rt."EntityID" IS DISTINCT FROM v_ns_entity_id),
        (rp."PermissionLevel" = 'Owner'
            AND rt."EntityID" IS DISTINCT FROM v_tr_entity_id
            AND rt."EntityID" IS DISTINCT FROM v_ns_entity_id),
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
      AND (rp."StartSharingAt" IS NULL OR rp."StartSharingAt" <= v_now_utc)
      AND (
          rt."EntityID" <> '13248F34-2837-EF11-86D4-6045BDEE16E6'::uuid
          OR EXISTS (
              SELECT 1
              FROM __mj."Conversation" AS c
              WHERE c."ID" = parsed.record_uuid
                AND c."__mj_DeletedAt" IS NULL
                AND c."TypeID" IS DISTINCT FROM '09E7A069-DB29-4329-BB29-4DF8CB998D94'::uuid
                AND (c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL)
          )
      )
      AND (
          v_tr_entity_id IS NULL
          OR rt."EntityID" <> v_tr_entity_id
          OR EXISTS (
              SELECT 1
              FROM __mj."Transcript" AS t
              WHERE t."ID" = parsed.record_uuid
                AND t."VisibilityScope" = 'Shared'
          )
      )
      AND (
          v_ns_entity_id IS NULL
          OR rt."EntityID" <> v_ns_entity_id
          OR EXISTS (
              SELECT 1
              FROM __mj."NotetakerSession" AS ns
              WHERE ns."ID" = parsed.record_uuid
                AND ns."VisibilityScope" = 'Shared'
          )
      );

    -- Source: ArtifactPermission (with Slice 4 delegation clamp & Shared NotetakerSession guard)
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
        TRUE,
        CASE WHEN a."DelegateEntityID" IS NOT NULL AND a."DelegateRecordID" IS NOT NULL THEN FALSE ELSE ap."CanEdit" END,
        CASE WHEN a."DelegateEntityID" IS NOT NULL AND a."DelegateRecordID" IS NOT NULL THEN FALSE ELSE ap."CanDelete" END,
        CASE WHEN a."DelegateEntityID" IS NOT NULL AND a."DelegateRecordID" IS NOT NULL THEN FALSE ELSE ap."CanShare" END,
        0,
        FALSE,
        TRUE,
        'ArtifactPermission',
        '19846E1A-FD8E-405F-A0FA-42A7AA44758D'::uuid,
        lower(ap."ID"::text),
        NULL::timestamptz
    FROM __mj."ArtifactPermission" AS ap
    INNER JOIN __mj."Artifact" AS a
        ON a."ID" = ap."ArtifactID"
    WHERE (ap."CanRead" OR ap."CanEdit" OR ap."CanDelete" OR ap."CanShare")
      AND (
          (a."DelegateEntityID" IS NULL OR a."DelegateRecordID" IS NULL)
          OR (
              v_ns_entity_id IS NOT NULL
              AND a."DelegateEntityID" = v_ns_entity_id
              AND EXISTS (
                  SELECT 1
                  FROM __mj."NotetakerSession" AS ns
                  WHERE ns."ID" = a."DelegateRecordUUID"
                    AND ns."VisibilityScope" = 'Shared'
              )
          )
      );

    -- Source: ProjectOwner
    INSERT INTO __mj."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'::uuid,
        p."ID",
        lower(p."ID"::text),
        CASE WHEN p."OwnerUserID" IS NULL THEN 'Everyone' ELSE 'User' END,
        p."OwnerUserID",
        TRUE,
        (p."OwnerUserID" IS NOT NULL),
        (p."OwnerUserID" IS NOT NULL),
        (p."OwnerUserID" IS NOT NULL),
        CASE WHEN p."OwnerUserID" IS NULL THEN 3 ELSE 0 END,
        FALSE,
        TRUE,
        'Owner',
        'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'::uuid,
        lower(p."ID"::text),
        NULL::timestamptz
    FROM __mj."Project" AS p;

    -- Source: ConversationOwner
    INSERT INTO __mj."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        '13248F34-2837-EF11-86D4-6045BDEE16E6'::uuid,
        c."ID",
        lower(c."ID"::text),
        'User',
        c."UserID",
        TRUE,
        TRUE,
        TRUE,
        TRUE,
        0,
        FALSE,
        TRUE,
        'Owner',
        '13248F34-2837-EF11-86D4-6045BDEE16E6'::uuid,
        lower(c."ID"::text),
        NULL::timestamptz
    FROM __mj."Conversation" AS c
    WHERE c."__mj_DeletedAt" IS NULL
      AND (c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL)
      AND c."UserID" IS NOT NULL;

    -- Source: AgentChannelParticipant
    INSERT INTO __mj."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        '13248F34-2837-EF11-86D4-6045BDEE16E6'::uuid,
        acp."AgentChannelID",
        lower(acp."AgentChannelID"::text),
        'User',
        acp."UserID",
        TRUE,
        TRUE,
        FALSE,
        FALSE,
        1,
        FALSE,
        TRUE,
        'Team',
        'D4B4E749-81D8-4341-AE73-19B866CC20E6'::uuid,
        lower(acp."ID"::text),
        NULL::timestamptz
    FROM __mj."AgentChannelParticipant" AS acp
    INNER JOIN __mj."Conversation" AS c
        ON c."ID" = acp."AgentChannelID"
    WHERE c."__mj_DeletedAt" IS NULL
      AND c."TypeID" = '09E7A069-DB29-4329-BB29-4DF8CB998D94'::uuid
      AND (c."AnchorType" IS NULL OR c."LinkedEntityID" IS NULL OR c."LinkedRecordID" IS NULL)
      AND acp."UserID" IS NOT NULL;

    -- Source: ArtifactOwner
    INSERT INTO __mj."RecordAccessGrant"
        ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
         "CanRead", "CanUpdate", "CanDelete", "CanShare",
         "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
         "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
    SELECT
        'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid,
        a."ID",
        lower(a."ID"::text),
        'User',
        a."UserID",
        TRUE,
        (a."DelegateEntityID" IS NULL OR a."DelegateRecordID" IS NULL),
        (a."DelegateEntityID" IS NULL OR a."DelegateRecordID" IS NULL),
        (a."DelegateEntityID" IS NULL OR a."DelegateRecordID" IS NULL),
        0,
        FALSE,
        TRUE,
        'Owner',
        'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid,
        lower(a."ID"::text),
        NULL::timestamptz
    FROM __mj."Artifact" AS a
    WHERE a."UserID" IS NOT NULL
      AND (
          (a."DelegateEntityID" IS NULL OR a."DelegateRecordID" IS NULL)
          OR (
              v_ns_entity_id IS NOT NULL
              AND a."DelegateEntityID" = v_ns_entity_id
              AND EXISTS (
                  SELECT 1
                  FROM __mj."NotetakerSession" AS ns
                  WHERE ns."ID" = a."DelegateRecordUUID"
                    AND ns."VisibilityScope" = 'Shared'
              )
          )
      );

    -- Source: TranscriptOwner
    IF v_tr_entity_id IS NOT NULL THEN
        INSERT INTO __mj."RecordAccessGrant"
            ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
             "CanRead", "CanUpdate", "CanDelete", "CanShare",
             "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
             "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
        SELECT
            v_tr_entity_id,
            t."ID",
            lower(t."ID"::text),
            'User',
            t."OwnerUserID",
            TRUE,
            TRUE,
            TRUE,
            TRUE,
            0,
            FALSE,
            TRUE,
            'Owner',
            v_tr_entity_id,
            lower(t."ID"::text),
            NULL::timestamptz
        FROM __mj."Transcript" AS t
        WHERE t."OwnerUserID" IS NOT NULL;
    END IF;

    -- Source: NotetakerSessionOwner
    IF v_ns_entity_id IS NOT NULL THEN
        INSERT INTO __mj."RecordAccessGrant"
            ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
             "CanRead", "CanUpdate", "CanDelete", "CanShare",
             "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
             "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
        SELECT
            v_ns_entity_id,
            ns."ID",
            lower(ns."ID"::text),
            'User',
            ns."OwnerUserID",
            TRUE,
            TRUE,
            TRUE,
            TRUE,
            0,
            FALSE,
            TRUE,
            'Owner',
            v_ns_entity_id,
            lower(ns."ID"::text),
            NULL::timestamptz
        FROM __mj."NotetakerSession" AS ns
        WHERE ns."OwnerUserID" IS NOT NULL;
    END IF;

    -- Source: TranscriptParticipant & NotetakerSessionParticipant
    IF v_nsp_entity_id IS NOT NULL THEN
        IF v_tr_entity_id IS NOT NULL THEN
            INSERT INTO __mj."RecordAccessGrant"
                ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
                 "CanRead", "CanUpdate", "CanDelete", "CanShare",
                 "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
                 "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
            SELECT
                v_tr_entity_id,
                ns."TranscriptID",
                lower(ns."TranscriptID"::text),
                'User',
                nsp."UserID",
                TRUE,
                FALSE,
                FALSE,
                FALSE,
                1,
                FALSE,
                TRUE,
                'Team',
                v_nsp_entity_id,
                lower(nsp."ID"::text),
                NULL::timestamptz
            FROM __mj."NotetakerSessionParticipant" AS nsp
            INNER JOIN __mj."NotetakerSession" AS ns
                ON ns."ID" = nsp."NotetakerSessionID"
            INNER JOIN __mj."Transcript" AS t
                ON t."ID" = ns."TranscriptID"
            WHERE ns."TranscriptID" IS NOT NULL
              AND ns."OwnerUserID" = t."OwnerUserID"
              AND t."VisibilityScope" IN ('Participants', 'Shared')
              AND nsp."CanRead"
              AND nsp."UserID" IS NOT NULL;
        END IF;

        IF v_ns_entity_id IS NOT NULL THEN
            INSERT INTO __mj."RecordAccessGrant"
                ("EntityID", "RecordUUID", "RecordKey", "PrincipalType", "PrincipalID",
                 "CanRead", "CanUpdate", "CanDelete", "CanShare",
                 "MaxVisibilityTier", "InheritUpHierarchy", "PropagatesToLinked",
                 "SourceKind", "SourceEntityID", "SourceRecordKey", "ExpiresAt")
            SELECT
                v_ns_entity_id,
                nsp."NotetakerSessionID",
                lower(nsp."NotetakerSessionID"::text),
                'User',
                nsp."UserID",
                TRUE,
                FALSE,
                FALSE,
                FALSE,
                1,
                FALSE,
                TRUE,
                'Team',
                v_nsp_entity_id,
                lower(nsp."ID"::text),
                NULL::timestamptz
            FROM __mj."NotetakerSessionParticipant" AS nsp
            INNER JOIN __mj."NotetakerSession" AS ns
                ON ns."ID" = nsp."NotetakerSessionID"
            WHERE ns."VisibilityScope" IN ('Participants', 'Shared')
              AND nsp."CanRead"
              AND nsp."UserID" IS NOT NULL;
        END IF;
    END IF;
END $$;

-- 15c. Atomic Entity flips (RecordGrant + HasContainmentClosure + child LegacyRowFilter)
UPDATE __mj."Entity" SET "HasContainmentClosure" = TRUE
WHERE "ID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid;

UPDATE __mj."Entity" SET "RecordAccessModel" = 'RecordGrant'
WHERE "ID" IN (
    'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'::uuid, -- MJ: Projects
    '13248F34-2837-EF11-86D4-6045BDEE16E6'::uuid, -- MJ: Conversations
    'B46E1990-487D-45D6-B91E-A77D58ED0229'::uuid, -- MJ: Comments
    '02E26617-130C-4A5A-B4D2-76F06F01C6A1'::uuid, -- MJ: Field Suggestions
    'F48D2341-8667-40BB-BCA8-87D7F80E16CD'::uuid, -- MJ: Artifacts
    '29248F34-2837-EF11-86D4-6045BDEE16E6'::uuid  -- MJ: Files
)
   OR "Name" IN ('MJ: Transcripts', 'MJ: Notetaker Sessions');

UPDATE __mj."Entity" SET "RecordAccessModel" = 'LegacyRowFilter'
WHERE "Name" IN (
    'MJ: Artifact Versions',
    'MJ: Artifact Version Attributes',
    'MJ: Artifact Permissions',
    'MJ: Collection Permissions',
    'MJ: Collection Artifacts',
    'MJ: File Entity Record Links',
    'MJ: Record Artifacts'
);

-- NOTE (SQL Server vs PostgreSQL parity):
-- Section 16 of the SQL Server migration creates the SQL Server-specific
-- compile-barrier MSTVF `__mj.fn_mj_rls_user_effective_principals`
-- (WITH SCHEMABINDING + @out table variable). PostgreSQL already plans
-- `__mj."vwUserEffectivePrincipals"` as a fast InitPlan/HashJoin (<100ms)
-- and has no SCHEMABINDING/MSTVF construct, so no PG function is required.

-- -----------------------------------------------------------------------------
-- 16. CodeGen Metadata Sync (EntityField, EntityUniqueKey, EntityIndex, SubtypeSelector)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '07bcc1ac-5e15-404f-becf-75d8ca566d6a' OR ("EntityID" = 'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111' AND "Name" = 'ArtifactID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('07bcc1ac-5e15-404f-becf-75d8ca566d6a', 'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111' /* Entity: MJ: Collection Artifacts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111'), 'ArtifactID', 'Artifact ID', 'Denormalized parent Artifact.ID synchronized from ArtifactVersion.ArtifactID by database triggers to eliminate two-hop joins in Native RLS predicates on Artifact.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '20c01a00-cb6e-445a-b767-33aa48473641' OR ("EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND "Name" = 'LinkedRecordUUID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('20c01a00-cb6e-445a-b767-33aa48473641', '13248F34-2837-EF11-86D4-6045BDEE16E6' /* Entity: MJ: Conversations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6'), 'LinkedRecordUUID', 'Linked Record UUID', 'Persisted canonical UUID parsed from LinkedRecordID (supporting raw UUIDs and ID|<uuid> composite keys; NULL for non-UUID composite keys) for indexed polymorphic RecordAccessGrant joins.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, TRUE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b4e87df2-75e5-4f08-9e34-7a6390e75b26' OR ("EntityID" = '2B248F34-2837-EF11-86D4-6045BDEE16E6' AND "Name" = 'RecordUUID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b4e87df2-75e5-4f08-9e34-7a6390e75b26', '2B248F34-2837-EF11-86D4-6045BDEE16E6' /* Entity: MJ: File Entity Record Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2B248F34-2837-EF11-86D4-6045BDEE16E6'), 'RecordUUID', 'Record UUID', 'Persisted canonical UUID parsed from RecordID (supporting raw UUIDs and ID|<uuid> composite keys; NULL for non-UUID composite keys) for indexed polymorphic RecordAccessGrant joins.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, TRUE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9a4ca369-c8f9-4e1c-a8eb-cd35ca1631bd' OR ("EntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' AND "Name" = 'DelegateRecordUUID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9a4ca369-c8f9-4e1c-a8eb-cd35ca1631bd', 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' /* Entity: MJ: Artifacts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'), 'DelegateRecordUUID', 'Delegate Record UUID', 'Persisted canonical UUID parsed from DelegateRecordID (supporting raw UUIDs and ID|<uuid> composite keys; NULL for non-UUID composite keys) for indexed polymorphic RecordAccessGrant and containment closure joins.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, TRUE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '26044d66-131a-4b66-ad79-057976971027' OR ("EntityID" = 'E70CB104-6DDB-4590-938B-988D5ECCBA80' AND "Name" = 'RecordUUID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('26044d66-131a-4b66-ad79-057976971027', 'E70CB104-6DDB-4590-938B-988D5ECCBA80' /* Entity: MJ: Record Artifacts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E70CB104-6DDB-4590-938B-988D5ECCBA80'), 'RecordUUID', 'Record UUID', 'Persisted canonical UUID parsed from RecordID (supporting raw UUIDs and ID|<uuid> composite keys; NULL for non-UUID composite keys) for indexed polymorphic RecordAccessGrant joins.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, TRUE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9ac5166a-0647-4827-a456-95dcc5767b08' OR ("EntityID" = '1615C276-3021-4A0B-B2E8-0121273577E8' AND "Name" = 'LinkedRecordUUID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9ac5166a-0647-4827-a456-95dcc5767b08', '1615C276-3021-4A0B-B2E8-0121273577E8' /* Entity: MJ: Agent Channels */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1615C276-3021-4A0B-B2E8-0121273577E8'), 'LinkedRecordUUID', 'Linked Record UUID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c969fb8d-c4dd-46e0-abaa-a1c8571b423f' OR ("EntityID" = '02E26617-130C-4A5A-B4D2-76F06F01C6A1' AND "Name" = 'LinkedRecordUUID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c969fb8d-c4dd-46e0-abaa-a1c8571b423f', '02E26617-130C-4A5A-B4D2-76F06F01C6A1' /* Entity: MJ: Field Suggestions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '02E26617-130C-4A5A-B4D2-76F06F01C6A1'), 'LinkedRecordUUID', 'Linked Record UUID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'df95a0b4-db60-4ebd-8d08-aaa6f7b238cc' OR ("EntityID" = 'B46E1990-487D-45D6-B91E-A77D58ED0229' AND "Name" = 'LinkedRecordUUID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('df95a0b4-db60-4ebd-8d08-aaa6f7b238cc', 'B46E1990-487D-45D6-B91E-A77D58ED0229' /* Entity: MJ: Comments */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B46E1990-487D-45D6-B91E-A77D58ED0229'), 'LinkedRecordUUID', 'Linked Record UUID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync entity unique keys (1 added, 0 updated, 0 removed) */
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
SELECT
  '5fb9d363-bbcd-4201-946a-fe5d5778f72c',
  'B37E9516-3933-4B91-899B-9B192F025C71',
  'UQ_UserConnectedAccount_ID_UserID',
  'ID,UserID',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityUniqueKey" AS "existing"
    WHERE
      "existing"."EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'
      AND "existing"."Name" = 'UQ_UserConnectedAccount_ID_UserID'
  );

/* SQL text to sync entity indexes */
INSERT INTO __mj."EntityIndex" (
  "ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description"
)
SELECT
  '758eff7c-a3b6-43a4-a2cf-662b2eb8c07b',
  '13248F34-2837-EF11-86D4-6045BDEE16E6',
  'IDX_RLS_Conversation_UserID_CreatedAt_Active',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  '([__mj_DeletedAt] IS NULL)',
  FALSE,
  'Database',
  'Active',
  NULL
WHERE NOT EXISTS (
  SELECT 1 FROM __mj."EntityIndex" AS "existing"
  WHERE "existing"."EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6'
    AND "existing"."Name" = 'IDX_RLS_Conversation_UserID_CreatedAt_Active'
);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT 'f4f9e912-0c13-41bb-b4bc-b6ddfb26e8b5', "ei"."ID", '104E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND "ei"."Name" = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 1);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT 'fd43a4c2-4d12-4971-adb9-410d12fddf6e', "ei"."ID", '6B5817F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 2, 'Key', 'DESC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND "ei"."Name" = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 2);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT '31237fc0-ce91-4aa1-a4bd-9aeb4e111d82', "ei"."ID", '144E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 3, 'Include', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND "ei"."Name" = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 3);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT '5ff8333e-8252-47b7-b741-39ae6f15429e', "ei"."ID", '8E462B25-1DAD-4D39-A450-7CCEA688C75D', NULL, 4, 'Include', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND "ei"."Name" = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 4);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT '0b5de8d3-322f-4a9c-87a8-b0516c102e9a', "ei"."ID", '814E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 5, 'Include', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND "ei"."Name" = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 5);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT '565b0669-13e1-43fe-892d-92e676efcd90', "ei"."ID", '824E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 6, 'Include', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND "ei"."Name" = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 6);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT '0c2d526b-8d9a-4638-a42c-fb5c0bb26b60', "ei"."ID", '34120559-280E-43A9-9BD5-63959C192B31', NULL, 7, 'Include', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND "ei"."Name" = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 7);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT 'f9fbb6fb-d703-4153-bc77-a2f5918c78a7', "ei"."ID", '687A3541-1F8B-409F-A3A7-FD97098BDA03', NULL, 8, 'Include', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND "ei"."Name" = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 8);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT '6db3a973-7c56-43ce-9f9d-2c7198940faa', "ei"."ID", 'EB07B3D0-FF8B-43AD-A612-01340C796652', NULL, 9, 'Include', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND "ei"."Name" = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 9);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT 'b6e4da2b-8bd4-49a2-9ecc-407b537fe568', "ei"."ID", '83E9FBC5-ED0F-4F37-BF90-29DD94CDED94', NULL, 10, 'Include', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND "ei"."Name" = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 10);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT '1d0d4994-2ea1-4de3-a549-f54589ca9783', "ei"."ID", '114E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 11, 'Include', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND "ei"."Name" = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 11);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT 'dbf64507-1414-4873-9c0f-b6c43cdbf03b', "ei"."ID", '81A5FA9C-2305-4DFA-BD47-E8B3C4970368', NULL, 12, 'Include', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND "ei"."Name" = 'IDX_RLS_Conversation_UserID_CreatedAt_Active' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 12);

INSERT INTO __mj."EntityIndex" (
  "ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description"
)
SELECT
  'a9dd769d-2b02-4daa-b78a-e808f6b7c323',
  '13248F34-2837-EF11-86D4-6045BDEE16E6',
  'IX_Conversation_LinkedEntityID_LinkedRecordUUID',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  '("LinkedEntityID" IS NOT NULL)',
  FALSE,
  'Database',
  'Active',
  NULL
WHERE NOT EXISTS (
  SELECT 1 FROM __mj."EntityIndex" AS "existing"
  WHERE "existing"."EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6'
    AND "existing"."Name" = 'IX_Conversation_LinkedEntityID_LinkedRecordUUID'
);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT '0fbc3f0c-bf52-4256-977d-4006c3d2874f', "ei"."ID", '814E17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND "ei"."Name" = 'IX_Conversation_LinkedEntityID_LinkedRecordUUID' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 1);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT '332c3a6f-5386-45f9-9d59-0c1f88eadf8c', "ei"."ID", '20C01A00-CB6E-445A-B767-33AA48473641', NULL, 2, 'Key', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = '13248F34-2837-EF11-86D4-6045BDEE16E6' AND "ei"."Name" = 'IX_Conversation_LinkedEntityID_LinkedRecordUUID' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 2);

INSERT INTO __mj."EntityIndex" (
  "ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description"
)
SELECT
  'b93a1b65-f877-45dc-8352-ba76eb88d3a8',
  '2B248F34-2837-EF11-86D4-6045BDEE16E6',
  'IX_FileEntityRecordLink_EntityID_RecordUUID',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'Database',
  'Active',
  NULL
WHERE NOT EXISTS (
  SELECT 1 FROM __mj."EntityIndex" AS "existing"
  WHERE "existing"."EntityID" = '2B248F34-2837-EF11-86D4-6045BDEE16E6'
    AND "existing"."Name" = 'IX_FileEntityRecordLink_EntityID_RecordUUID'
);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT '71653931-944e-45f8-91da-781774191345', "ei"."ID", '1F4417F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = '2B248F34-2837-EF11-86D4-6045BDEE16E6' AND "ei"."Name" = 'IX_FileEntityRecordLink_EntityID_RecordUUID' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 1);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT 'ced64e19-9147-4b57-97e1-93d422d446bf', "ei"."ID", 'B4E87DF2-75E5-4F08-9E34-7A6390E75B26', NULL, 2, 'Key', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = '2B248F34-2837-EF11-86D4-6045BDEE16E6' AND "ei"."Name" = 'IX_FileEntityRecordLink_EntityID_RecordUUID' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 2);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT '426d6b0f-daf3-46ed-8449-e52a328b6050', "ei"."ID", '1E4417F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 3, 'Include', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = '2B248F34-2837-EF11-86D4-6045BDEE16E6' AND "ei"."Name" = 'IX_FileEntityRecordLink_EntityID_RecordUUID' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 3);

INSERT INTO __mj."EntityIndex" (
  "ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description"
)
SELECT
  'f8b4d690-4a6e-45df-b261-8517d7c03cc3',
  'B37E9516-3933-4B91-899B-9B192F025C71',
  'UQ_UserConnectedAccount_ID_UserID',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'Database',
  'Active',
  NULL
WHERE NOT EXISTS (
  SELECT 1 FROM __mj."EntityIndex" AS "existing"
  WHERE "existing"."EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'
    AND "existing"."Name" = 'UQ_UserConnectedAccount_ID_UserID'
);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT 'd3528289-2c03-4d63-ae2a-3a1e7339dd4a', "ei"."ID", '457E1569-FAB4-4FBB-8DC2-80F2827FBD6B', NULL, 1, 'Key', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "ei"."Name" = 'UQ_UserConnectedAccount_ID_UserID' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 1);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT '1cf0500c-1f63-44cd-aabd-d51859025848', "ei"."ID", '27AA51BB-1C72-49D2-B989-A33D8494598D', NULL, 2, 'Key', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "ei"."Name" = 'UQ_UserConnectedAccount_ID_UserID' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 2);

INSERT INTO __mj."EntityIndex" (
  "ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description"
)
SELECT
  'd2c894af-e750-48e7-91eb-418d846c5a93',
  'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111',
  'IX_CollectionArtifact_ArtifactID_CollectionID',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'Database',
  'Active',
  NULL
WHERE NOT EXISTS (
  SELECT 1 FROM __mj."EntityIndex" AS "existing"
  WHERE "existing"."EntityID" = 'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111'
    AND "existing"."Name" = 'IX_CollectionArtifact_ArtifactID_CollectionID'
);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT 'ebcad582-03bf-4343-beb7-54e5ec123513', "ei"."ID", '07BCC1AC-5E15-404F-BECF-75D8CA566D6A', NULL, 1, 'Key', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = 'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111' AND "ei"."Name" = 'IX_CollectionArtifact_ArtifactID_CollectionID' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 1);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT '6ab94973-5c56-42c8-a821-c626b1281e67', "ei"."ID", '404DFDE1-20F7-4239-AE42-475923BB5937', NULL, 2, 'Key', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = 'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111' AND "ei"."Name" = 'IX_CollectionArtifact_ArtifactID_CollectionID' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 2);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT 'ed206923-2a14-4cbf-b303-eeaae30f743c', "ei"."ID", 'E2D30555-1CE6-46B8-83E0-11F9D910A5E2', NULL, 3, 'Include', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = 'C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111' AND "ei"."Name" = 'IX_CollectionArtifact_ArtifactID_CollectionID' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 3);

INSERT INTO __mj."EntityIndex" (
  "ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description"
)
SELECT
  '8dd517f1-146d-481d-9279-6d736c7e8f8a',
  'E70CB104-6DDB-4590-938B-988D5ECCBA80',
  'IX_RecordArtifact_EntityID_RecordUUID',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'Database',
  'Active',
  NULL
WHERE NOT EXISTS (
  SELECT 1 FROM __mj."EntityIndex" AS "existing"
  WHERE "existing"."EntityID" = 'E70CB104-6DDB-4590-938B-988D5ECCBA80'
    AND "existing"."Name" = 'IX_RecordArtifact_EntityID_RecordUUID'
);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT '8eb477b0-8d25-4592-9324-f1b59bad3f97', "ei"."ID", '349AC6BB-C74B-4F7E-AD6F-FE31E3812D61', NULL, 1, 'Key', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = 'E70CB104-6DDB-4590-938B-988D5ECCBA80' AND "ei"."Name" = 'IX_RecordArtifact_EntityID_RecordUUID' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 1);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT '04d89a2a-d6b0-496c-986d-2fb7e102f15d', "ei"."ID", '26044D66-131A-4B66-AD79-057976971027', NULL, 2, 'Key', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = 'E70CB104-6DDB-4590-938B-988D5ECCBA80' AND "ei"."Name" = 'IX_RecordArtifact_EntityID_RecordUUID' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 2);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT '199e4e7a-5b51-487b-a867-58ee552aaf02', "ei"."ID", '13E09997-AE2F-4678-B659-B02688BCC650', NULL, 3, 'Include', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = 'E70CB104-6DDB-4590-938B-988D5ECCBA80' AND "ei"."Name" = 'IX_RecordArtifact_EntityID_RecordUUID' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 3);

INSERT INTO __mj."EntityIndex" (
  "ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description"
)
SELECT
  'e288317b-68e8-4966-b9c6-d60601d09fce',
  'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
  'IX_Artifact_DelegateEntityID_DelegateRecordUUID',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  '("DelegateEntityID" IS NOT NULL)',
  FALSE,
  'Database',
  'Active',
  NULL
WHERE NOT EXISTS (
  SELECT 1 FROM __mj."EntityIndex" AS "existing"
  WHERE "existing"."EntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD'
    AND "existing"."Name" = 'IX_Artifact_DelegateEntityID_DelegateRecordUUID'
);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT '2898f21b-5c82-410d-b8f8-204f5eea819a', "ei"."ID", '1E659159-B093-4F1F-AEDC-51785178F448', NULL, 1, 'Key', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' AND "ei"."Name" = 'IX_Artifact_DelegateEntityID_DelegateRecordUUID' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 1);

INSERT INTO __mj."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection")
SELECT 'd820b742-ec88-448e-ae59-3de45580126e', "ei"."ID", '9A4CA369-C8F9-4E1C-A8EB-CD35CA1631BD', NULL, 2, 'Key', 'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE "ei"."EntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' AND "ei"."Name" = 'IX_Artifact_DelegateEntityID_DelegateRecordUUID' AND "ei"."Status" = 'Active'
  AND NOT EXISTS (SELECT 1 FROM __mj."EntityIndexField" AS "ef" WHERE "ef"."EntityIndexID" = "ei"."ID" AND "ef"."Sequence" = 2);

/* Update attributes on "MJ: Conversations" and "MJ: Comments" from additionalSchemaInfo */
UPDATE __mj."Entity"
   SET "__mj_UpdatedAt" = NOW(),
       "SubtypeSelector" = '{"Path": "TypeID.ExtensionEntity", "UseForLoadedRecords": true, "AutoEnsureOnSave": true, "Driver": {"Path": "TypeID.DriverClass", "BaseClass": "ConversationTypeDriver"}}'
 WHERE "ID" = '13248F34-2837-EF11-86D4-6045BDEE16E6';

UPDATE __mj."Entity"
   SET "__mj_UpdatedAt" = NOW(),
       "SubtypeSelector" = '{"Path": "CommentTypeID.ExtensionEntity", "UseForLoadedRecords": true, "AutoEnsureOnSave": true, "Driver": {"Path": "CommentTypeID.DriverClass", "BaseClass": "CommentTypeDriver"}, "UIDriver": {"Path": "CommentTypeID.UIDriverClass"}}'
 WHERE "ID" = 'B46E1990-487D-45D6-B91E-A77D58ED0229';

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Agent Channel Participants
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
          AND t.relname = 'AgentChannelParticipant'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AgentChannelID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_agent_channel_participant_agent_channel_id"
            ON "__mj"."AgentChannelParticipant" ("AgentChannelID");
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
          AND t.relname = 'AgentChannelParticipant'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_agent_channel_participant_user_id"
            ON "__mj"."AgentChannelParticipant" ("UserID");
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
          AND t.relname = 'AgentChannelParticipant'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AgentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_agent_channel_participant_agent_id"
            ON "__mj"."AgentChannelParticipant" ("AgentID");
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
          AND t.relname = 'AgentChannelParticipant'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'LastSeenDetailID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_agent_channel_participant_last_seen_detail_id"
            ON "__mj"."AgentChannelParticipant" ("LastSeenDetailID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Agent Channel Participants
-- Item: vwAgentChannelParticipants
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Agent Channel Participants
-----               SCHEMA:      __mj
-----               BASE TABLE:  AgentChannelParticipant
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAgentChannelParticipants"
AS
SELECT
    a.*,
    MJAgentChannel_AgentChannelID."Name" AS "AgentChannel",
    MJUser_UserID."Name" AS "User",
    MJAIAgent_AgentID."Name" AS "Agent",
    MJConversationDetail_LastSeenDetailID."ExternalID" AS "LastSeenDetail"
FROM
    "__mj"."AgentChannelParticipant" AS a
LEFT OUTER JOIN
    "__mj"."vwAgentChannels" AS MJAgentChannel_AgentChannelID
  ON
    "a"."AgentChannelID" = MJAgentChannel_AgentChannelID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_UserID
  ON
    "a"."UserID" = MJUser_UserID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgent" AS MJAIAgent_AgentID
  ON
    "a"."AgentID" = MJAIAgent_AgentID."ID"
LEFT OUTER JOIN
    "__mj"."ConversationDetail" AS MJConversationDetail_LastSeenDetailID
  ON
    "a"."LastSeenDetailID" = MJConversationDetail_LastSeenDetailID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwAgentChannelParticipants'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAgentChannelParticipants', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAgentChannelParticipants'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAgentChannelParticipants');
  END IF;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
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
    reloptions  TEXT[],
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
        AND tc.relname = 'vwAgentChannelParticipants'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, reloptions, depth)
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
      dc.reloptions,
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
                           AND tc.relname = 'vwAgentChannelParticipants'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwAgentChannelParticipants" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAgentChannelParticipants', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAgentChannelParticipants'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAgentChannelParticipants');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%_Unfiltered' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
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
GRANT SELECT ON "__mj"."vwAgentChannelParticipants" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwAgentChannelParticipants" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwAgentChannelParticipants" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Agent Channel Participants
-- Item: spCreateAgentChannelParticipant
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AgentChannelParticipant
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAgentChannelParticipant'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAgentChannelParticipant"(
    p_id UUID DEFAULT NULL,
    p_agentchannelid UUID DEFAULT NULL,
    p_userid UUID DEFAULT NULL,
    p_agentid UUID DEFAULT NULL,
    p_role varchar(20) DEFAULT NULL,
    p_lastseendetailid_clear boolean DEFAULT false,
    p_lastseendetailid UUID DEFAULT NULL,
    p_joinedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwAgentChannelParticipants" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."AgentChannelParticipant"
        (
            "ID",
            "AgentChannelID",
                "UserID",
                "AgentID",
                "Role",
                "LastSeenDetailID",
                "JoinedAt"
        )
    VALUES
        (
            v_new_id,
            p_agentchannelid,
                p_userid,
                p_agentid,
                COALESCE(p_role, 'Participant'),
                CASE WHEN p_lastseendetailid_clear = true THEN NULL ELSE COALESCE(p_lastseendetailid, NULL) END,
                COALESCE(p_joinedat, NOW() AT TIME ZONE 'UTC')
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwAgentChannelParticipants"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateAgentChannelParticipant" TO "cdp_UI";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateAgentChannelParticipant" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateAgentChannelParticipant" TO "cdp_Integration";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Agent Channel Participants
-- Item: spUpdateAgentChannelParticipant
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AgentChannelParticipant
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAgentChannelParticipant'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAgentChannelParticipant"(
    p_id UUID,
    p_agentchannelid UUID DEFAULT NULL,
    p_userid UUID DEFAULT NULL,
    p_agentid UUID DEFAULT NULL,
    p_role varchar(20) DEFAULT NULL,
    p_lastseendetailid_clear boolean DEFAULT false,
    p_lastseendetailid UUID DEFAULT NULL,
    p_joinedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwAgentChannelParticipants" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."AgentChannelParticipant"
    SET
        "AgentChannelID" = COALESCE(p_agentchannelid, "AgentChannelID"),
        "UserID" = COALESCE(p_userid, "UserID"),
        "AgentID" = COALESCE(p_agentid, "AgentID"),
        "Role" = COALESCE(p_role, "Role"),
        "LastSeenDetailID" = CASE WHEN p_lastseendetailid_clear = true THEN NULL ELSE COALESCE(p_lastseendetailid, "LastSeenDetailID") END,
        "JoinedAt" = COALESCE(p_joinedat, "JoinedAt"),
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
    SELECT * FROM "__mj"."vwAgentChannelParticipants"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAgentChannelParticipant" TO "cdp_UI";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAgentChannelParticipant" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAgentChannelParticipant" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AgentChannelParticipant table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_agent_channel_participant"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_agent_channel_participant" ON "__mj"."AgentChannelParticipant";

CREATE TRIGGER "trg_update_agent_channel_participant"
BEFORE UPDATE ON "__mj"."AgentChannelParticipant"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_agent_channel_participant"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Agent Channel Participants
-- Item: spDeleteAgentChannelParticipant
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AgentChannelParticipant
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAgentChannelParticipant'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAgentChannelParticipant"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."AgentChannelParticipant"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAgentChannelParticipant" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAgentChannelParticipant" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Agent Channels
-- Item: Index for Foreign Keys
-- ============================================================


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Agent Channels
-- Item: vwAgentChannels
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Agent Channels
-----               SCHEMA:      __mj
-----               BASE TABLE:  AgentChannel
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAgentChannels"
AS
SELECT
    a.*,
    __mj_isa_p1."UserID",
    __mj_isa_p1."ExternalID",
    __mj_isa_p1."Name",
    __mj_isa_p1."Description",
    __mj_isa_p1."IsArchived",
    __mj_isa_p1."LinkedEntityID",
    __mj_isa_p1."LinkedRecordID",
    __mj_isa_p1."DataContextID",
    __mj_isa_p1."Status",
    __mj_isa_p1."EnvironmentID",
    __mj_isa_p1."ProjectID",
    __mj_isa_p1."IsPinned",
    __mj_isa_p1."TestRunID",
    __mj_isa_p1."ApplicationScope",
    __mj_isa_p1."ApplicationID",
    __mj_isa_p1."DefaultAgentID",
    __mj_isa_p1."AdditionalData",
    __mj_isa_p1."RecordingFileID",
    __mj_isa_p1."EgressID",
    __mj_isa_p1."VisitorKey",
    __mj_isa_p1."LastConversationID",
    __mj_isa_p1."AnchorType",
    __mj_isa_p1."AnchorKey",
    __mj_isa_p1."AnchorMetadata",
    __mj_isa_p1."IsResolved",
    __mj_isa_p1."ResolvedByUserID",
    __mj_isa_p1."ResolvedAt",
    __mj_isa_p1."TypeID",
    __mj_isa_p1."ParentID",
    __mj_isa_p1."LinkedRecordUUID"
FROM
    "__mj"."AgentChannel" AS a
INNER JOIN
    "__mj"."Conversation" AS __mj_isa_p1
  ON
    "a"."ID" = __mj_isa_p1."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwAgentChannels'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAgentChannels', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAgentChannels'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAgentChannels');
  END IF;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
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
    reloptions  TEXT[],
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
        AND tc.relname = 'vwAgentChannels'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, reloptions, depth)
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
      dc.reloptions,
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
                           AND tc.relname = 'vwAgentChannels'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwAgentChannels" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAgentChannels', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAgentChannels'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAgentChannels');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%_Unfiltered' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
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
GRANT SELECT ON "__mj"."vwAgentChannels" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwAgentChannels" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwAgentChannels" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Agent Channels
-- Item: spCreateAgentChannel
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AgentChannel
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAgentChannel'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAgentChannel"(
    p_id UUID DEFAULT NULL,
    p_topic varchar(500) DEFAULT NULL,
    p_channelstatus varchar(30) DEFAULT NULL,
    p_replyby_clear boolean DEFAULT false,
    p_replyby TIMESTAMPTZ DEFAULT NULL,
    p_consecutiveagentturns int DEFAULT NULL,
    p_maxconsecutiveagentturns int DEFAULT NULL,
    p_lasthumanmessageat_clear boolean DEFAULT false,
    p_lasthumanmessageat TIMESTAMPTZ DEFAULT NULL,
    p_hourlywakecount int DEFAULT NULL,
    p_hourlywakewindowstart_clear boolean DEFAULT false,
    p_hourlywakewindowstart TIMESTAMPTZ DEFAULT NULL,
    p_maxhourlywakes int DEFAULT NULL
) RETURNS SETOF "__mj"."vwAgentChannels" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."AgentChannel"
        (
            "ID",
            "Topic",
                "ChannelStatus",
                "ReplyBy",
                "ConsecutiveAgentTurns",
                "MaxConsecutiveAgentTurns",
                "LastHumanMessageAt",
                "HourlyWakeCount",
                "HourlyWakeWindowStart",
                "MaxHourlyWakes"
        )
    VALUES
        (
            v_new_id,
            p_topic,
                COALESCE(p_channelstatus, 'Open'),
                CASE WHEN p_replyby_clear = true THEN NULL ELSE COALESCE(p_replyby, NULL) END,
                COALESCE(p_consecutiveagentturns, 0),
                COALESCE(p_maxconsecutiveagentturns, 10),
                CASE WHEN p_lasthumanmessageat_clear = true THEN NULL ELSE COALESCE(p_lasthumanmessageat, NULL) END,
                COALESCE(p_hourlywakecount, 0),
                CASE WHEN p_hourlywakewindowstart_clear = true THEN NULL ELSE COALESCE(p_hourlywakewindowstart, NULL) END,
                COALESCE(p_maxhourlywakes, 6)
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwAgentChannels"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateAgentChannel" TO "cdp_UI";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateAgentChannel" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateAgentChannel" TO "cdp_Integration";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Agent Channels
-- Item: spUpdateAgentChannel
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AgentChannel
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAgentChannel'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAgentChannel"(
    p_id UUID,
    p_topic varchar(500) DEFAULT NULL,
    p_channelstatus varchar(30) DEFAULT NULL,
    p_replyby_clear boolean DEFAULT false,
    p_replyby TIMESTAMPTZ DEFAULT NULL,
    p_consecutiveagentturns int DEFAULT NULL,
    p_maxconsecutiveagentturns int DEFAULT NULL,
    p_lasthumanmessageat_clear boolean DEFAULT false,
    p_lasthumanmessageat TIMESTAMPTZ DEFAULT NULL,
    p_hourlywakecount int DEFAULT NULL,
    p_hourlywakewindowstart_clear boolean DEFAULT false,
    p_hourlywakewindowstart TIMESTAMPTZ DEFAULT NULL,
    p_maxhourlywakes int DEFAULT NULL
) RETURNS SETOF "__mj"."vwAgentChannels" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."AgentChannel"
    SET
        "Topic" = COALESCE(p_topic, "Topic"),
        "ChannelStatus" = COALESCE(p_channelstatus, "ChannelStatus"),
        "ReplyBy" = CASE WHEN p_replyby_clear = true THEN NULL ELSE COALESCE(p_replyby, "ReplyBy") END,
        "ConsecutiveAgentTurns" = COALESCE(p_consecutiveagentturns, "ConsecutiveAgentTurns"),
        "MaxConsecutiveAgentTurns" = COALESCE(p_maxconsecutiveagentturns, "MaxConsecutiveAgentTurns"),
        "LastHumanMessageAt" = CASE WHEN p_lasthumanmessageat_clear = true THEN NULL ELSE COALESCE(p_lasthumanmessageat, "LastHumanMessageAt") END,
        "HourlyWakeCount" = COALESCE(p_hourlywakecount, "HourlyWakeCount"),
        "HourlyWakeWindowStart" = CASE WHEN p_hourlywakewindowstart_clear = true THEN NULL ELSE COALESCE(p_hourlywakewindowstart, "HourlyWakeWindowStart") END,
        "MaxHourlyWakes" = COALESCE(p_maxhourlywakes, "MaxHourlyWakes"),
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
    SELECT * FROM "__mj"."vwAgentChannels"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAgentChannel" TO "cdp_UI";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAgentChannel" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAgentChannel" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AgentChannel table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_agent_channel"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_agent_channel" ON "__mj"."AgentChannel";

CREATE TRIGGER "trg_update_agent_channel"
BEFORE UPDATE ON "__mj"."AgentChannel"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_agent_channel"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Agent Channels
-- Item: spDeleteAgentChannel
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AgentChannel
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAgentChannel'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAgentChannel"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."AgentChannel"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAgentChannel" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAgentChannel" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Artifacts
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
          AND t.relname = 'Artifact'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EnvironmentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_artifact_environment_id"
            ON "__mj"."Artifact" ("EnvironmentID");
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
          AND t.relname = 'Artifact'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_artifact_type_id"
            ON "__mj"."Artifact" ("TypeID");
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
          AND t.relname = 'Artifact'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_artifact_user_id"
            ON "__mj"."Artifact" ("UserID");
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
          AND t.relname = 'Artifact'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DelegateEntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_artifact_delegate_entity_id"
            ON "__mj"."Artifact" ("DelegateEntityID");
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
          AND t.relname = 'Artifact'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DelegateRecordID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_artifact_delegate_record_id"
            ON "__mj"."Artifact" ("DelegateRecordID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Artifacts
-- Item: vwArtifacts
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Artifacts
-----               SCHEMA:      __mj
-----               BASE TABLE:  Artifact
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwArtifacts"
AS
SELECT
    a.*,
    MJEnvironment_EnvironmentID."Name" AS "Environment",
    MJArtifactType_TypeID."Name" AS "Type",
    MJUser_UserID."Name" AS "User",
    MJEntity_DelegateEntityID."Name" AS "DelegateEntity"
FROM
    "__mj"."Artifact" AS a
LEFT OUTER JOIN
    "__mj"."Environment" AS MJEnvironment_EnvironmentID
  ON
    "a"."EnvironmentID" = MJEnvironment_EnvironmentID."ID"
LEFT OUTER JOIN
    "__mj"."ArtifactType" AS MJArtifactType_TypeID
  ON
    "a"."TypeID" = MJArtifactType_TypeID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_UserID
  ON
    "a"."UserID" = MJUser_UserID."ID"
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_DelegateEntityID
  ON
    "a"."DelegateEntityID" = MJEntity_DelegateEntityID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwArtifacts'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwArtifacts', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwArtifacts'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwArtifacts');
  END IF;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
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
    reloptions  TEXT[],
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
        AND tc.relname = 'vwArtifacts'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, reloptions, depth)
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
      dc.reloptions,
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
                           AND tc.relname = 'vwArtifacts'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwArtifacts" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwArtifacts', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwArtifacts'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwArtifacts');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%_Unfiltered' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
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
GRANT SELECT ON "__mj"."vwArtifacts" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwArtifacts" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwArtifacts" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Artifacts
-- Item: spCreateArtifact
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR Artifact
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateArtifact'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateArtifact"(
    p_id UUID DEFAULT NULL,
    p_environmentid UUID DEFAULT NULL,
    p_name varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_typeid UUID DEFAULT NULL,
    p_comments_clear boolean DEFAULT false,
    p_comments TEXT DEFAULT NULL,
    p_userid UUID DEFAULT NULL,
    p_visibility varchar(20) DEFAULT NULL,
    p_delegateentityid_clear boolean DEFAULT false,
    p_delegateentityid UUID DEFAULT NULL,
    p_delegaterecordid_clear boolean DEFAULT false,
    p_delegaterecordid varchar(700) DEFAULT NULL
) RETURNS SETOF "__mj"."vwArtifacts" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."Artifact"
        (
            "ID",
            "EnvironmentID",
                "Name",
                "Description",
                "TypeID",
                "Comments",
                "UserID",
                "Visibility",
                "DelegateEntityID",
                "DelegateRecordID"
        )
    VALUES
        (
            v_new_id,
            CASE WHEN p_environmentid = '00000000-0000-0000-0000-000000000000'::UUID THEN 'F51358F3-9447-4176-B313-BF8025FD8D09' ELSE COALESCE(p_environmentid, 'F51358F3-9447-4176-B313-BF8025FD8D09') END,
                p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                p_typeid,
                CASE WHEN p_comments_clear = true THEN NULL ELSE COALESCE(p_comments, NULL) END,
                p_userid,
                COALESCE(p_visibility, 'Always'),
                CASE WHEN p_delegateentityid_clear = true THEN NULL ELSE COALESCE(p_delegateentityid, NULL) END,
                CASE WHEN p_delegaterecordid_clear = true THEN NULL ELSE COALESCE(p_delegaterecordid, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwArtifacts"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateArtifact" TO "cdp_UI";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateArtifact" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateArtifact" TO "cdp_Integration";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Artifacts
-- Item: spUpdateArtifact
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR Artifact
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateArtifact'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateArtifact"(
    p_id UUID,
    p_environmentid UUID DEFAULT NULL,
    p_name varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_typeid UUID DEFAULT NULL,
    p_comments_clear boolean DEFAULT false,
    p_comments TEXT DEFAULT NULL,
    p_userid UUID DEFAULT NULL,
    p_visibility varchar(20) DEFAULT NULL,
    p_delegateentityid_clear boolean DEFAULT false,
    p_delegateentityid UUID DEFAULT NULL,
    p_delegaterecordid_clear boolean DEFAULT false,
    p_delegaterecordid varchar(700) DEFAULT NULL
) RETURNS SETOF "__mj"."vwArtifacts" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."Artifact"
    SET
        "EnvironmentID" = COALESCE(p_environmentid, "EnvironmentID"),
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "TypeID" = COALESCE(p_typeid, "TypeID"),
        "Comments" = CASE WHEN p_comments_clear = true THEN NULL ELSE COALESCE(p_comments, "Comments") END,
        "UserID" = COALESCE(p_userid, "UserID"),
        "Visibility" = COALESCE(p_visibility, "Visibility"),
        "DelegateEntityID" = CASE WHEN p_delegateentityid_clear = true THEN NULL ELSE COALESCE(p_delegateentityid, "DelegateEntityID") END,
        "DelegateRecordID" = CASE WHEN p_delegaterecordid_clear = true THEN NULL ELSE COALESCE(p_delegaterecordid, "DelegateRecordID") END,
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
    SELECT * FROM "__mj"."vwArtifacts"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateArtifact" TO "cdp_UI";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateArtifact" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateArtifact" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Artifact table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_artifact"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_artifact" ON "__mj"."Artifact";

CREATE TRIGGER "trg_update_artifact"
BEFORE UPDATE ON "__mj"."Artifact"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_artifact"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Artifacts
-- Item: spDeleteArtifact
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR Artifact
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteArtifact'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteArtifact"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."Artifact"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteArtifact" TO "cdp_UI";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteArtifact" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteArtifact" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Collection Artifacts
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
          AND t.relname = 'CollectionArtifact'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CollectionID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_collection_artifact_collection_id"
            ON "__mj"."CollectionArtifact" ("CollectionID");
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
          AND t.relname = 'CollectionArtifact'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ArtifactVersionID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_collection_artifact_artifact_version_id"
            ON "__mj"."CollectionArtifact" ("ArtifactVersionID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Collection Artifacts
-- Item: vwCollectionArtifacts
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Collection Artifacts
-----               SCHEMA:      __mj
-----               BASE TABLE:  CollectionArtifact
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwCollectionArtifacts"
AS
SELECT
    c.*,
    MJCollection_CollectionID."Name" AS "Collection",
    MJArtifactVersion_ArtifactVersionID."Name" AS "ArtifactVersion"
FROM
    "__mj"."CollectionArtifact" AS c
LEFT OUTER JOIN
    "__mj"."Collection" AS MJCollection_CollectionID
  ON
    "c"."CollectionID" = MJCollection_CollectionID."ID"
LEFT OUTER JOIN
    "__mj"."ArtifactVersion" AS MJArtifactVersion_ArtifactVersionID
  ON
    "c"."ArtifactVersionID" = MJArtifactVersion_ArtifactVersionID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwCollectionArtifacts'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwCollectionArtifacts', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwCollectionArtifacts'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwCollectionArtifacts');
  END IF;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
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
    reloptions  TEXT[],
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
        AND tc.relname = 'vwCollectionArtifacts'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, reloptions, depth)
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
      dc.reloptions,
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
                           AND tc.relname = 'vwCollectionArtifacts'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwCollectionArtifacts" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwCollectionArtifacts', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwCollectionArtifacts'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwCollectionArtifacts');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%_Unfiltered' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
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
GRANT SELECT ON "__mj"."vwCollectionArtifacts" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwCollectionArtifacts" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwCollectionArtifacts" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Collection Artifacts
-- Item: spCreateCollectionArtifact
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR CollectionArtifact
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateCollectionArtifact'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateCollectionArtifact"(
    p_id UUID DEFAULT NULL,
    p_collectionid UUID DEFAULT NULL,
    p_sequence int DEFAULT NULL,
    p_artifactversionid UUID DEFAULT NULL,
    p_contextdescription_clear boolean DEFAULT false,
    p_contextdescription TEXT DEFAULT NULL,
    p_preload BOOLEAN DEFAULT NULL,
    p_artifactid_clear boolean DEFAULT false,
    p_artifactid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwCollectionArtifacts" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."CollectionArtifact"
        (
            "ID",
            "CollectionID",
                "Sequence",
                "ArtifactVersionID",
                "ContextDescription",
                "Preload",
                "ArtifactID"
        )
    VALUES
        (
            v_new_id,
            p_collectionid,
                COALESCE(p_sequence, 0),
                p_artifactversionid,
                CASE WHEN p_contextdescription_clear = true THEN NULL ELSE COALESCE(p_contextdescription, NULL) END,
                COALESCE(p_preload, FALSE),
                CASE WHEN p_artifactid_clear = true THEN NULL ELSE COALESCE(p_artifactid, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwCollectionArtifacts"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateCollectionArtifact" TO "cdp_UI";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateCollectionArtifact" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateCollectionArtifact" TO "cdp_Integration";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Collection Artifacts
-- Item: spUpdateCollectionArtifact
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR CollectionArtifact
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateCollectionArtifact'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateCollectionArtifact"(
    p_id UUID,
    p_collectionid UUID DEFAULT NULL,
    p_sequence int DEFAULT NULL,
    p_artifactversionid UUID DEFAULT NULL,
    p_contextdescription_clear boolean DEFAULT false,
    p_contextdescription TEXT DEFAULT NULL,
    p_preload BOOLEAN DEFAULT NULL,
    p_artifactid_clear boolean DEFAULT false,
    p_artifactid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwCollectionArtifacts" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."CollectionArtifact"
    SET
        "CollectionID" = COALESCE(p_collectionid, "CollectionID"),
        "Sequence" = COALESCE(p_sequence, "Sequence"),
        "ArtifactVersionID" = COALESCE(p_artifactversionid, "ArtifactVersionID"),
        "ContextDescription" = CASE WHEN p_contextdescription_clear = true THEN NULL ELSE COALESCE(p_contextdescription, "ContextDescription") END,
        "Preload" = COALESCE(p_preload, "Preload"),
        "ArtifactID" = CASE WHEN p_artifactid_clear = true THEN NULL ELSE COALESCE(p_artifactid, "ArtifactID") END,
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
    SELECT * FROM "__mj"."vwCollectionArtifacts"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateCollectionArtifact" TO "cdp_UI";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateCollectionArtifact" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateCollectionArtifact" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the CollectionArtifact table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_collection_artifact"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_collection_artifact" ON "__mj"."CollectionArtifact";

CREATE TRIGGER "trg_update_collection_artifact"
BEFORE UPDATE ON "__mj"."CollectionArtifact"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_collection_artifact"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Collection Artifacts
-- Item: spDeleteCollectionArtifact
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR CollectionArtifact
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteCollectionArtifact'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteCollectionArtifact"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."CollectionArtifact"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteCollectionArtifact" TO "cdp_UI";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteCollectionArtifact" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteCollectionArtifact" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Comments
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
          AND t.relname = 'Comment'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CommentTypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_comment_comment_type_id"
            ON "__mj"."Comment" ("CommentTypeID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Comments
-- Item: vwComments
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Comments
-----               SCHEMA:      __mj
-----               BASE TABLE:  Comment
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwComments"
AS
SELECT
    c.*,
    __mj_isa_p1."UserID",
    __mj_isa_p1."ExternalID",
    __mj_isa_p1."Name",
    __mj_isa_p1."Description",
    __mj_isa_p1."IsArchived",
    __mj_isa_p1."LinkedEntityID",
    __mj_isa_p1."LinkedRecordID",
    __mj_isa_p1."DataContextID",
    __mj_isa_p1."Status",
    __mj_isa_p1."EnvironmentID",
    __mj_isa_p1."ProjectID",
    __mj_isa_p1."IsPinned",
    __mj_isa_p1."TestRunID",
    __mj_isa_p1."ApplicationScope",
    __mj_isa_p1."ApplicationID",
    __mj_isa_p1."DefaultAgentID",
    __mj_isa_p1."AdditionalData",
    __mj_isa_p1."RecordingFileID",
    __mj_isa_p1."EgressID",
    __mj_isa_p1."VisitorKey",
    __mj_isa_p1."LastConversationID",
    __mj_isa_p1."AnchorType",
    __mj_isa_p1."AnchorKey",
    __mj_isa_p1."AnchorMetadata",
    __mj_isa_p1."IsResolved",
    __mj_isa_p1."ResolvedByUserID",
    __mj_isa_p1."ResolvedAt",
    __mj_isa_p1."TypeID",
    __mj_isa_p1."ParentID",
    __mj_isa_p1."LinkedRecordUUID",
    MJCommentType_CommentTypeID."Name" AS "CommentType"
FROM
    "__mj"."Comment" AS c
INNER JOIN
    "__mj"."Conversation" AS __mj_isa_p1
  ON
    "c"."ID" = __mj_isa_p1."ID"
LEFT OUTER JOIN
    "__mj"."CommentType" AS MJCommentType_CommentTypeID
  ON
    "c"."CommentTypeID" = MJCommentType_CommentTypeID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwComments'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwComments', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwComments'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwComments');
  END IF;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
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
    reloptions  TEXT[],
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
        AND tc.relname = 'vwComments'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, reloptions, depth)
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
      dc.reloptions,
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
                           AND tc.relname = 'vwComments'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwComments" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwComments', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwComments'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwComments');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%_Unfiltered' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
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
GRANT SELECT ON "__mj"."vwComments" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwComments" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwComments" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Comments
-- Item: spCreateComment
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR Comment
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateComment'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateComment"(
    p_id UUID DEFAULT NULL,
    p_commenttypeid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwComments" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."Comment"
        (
            "ID",
            "CommentTypeID"
        )
    VALUES
        (
            v_new_id,
            CASE WHEN p_commenttypeid = '00000000-0000-0000-0000-000000000000'::UUID THEN '4B3A3797-EFA5-419F-80FF-F9515E5F4AA8' ELSE COALESCE(p_commenttypeid, '4B3A3797-EFA5-419F-80FF-F9515E5F4AA8') END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwComments"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateComment" TO "cdp_UI";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Comments
-- Item: spUpdateComment
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR Comment
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateComment'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateComment"(
    p_id UUID,
    p_commenttypeid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwComments" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."Comment"
    SET
        "CommentTypeID" = COALESCE(p_commenttypeid, "CommentTypeID"),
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
    SELECT * FROM "__mj"."vwComments"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateComment" TO "cdp_UI";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Comment table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_comment"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_comment" ON "__mj"."Comment";

CREATE TRIGGER "trg_update_comment"
BEFORE UPDATE ON "__mj"."Comment"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_comment"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Comments
-- Item: spDeleteComment
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR Comment
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteComment'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteComment"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."Comment"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Conversations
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
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_user_id"
            ON "__mj"."Conversation" ("UserID");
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
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'LinkedEntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_linked_entity_id"
            ON "__mj"."Conversation" ("LinkedEntityID");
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
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'LinkedRecordID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_linked_record_id"
            ON "__mj"."Conversation" ("LinkedRecordID");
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
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DataContextID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_data_context_id"
            ON "__mj"."Conversation" ("DataContextID");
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
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EnvironmentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_environment_id"
            ON "__mj"."Conversation" ("EnvironmentID");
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
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ProjectID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_project_id"
            ON "__mj"."Conversation" ("ProjectID");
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
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TestRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_test_run_id"
            ON "__mj"."Conversation" ("TestRunID");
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
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ApplicationID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_application_id"
            ON "__mj"."Conversation" ("ApplicationID");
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
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultAgentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_default_agent_id"
            ON "__mj"."Conversation" ("DefaultAgentID");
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
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RecordingFileID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_recording_file_id"
            ON "__mj"."Conversation" ("RecordingFileID");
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
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'LastConversationID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_last_conversation_id"
            ON "__mj"."Conversation" ("LastConversationID");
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
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ResolvedByUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_resolved_by_user_id"
            ON "__mj"."Conversation" ("ResolvedByUserID");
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
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_type_id"
            ON "__mj"."Conversation" ("TypeID");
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
          AND t.relname = 'Conversation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ParentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_conversation_parent_id"
            ON "__mj"."Conversation" ("ParentID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Conversations
-- Item: fn_conversation_parent_id_get_hierarchy_meta
-- ============================================================

------------------------------------------------------------
----- HIERARCHY METADATA FUNCTION FOR: Conversation.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_conversation_parent_id_get_hierarchy_meta"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS TABLE (
    "RootID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "ParentID",
            0 AS depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."Conversation"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."ParentID",
            c.depth + 1 AS depth,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."Conversation" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."ParentID"
        WHERE
            c.depth < 100
    )
    SELECT
        a."ID" AS "RootID",
        a.depth::INTEGER AS "Depth",
        a.path::TEXT AS "Path",
        (ch.child_count = 0)::BOOLEAN AS "IsLeaf",
        ch.child_count AS "ChildCount"
    FROM
        cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count
        FROM "__mj"."Conversation"
        WHERE "ParentID" = p_record_id
    ) ch
    WHERE
        a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY
        a.depth DESC
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Conversations
-- Item: fn_conversation_parent_id_get_descendants
-- ============================================================

------------------------------------------------------------
----- DESCENDANTS FUNCTION FOR: Conversation.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_conversation_parent_id_get_descendants"(
    p_root_id UUID,
    p_max_depth INTEGER DEFAULT NULL
) RETURNS TABLE (
    "ID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_descendants AS (
        SELECT
            "ID",
            "ParentID",
            0 AS relative_depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."Conversation"
        WHERE
            "ID" = p_root_id

        UNION ALL

        SELECT
            c."ID",
            c."ParentID",
            p.relative_depth + 1 AS relative_depth,
            p.path || c."ID"::TEXT || '/' AS path
        FROM
            "__mj"."Conversation" c
        INNER JOIN
            cte_descendants p ON c."ParentID" = p."ID"
        WHERE
            (p_max_depth IS NULL OR p.relative_depth < p_max_depth)
            AND p.relative_depth < 100
    )
    SELECT
        d."ID" AS "ID",
        d.relative_depth AS "Depth",
        d.path AS "Path",
        (NOT EXISTS (SELECT 1 FROM "__mj"."Conversation" WHERE "ParentID" = d."ID"))::BOOLEAN AS "IsLeaf",
        (SELECT COUNT(1)::INTEGER FROM "__mj"."Conversation" WHERE "ParentID" = d."ID") AS "ChildCount"
    FROM
        cte_descendants d;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Conversations
-- Item: fn_conversation_parent_id_get_ancestors
-- ============================================================

------------------------------------------------------------
----- ANCESTORS FUNCTION FOR: Conversation.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_conversation_parent_id_get_ancestors"(
    p_record_id UUID
) RETURNS TABLE (
    "ID" UUID,
    "LevelUp" INTEGER,
    "Path" TEXT
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "ParentID",
            0 AS level_up,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."Conversation"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."ParentID",
            c.level_up + 1 AS level_up,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."Conversation" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."ParentID"
        WHERE
            c.level_up < 100
    )
    SELECT
        a."ID" AS "ID",
        a.level_up AS "LevelUp",
        a.path AS "Path"
    FROM
        cte_ancestors a;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Conversations
-- Item: fn_conversation_parent_id_get_root_id
-- ============================================================

------------------------------------------------------------
----- ROOT ID FUNCTION FOR: Conversation.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_conversation_parent_id_get_root_id"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS UUID AS $$
    WITH RECURSIVE cte_root_parent AS (
        -- Anchor: Start from p_parent_id if not null, otherwise start from p_record_id
        SELECT
            "ID",
            "ParentID",
            "ID" AS root_parent_id,
            0 AS depth
        FROM
            "__mj"."Conversation"
        WHERE
            "ID" = COALESCE(p_parent_id, p_record_id)

        UNION ALL

        -- Recursive: Keep going up the hierarchy
        SELECT
            c."ID",
            c."ParentID",
            c."ID" AS root_parent_id,
            p.depth + 1 AS depth
        FROM
            "__mj"."Conversation" c
        INNER JOIN
            cte_root_parent p ON c."ID" = p."ParentID"
        WHERE
            p.depth < 100  -- Prevent infinite loops
    )
    SELECT root_parent_id
    FROM cte_root_parent
    WHERE "ParentID" IS NULL
    ORDER BY root_parent_id
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Conversations
-- Item: vwConversations
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Conversations
-----               SCHEMA:      __mj
-----               BASE TABLE:  Conversation
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwConversations"
AS
SELECT
    c.*,
    MJUser_UserID."Name" AS "User",
    MJEntity_LinkedEntityID."Name" AS "LinkedEntity",
    MJDataContext_DataContextID."Name" AS "DataContext",
    MJEnvironment_EnvironmentID."Name" AS "Environment",
    MJProject_ProjectID."Name" AS "Project",
    MJTestRun_TestRunID."Test" AS "TestRun",
    MJApplication_ApplicationID."Name" AS "Application",
    MJAIAgent_DefaultAgentID."Name" AS "DefaultAgent",
    MJFile_RecordingFileID."Name" AS "RecordingFile",
    MJConversation_LastConversationID."Name" AS "LastConversation",
    MJUser_ResolvedByUserID."Name" AS "ResolvedByUser",
    MJConversationType_TypeID."Name" AS "Type",
    MJConversation_ParentID."Name" AS "Parent",
    hier_ParentID."RootID" AS "RootParentID",
    hier_ParentID."Depth" AS "ParentIDDepth",
    hier_ParentID."Path" AS "ParentIDPath",
    hier_ParentID."IsLeaf" AS "ParentIDIsLeaf",
    hier_ParentID."ChildCount" AS "ParentIDChildCount"
FROM
    "__mj"."Conversation" AS c
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_UserID
  ON
    "c"."UserID" = MJUser_UserID."ID"
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_LinkedEntityID
  ON
    "c"."LinkedEntityID" = MJEntity_LinkedEntityID."ID"
LEFT OUTER JOIN
    "__mj"."DataContext" AS MJDataContext_DataContextID
  ON
    "c"."DataContextID" = MJDataContext_DataContextID."ID"
LEFT OUTER JOIN
    "__mj"."Environment" AS MJEnvironment_EnvironmentID
  ON
    "c"."EnvironmentID" = MJEnvironment_EnvironmentID."ID"
LEFT OUTER JOIN
    "__mj"."Project" AS MJProject_ProjectID
  ON
    "c"."ProjectID" = MJProject_ProjectID."ID"
LEFT OUTER JOIN
    "__mj"."vwTestRuns" AS MJTestRun_TestRunID
  ON
    "c"."TestRunID" = MJTestRun_TestRunID."ID"
LEFT OUTER JOIN
    "__mj"."Application" AS MJApplication_ApplicationID
  ON
    "c"."ApplicationID" = MJApplication_ApplicationID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgent" AS MJAIAgent_DefaultAgentID
  ON
    "c"."DefaultAgentID" = MJAIAgent_DefaultAgentID."ID"
LEFT OUTER JOIN
    "__mj"."File" AS MJFile_RecordingFileID
  ON
    "c"."RecordingFileID" = MJFile_RecordingFileID."ID"
LEFT OUTER JOIN
    "__mj"."Conversation" AS MJConversation_LastConversationID
  ON
    "c"."LastConversationID" = MJConversation_LastConversationID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_ResolvedByUserID
  ON
    "c"."ResolvedByUserID" = MJUser_ResolvedByUserID."ID"
LEFT OUTER JOIN
    "__mj"."ConversationType" AS MJConversationType_TypeID
  ON
    "c"."TypeID" = MJConversationType_TypeID."ID"
LEFT OUTER JOIN
    "__mj"."Conversation" AS MJConversation_ParentID
  ON
    "c"."ParentID" = MJConversation_ParentID."ID"

LEFT JOIN LATERAL "__mj"."fn_conversation_parent_id_get_hierarchy_meta"(c."ID", c."ParentID") AS hier_ParentID ON true
WHERE
    c."__mj_DeletedAt" IS NULL
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwConversations'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwConversations', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwConversations'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwConversations');
  END IF;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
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
    reloptions  TEXT[],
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
        AND tc.relname = 'vwConversations'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, reloptions, depth)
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
      dc.reloptions,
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
                           AND tc.relname = 'vwConversations'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwConversations" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwConversations', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwConversations'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwConversations');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%_Unfiltered' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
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
GRANT SELECT ON "__mj"."vwConversations" TO "cdp_Integration";
GRANT SELECT ON "__mj"."vwConversations" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwConversations" TO "cdp_UI";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Conversations
-- Item: spCreateConversation
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR Conversation
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateConversation'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateConversation"(
    p_id UUID DEFAULT NULL,
    p_userid UUID DEFAULT NULL,
    p_externalid_clear boolean DEFAULT false,
    p_externalid varchar(500) DEFAULT NULL,
    p_name_clear boolean DEFAULT false,
    p_name varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_isarchived BOOLEAN DEFAULT NULL,
    p_linkedentityid_clear boolean DEFAULT false,
    p_linkedentityid UUID DEFAULT NULL,
    p_linkedrecordid_clear boolean DEFAULT false,
    p_linkedrecordid varchar(500) DEFAULT NULL,
    p_datacontextid_clear boolean DEFAULT false,
    p_datacontextid UUID DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_environmentid UUID DEFAULT NULL,
    p_projectid_clear boolean DEFAULT false,
    p_projectid UUID DEFAULT NULL,
    p_ispinned BOOLEAN DEFAULT NULL,
    p_testrunid_clear boolean DEFAULT false,
    p_testrunid UUID DEFAULT NULL,
    p_applicationscope varchar(20) DEFAULT NULL,
    p_applicationid_clear boolean DEFAULT false,
    p_applicationid UUID DEFAULT NULL,
    p_defaultagentid_clear boolean DEFAULT false,
    p_defaultagentid UUID DEFAULT NULL,
    p_additionaldata_clear boolean DEFAULT false,
    p_additionaldata TEXT DEFAULT NULL,
    p_recordingfileid_clear boolean DEFAULT false,
    p_recordingfileid UUID DEFAULT NULL,
    p_egressid_clear boolean DEFAULT false,
    p_egressid varchar(255) DEFAULT NULL,
    p_visitorkey_clear boolean DEFAULT false,
    p_visitorkey varchar(255) DEFAULT NULL,
    p_lastconversationid_clear boolean DEFAULT false,
    p_lastconversationid UUID DEFAULT NULL,
    p_anchortype_clear boolean DEFAULT false,
    p_anchortype varchar(30) DEFAULT NULL,
    p_anchorkey_clear boolean DEFAULT false,
    p_anchorkey varchar(255) DEFAULT NULL,
    p_anchormetadata_clear boolean DEFAULT false,
    p_anchormetadata TEXT DEFAULT NULL,
    p_isresolved BOOLEAN DEFAULT NULL,
    p_resolvedbyuserid_clear boolean DEFAULT false,
    p_resolvedbyuserid UUID DEFAULT NULL,
    p_resolvedat_clear boolean DEFAULT false,
    p_resolvedat TIMESTAMPTZ DEFAULT NULL,
    p_typeid UUID DEFAULT NULL,
    p_parentid_clear boolean DEFAULT false,
    p_parentid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwConversations" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."Conversation"
        (
            "ID",
            "UserID",
                "ExternalID",
                "Name",
                "Description",
                "IsArchived",
                "LinkedEntityID",
                "LinkedRecordID",
                "DataContextID",
                "Status",
                "EnvironmentID",
                "ProjectID",
                "IsPinned",
                "TestRunID",
                "ApplicationScope",
                "ApplicationID",
                "DefaultAgentID",
                "AdditionalData",
                "RecordingFileID",
                "EgressID",
                "VisitorKey",
                "LastConversationID",
                "AnchorType",
                "AnchorKey",
                "AnchorMetadata",
                "IsResolved",
                "ResolvedByUserID",
                "ResolvedAt",
                "TypeID",
                "ParentID"
        )
    VALUES
        (
            v_new_id,
            p_userid,
                CASE WHEN p_externalid_clear = true THEN NULL ELSE COALESCE(p_externalid, NULL) END,
                CASE WHEN p_name_clear = true THEN NULL ELSE COALESCE(p_name, NULL) END,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                COALESCE(p_isarchived, FALSE),
                CASE WHEN p_linkedentityid_clear = true THEN NULL ELSE COALESCE(p_linkedentityid, NULL) END,
                CASE WHEN p_linkedrecordid_clear = true THEN NULL ELSE COALESCE(p_linkedrecordid, NULL) END,
                CASE WHEN p_datacontextid_clear = true THEN NULL ELSE COALESCE(p_datacontextid, NULL) END,
                COALESCE(p_status, 'Available'),
                CASE WHEN p_environmentid = '00000000-0000-0000-0000-000000000000'::UUID THEN 'F51358F3-9447-4176-B313-BF8025FD8D09' ELSE COALESCE(p_environmentid, 'F51358F3-9447-4176-B313-BF8025FD8D09') END,
                CASE WHEN p_projectid_clear = true THEN NULL ELSE COALESCE(p_projectid, NULL) END,
                COALESCE(p_ispinned, FALSE),
                CASE WHEN p_testrunid_clear = true THEN NULL ELSE COALESCE(p_testrunid, NULL) END,
                COALESCE(p_applicationscope, 'Global'),
                CASE WHEN p_applicationid_clear = true THEN NULL ELSE COALESCE(p_applicationid, NULL) END,
                CASE WHEN p_defaultagentid_clear = true THEN NULL ELSE COALESCE(p_defaultagentid, NULL) END,
                CASE WHEN p_additionaldata_clear = true THEN NULL ELSE COALESCE(p_additionaldata, NULL) END,
                CASE WHEN p_recordingfileid_clear = true THEN NULL ELSE COALESCE(p_recordingfileid, NULL) END,
                CASE WHEN p_egressid_clear = true THEN NULL ELSE COALESCE(p_egressid, NULL) END,
                CASE WHEN p_visitorkey_clear = true THEN NULL ELSE COALESCE(p_visitorkey, NULL) END,
                CASE WHEN p_lastconversationid_clear = true THEN NULL ELSE COALESCE(p_lastconversationid, NULL) END,
                CASE WHEN p_anchortype_clear = true THEN NULL ELSE COALESCE(p_anchortype, NULL) END,
                CASE WHEN p_anchorkey_clear = true THEN NULL ELSE COALESCE(p_anchorkey, NULL) END,
                CASE WHEN p_anchormetadata_clear = true THEN NULL ELSE COALESCE(p_anchormetadata, NULL) END,
                COALESCE(p_isresolved, FALSE),
                CASE WHEN p_resolvedbyuserid_clear = true THEN NULL ELSE COALESCE(p_resolvedbyuserid, NULL) END,
                CASE WHEN p_resolvedat_clear = true THEN NULL ELSE COALESCE(p_resolvedat, NULL) END,
                CASE WHEN p_typeid = '00000000-0000-0000-0000-000000000000'::UUID THEN '7F81FF57-C5A8-464D-B3B4-35A4FCF10717' ELSE COALESCE(p_typeid, '7F81FF57-C5A8-464D-B3B4-35A4FCF10717') END,
                CASE WHEN p_parentid_clear = true THEN NULL ELSE COALESCE(p_parentid, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwConversations"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateConversation" TO "cdp_UI";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Conversations
-- Item: spUpdateConversation
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR Conversation
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateConversation'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateConversation"(
    p_id UUID,
    p_userid UUID DEFAULT NULL,
    p_externalid_clear boolean DEFAULT false,
    p_externalid varchar(500) DEFAULT NULL,
    p_name_clear boolean DEFAULT false,
    p_name varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_isarchived BOOLEAN DEFAULT NULL,
    p_linkedentityid_clear boolean DEFAULT false,
    p_linkedentityid UUID DEFAULT NULL,
    p_linkedrecordid_clear boolean DEFAULT false,
    p_linkedrecordid varchar(500) DEFAULT NULL,
    p_datacontextid_clear boolean DEFAULT false,
    p_datacontextid UUID DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_environmentid UUID DEFAULT NULL,
    p_projectid_clear boolean DEFAULT false,
    p_projectid UUID DEFAULT NULL,
    p_ispinned BOOLEAN DEFAULT NULL,
    p_testrunid_clear boolean DEFAULT false,
    p_testrunid UUID DEFAULT NULL,
    p_applicationscope varchar(20) DEFAULT NULL,
    p_applicationid_clear boolean DEFAULT false,
    p_applicationid UUID DEFAULT NULL,
    p_defaultagentid_clear boolean DEFAULT false,
    p_defaultagentid UUID DEFAULT NULL,
    p_additionaldata_clear boolean DEFAULT false,
    p_additionaldata TEXT DEFAULT NULL,
    p_recordingfileid_clear boolean DEFAULT false,
    p_recordingfileid UUID DEFAULT NULL,
    p_egressid_clear boolean DEFAULT false,
    p_egressid varchar(255) DEFAULT NULL,
    p_visitorkey_clear boolean DEFAULT false,
    p_visitorkey varchar(255) DEFAULT NULL,
    p_lastconversationid_clear boolean DEFAULT false,
    p_lastconversationid UUID DEFAULT NULL,
    p_anchortype_clear boolean DEFAULT false,
    p_anchortype varchar(30) DEFAULT NULL,
    p_anchorkey_clear boolean DEFAULT false,
    p_anchorkey varchar(255) DEFAULT NULL,
    p_anchormetadata_clear boolean DEFAULT false,
    p_anchormetadata TEXT DEFAULT NULL,
    p_isresolved BOOLEAN DEFAULT NULL,
    p_resolvedbyuserid_clear boolean DEFAULT false,
    p_resolvedbyuserid UUID DEFAULT NULL,
    p_resolvedat_clear boolean DEFAULT false,
    p_resolvedat TIMESTAMPTZ DEFAULT NULL,
    p_typeid UUID DEFAULT NULL,
    p_parentid_clear boolean DEFAULT false,
    p_parentid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwConversations" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."Conversation"
    SET
        "UserID" = COALESCE(p_userid, "UserID"),
        "ExternalID" = CASE WHEN p_externalid_clear = true THEN NULL ELSE COALESCE(p_externalid, "ExternalID") END,
        "Name" = CASE WHEN p_name_clear = true THEN NULL ELSE COALESCE(p_name, "Name") END,
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "IsArchived" = COALESCE(p_isarchived, "IsArchived"),
        "LinkedEntityID" = CASE WHEN p_linkedentityid_clear = true THEN NULL ELSE COALESCE(p_linkedentityid, "LinkedEntityID") END,
        "LinkedRecordID" = CASE WHEN p_linkedrecordid_clear = true THEN NULL ELSE COALESCE(p_linkedrecordid, "LinkedRecordID") END,
        "DataContextID" = CASE WHEN p_datacontextid_clear = true THEN NULL ELSE COALESCE(p_datacontextid, "DataContextID") END,
        "Status" = COALESCE(p_status, "Status"),
        "EnvironmentID" = COALESCE(p_environmentid, "EnvironmentID"),
        "ProjectID" = CASE WHEN p_projectid_clear = true THEN NULL ELSE COALESCE(p_projectid, "ProjectID") END,
        "IsPinned" = COALESCE(p_ispinned, "IsPinned"),
        "TestRunID" = CASE WHEN p_testrunid_clear = true THEN NULL ELSE COALESCE(p_testrunid, "TestRunID") END,
        "ApplicationScope" = COALESCE(p_applicationscope, "ApplicationScope"),
        "ApplicationID" = CASE WHEN p_applicationid_clear = true THEN NULL ELSE COALESCE(p_applicationid, "ApplicationID") END,
        "DefaultAgentID" = CASE WHEN p_defaultagentid_clear = true THEN NULL ELSE COALESCE(p_defaultagentid, "DefaultAgentID") END,
        "AdditionalData" = CASE WHEN p_additionaldata_clear = true THEN NULL ELSE COALESCE(p_additionaldata, "AdditionalData") END,
        "RecordingFileID" = CASE WHEN p_recordingfileid_clear = true THEN NULL ELSE COALESCE(p_recordingfileid, "RecordingFileID") END,
        "EgressID" = CASE WHEN p_egressid_clear = true THEN NULL ELSE COALESCE(p_egressid, "EgressID") END,
        "VisitorKey" = CASE WHEN p_visitorkey_clear = true THEN NULL ELSE COALESCE(p_visitorkey, "VisitorKey") END,
        "LastConversationID" = CASE WHEN p_lastconversationid_clear = true THEN NULL ELSE COALESCE(p_lastconversationid, "LastConversationID") END,
        "AnchorType" = CASE WHEN p_anchortype_clear = true THEN NULL ELSE COALESCE(p_anchortype, "AnchorType") END,
        "AnchorKey" = CASE WHEN p_anchorkey_clear = true THEN NULL ELSE COALESCE(p_anchorkey, "AnchorKey") END,
        "AnchorMetadata" = CASE WHEN p_anchormetadata_clear = true THEN NULL ELSE COALESCE(p_anchormetadata, "AnchorMetadata") END,
        "IsResolved" = COALESCE(p_isresolved, "IsResolved"),
        "ResolvedByUserID" = CASE WHEN p_resolvedbyuserid_clear = true THEN NULL ELSE COALESCE(p_resolvedbyuserid, "ResolvedByUserID") END,
        "ResolvedAt" = CASE WHEN p_resolvedat_clear = true THEN NULL ELSE COALESCE(p_resolvedat, "ResolvedAt") END,
        "TypeID" = COALESCE(p_typeid, "TypeID"),
        "ParentID" = CASE WHEN p_parentid_clear = true THEN NULL ELSE COALESCE(p_parentid, "ParentID") END,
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
    SELECT * FROM "__mj"."vwConversations"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateConversation" TO "cdp_UI";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Conversation table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_conversation"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_conversation" ON "__mj"."Conversation";

CREATE TRIGGER "trg_update_conversation"
BEFORE UPDATE ON "__mj"."Conversation"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_conversation"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Conversations
-- Item: spDeleteConversation
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR Conversation
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteConversation'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteConversation"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    UPDATE "__mj"."Conversation"
    SET "__mj_DeletedAt" = NOW()
    WHERE "ID" = p_id
        AND "__mj_DeletedAt" IS NULL;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteConversation" TO "cdp_UI";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Field Suggestions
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
          AND t.relname = 'FieldSuggestion'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AIPromptRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_field_suggestion_ai_prompt_run_id"
            ON "__mj"."FieldSuggestion" ("AIPromptRunID");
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
          AND t.relname = 'FieldSuggestion'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EvidenceEntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_field_suggestion_evidence_entity_id"
            ON "__mj"."FieldSuggestion" ("EvidenceEntityID");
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
          AND t.relname = 'FieldSuggestion'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EvidenceRecordID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_field_suggestion_evidence_record_id"
            ON "__mj"."FieldSuggestion" ("EvidenceRecordID");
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
          AND t.relname = 'FieldSuggestion'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AppliedByUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_field_suggestion_applied_by_user_id"
            ON "__mj"."FieldSuggestion" ("AppliedByUserID");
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
          AND t.relname = 'FieldSuggestion'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UndoneByUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_field_suggestion_undone_by_user_id"
            ON "__mj"."FieldSuggestion" ("UndoneByUserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Field Suggestions
-- Item: vwFieldSuggestions
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Field Suggestions
-----               SCHEMA:      __mj
-----               BASE TABLE:  FieldSuggestion
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwFieldSuggestions"
AS
SELECT
    f.*,
    __mj_isa_p1."CommentTypeID",
    __mj_isa_p2."UserID",
    __mj_isa_p2."ExternalID",
    __mj_isa_p2."Name",
    __mj_isa_p2."Description",
    __mj_isa_p2."IsArchived",
    __mj_isa_p2."LinkedEntityID",
    __mj_isa_p2."LinkedRecordID",
    __mj_isa_p2."DataContextID",
    __mj_isa_p2."Status",
    __mj_isa_p2."EnvironmentID",
    __mj_isa_p2."ProjectID",
    __mj_isa_p2."IsPinned",
    __mj_isa_p2."TestRunID",
    __mj_isa_p2."ApplicationScope",
    __mj_isa_p2."ApplicationID",
    __mj_isa_p2."DefaultAgentID",
    __mj_isa_p2."AdditionalData",
    __mj_isa_p2."RecordingFileID",
    __mj_isa_p2."EgressID",
    __mj_isa_p2."VisitorKey",
    __mj_isa_p2."LastConversationID",
    __mj_isa_p2."AnchorType",
    __mj_isa_p2."AnchorKey",
    __mj_isa_p2."AnchorMetadata",
    __mj_isa_p2."IsResolved",
    __mj_isa_p2."ResolvedByUserID",
    __mj_isa_p2."ResolvedAt",
    __mj_isa_p2."TypeID",
    __mj_isa_p2."ParentID",
    __mj_isa_p2."LinkedRecordUUID",
    MJAIPromptRun_AIPromptRunID."RunName" AS "AIPromptRun",
    MJEntity_EvidenceEntityID."Name" AS "EvidenceEntity",
    MJUser_AppliedByUserID."Name" AS "AppliedByUser",
    MJUser_UndoneByUserID."Name" AS "UndoneByUser"
FROM
    "__mj"."FieldSuggestion" AS f
INNER JOIN
    "__mj"."Comment" AS __mj_isa_p1
  ON
    "f"."ID" = __mj_isa_p1."ID"
INNER JOIN
    "__mj"."Conversation" AS __mj_isa_p2
  ON
    "__mj_isa_p1"."ID" = __mj_isa_p2."ID"
LEFT OUTER JOIN
    "__mj"."AIPromptRun" AS MJAIPromptRun_AIPromptRunID
  ON
    "f"."AIPromptRunID" = MJAIPromptRun_AIPromptRunID."ID"
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_EvidenceEntityID
  ON
    "f"."EvidenceEntityID" = MJEntity_EvidenceEntityID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_AppliedByUserID
  ON
    "f"."AppliedByUserID" = MJUser_AppliedByUserID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_UndoneByUserID
  ON
    "f"."UndoneByUserID" = MJUser_UndoneByUserID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwFieldSuggestions'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwFieldSuggestions', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwFieldSuggestions'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwFieldSuggestions');
  END IF;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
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
    reloptions  TEXT[],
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
        AND tc.relname = 'vwFieldSuggestions'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, reloptions, depth)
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
      dc.reloptions,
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
                           AND tc.relname = 'vwFieldSuggestions'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwFieldSuggestions" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwFieldSuggestions', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwFieldSuggestions'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwFieldSuggestions');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%_Unfiltered' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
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
GRANT SELECT ON "__mj"."vwFieldSuggestions" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwFieldSuggestions" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwFieldSuggestions" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Field Suggestions
-- Item: spCreateFieldSuggestion
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR FieldSuggestion
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateFieldSuggestion'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateFieldSuggestion"(
    p_id UUID DEFAULT NULL,
    p_suggestedvalue_clear boolean DEFAULT false,
    p_suggestedvalue TEXT DEFAULT NULL,
    p_confidence_clear boolean DEFAULT false,
    p_confidence decimal(5, 4) DEFAULT NULL,
    p_source varchar(20) DEFAULT NULL,
    p_outcome_clear boolean DEFAULT false,
    p_outcome varchar(20) DEFAULT NULL,
    p_aipromptrunid_clear boolean DEFAULT false,
    p_aipromptrunid UUID DEFAULT NULL,
    p_suggestiongroupid_clear boolean DEFAULT false,
    p_suggestiongroupid UUID DEFAULT NULL,
    p_evidenceentityid_clear boolean DEFAULT false,
    p_evidenceentityid UUID DEFAULT NULL,
    p_evidencerecordid_clear boolean DEFAULT false,
    p_evidencerecordid varchar(450) DEFAULT NULL,
    p_evidencepassageref_clear boolean DEFAULT false,
    p_evidencepassageref varchar(500) DEFAULT NULL,
    p_previousvalue_clear boolean DEFAULT false,
    p_previousvalue TEXT DEFAULT NULL,
    p_appliedat_clear boolean DEFAULT false,
    p_appliedat TIMESTAMPTZ DEFAULT NULL,
    p_appliedbyuserid_clear boolean DEFAULT false,
    p_appliedbyuserid UUID DEFAULT NULL,
    p_undoneat_clear boolean DEFAULT false,
    p_undoneat TIMESTAMPTZ DEFAULT NULL,
    p_undonebyuserid_clear boolean DEFAULT false,
    p_undonebyuserid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwFieldSuggestions" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."FieldSuggestion"
        (
            "ID",
            "SuggestedValue",
                "Confidence",
                "Source",
                "Outcome",
                "AIPromptRunID",
                "SuggestionGroupID",
                "EvidenceEntityID",
                "EvidenceRecordID",
                "EvidencePassageRef",
                "PreviousValue",
                "AppliedAt",
                "AppliedByUserID",
                "UndoneAt",
                "UndoneByUserID"
        )
    VALUES
        (
            v_new_id,
            CASE WHEN p_suggestedvalue_clear = true THEN NULL ELSE COALESCE(p_suggestedvalue, NULL) END,
                CASE WHEN p_confidence_clear = true THEN NULL ELSE COALESCE(p_confidence, NULL) END,
                COALESCE(p_source, 'Agent'),
                CASE WHEN p_outcome_clear = true THEN NULL ELSE COALESCE(p_outcome, NULL) END,
                CASE WHEN p_aipromptrunid_clear = true THEN NULL ELSE COALESCE(p_aipromptrunid, NULL) END,
                CASE WHEN p_suggestiongroupid_clear = true THEN NULL ELSE COALESCE(p_suggestiongroupid, NULL) END,
                CASE WHEN p_evidenceentityid_clear = true THEN NULL ELSE COALESCE(p_evidenceentityid, NULL) END,
                CASE WHEN p_evidencerecordid_clear = true THEN NULL ELSE COALESCE(p_evidencerecordid, NULL) END,
                CASE WHEN p_evidencepassageref_clear = true THEN NULL ELSE COALESCE(p_evidencepassageref, NULL) END,
                CASE WHEN p_previousvalue_clear = true THEN NULL ELSE COALESCE(p_previousvalue, NULL) END,
                CASE WHEN p_appliedat_clear = true THEN NULL ELSE COALESCE(p_appliedat, NULL) END,
                CASE WHEN p_appliedbyuserid_clear = true THEN NULL ELSE COALESCE(p_appliedbyuserid, NULL) END,
                CASE WHEN p_undoneat_clear = true THEN NULL ELSE COALESCE(p_undoneat, NULL) END,
                CASE WHEN p_undonebyuserid_clear = true THEN NULL ELSE COALESCE(p_undonebyuserid, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwFieldSuggestions"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateFieldSuggestion" TO "cdp_UI";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Field Suggestions
-- Item: spUpdateFieldSuggestion
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR FieldSuggestion
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateFieldSuggestion'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateFieldSuggestion"(
    p_id UUID,
    p_suggestedvalue_clear boolean DEFAULT false,
    p_suggestedvalue TEXT DEFAULT NULL,
    p_confidence_clear boolean DEFAULT false,
    p_confidence decimal(5, 4) DEFAULT NULL,
    p_source varchar(20) DEFAULT NULL,
    p_outcome_clear boolean DEFAULT false,
    p_outcome varchar(20) DEFAULT NULL,
    p_aipromptrunid_clear boolean DEFAULT false,
    p_aipromptrunid UUID DEFAULT NULL,
    p_suggestiongroupid_clear boolean DEFAULT false,
    p_suggestiongroupid UUID DEFAULT NULL,
    p_evidenceentityid_clear boolean DEFAULT false,
    p_evidenceentityid UUID DEFAULT NULL,
    p_evidencerecordid_clear boolean DEFAULT false,
    p_evidencerecordid varchar(450) DEFAULT NULL,
    p_evidencepassageref_clear boolean DEFAULT false,
    p_evidencepassageref varchar(500) DEFAULT NULL,
    p_previousvalue_clear boolean DEFAULT false,
    p_previousvalue TEXT DEFAULT NULL,
    p_appliedat_clear boolean DEFAULT false,
    p_appliedat TIMESTAMPTZ DEFAULT NULL,
    p_appliedbyuserid_clear boolean DEFAULT false,
    p_appliedbyuserid UUID DEFAULT NULL,
    p_undoneat_clear boolean DEFAULT false,
    p_undoneat TIMESTAMPTZ DEFAULT NULL,
    p_undonebyuserid_clear boolean DEFAULT false,
    p_undonebyuserid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwFieldSuggestions" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."FieldSuggestion"
    SET
        "SuggestedValue" = CASE WHEN p_suggestedvalue_clear = true THEN NULL ELSE COALESCE(p_suggestedvalue, "SuggestedValue") END,
        "Confidence" = CASE WHEN p_confidence_clear = true THEN NULL ELSE COALESCE(p_confidence, "Confidence") END,
        "Source" = COALESCE(p_source, "Source"),
        "Outcome" = CASE WHEN p_outcome_clear = true THEN NULL ELSE COALESCE(p_outcome, "Outcome") END,
        "AIPromptRunID" = CASE WHEN p_aipromptrunid_clear = true THEN NULL ELSE COALESCE(p_aipromptrunid, "AIPromptRunID") END,
        "SuggestionGroupID" = CASE WHEN p_suggestiongroupid_clear = true THEN NULL ELSE COALESCE(p_suggestiongroupid, "SuggestionGroupID") END,
        "EvidenceEntityID" = CASE WHEN p_evidenceentityid_clear = true THEN NULL ELSE COALESCE(p_evidenceentityid, "EvidenceEntityID") END,
        "EvidenceRecordID" = CASE WHEN p_evidencerecordid_clear = true THEN NULL ELSE COALESCE(p_evidencerecordid, "EvidenceRecordID") END,
        "EvidencePassageRef" = CASE WHEN p_evidencepassageref_clear = true THEN NULL ELSE COALESCE(p_evidencepassageref, "EvidencePassageRef") END,
        "PreviousValue" = CASE WHEN p_previousvalue_clear = true THEN NULL ELSE COALESCE(p_previousvalue, "PreviousValue") END,
        "AppliedAt" = CASE WHEN p_appliedat_clear = true THEN NULL ELSE COALESCE(p_appliedat, "AppliedAt") END,
        "AppliedByUserID" = CASE WHEN p_appliedbyuserid_clear = true THEN NULL ELSE COALESCE(p_appliedbyuserid, "AppliedByUserID") END,
        "UndoneAt" = CASE WHEN p_undoneat_clear = true THEN NULL ELSE COALESCE(p_undoneat, "UndoneAt") END,
        "UndoneByUserID" = CASE WHEN p_undonebyuserid_clear = true THEN NULL ELSE COALESCE(p_undonebyuserid, "UndoneByUserID") END,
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
    SELECT * FROM "__mj"."vwFieldSuggestions"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateFieldSuggestion" TO "cdp_UI";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the FieldSuggestion table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_field_suggestion"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_field_suggestion" ON "__mj"."FieldSuggestion";

CREATE TRIGGER "trg_update_field_suggestion"
BEFORE UPDATE ON "__mj"."FieldSuggestion"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_field_suggestion"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Field Suggestions
-- Item: spDeleteFieldSuggestion
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR FieldSuggestion
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteFieldSuggestion'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteFieldSuggestion"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."FieldSuggestion"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: File Entity Record Links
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
          AND t.relname = 'FileEntityRecordLink'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'FileID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_file_entity_record_link_file_id"
            ON "__mj"."FileEntityRecordLink" ("FileID");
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
          AND t.relname = 'FileEntityRecordLink'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_file_entity_record_link_entity_id"
            ON "__mj"."FileEntityRecordLink" ("EntityID");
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
          AND t.relname = 'FileEntityRecordLink'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RecordID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_file_entity_record_link_record_id"
            ON "__mj"."FileEntityRecordLink" ("RecordID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: File Entity Record Links
-- Item: vwFileEntityRecordLinks
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: File Entity Record Links
-----               SCHEMA:      __mj
-----               BASE TABLE:  FileEntityRecordLink
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwFileEntityRecordLinks"
AS
SELECT
    f.*,
    MJFile_FileID."Name" AS "File",
    MJEntity_EntityID."Name" AS "Entity"
FROM
    "__mj"."FileEntityRecordLink" AS f
LEFT OUTER JOIN
    "__mj"."File" AS MJFile_FileID
  ON
    "f"."FileID" = MJFile_FileID."ID"
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_EntityID
  ON
    "f"."EntityID" = MJEntity_EntityID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwFileEntityRecordLinks'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwFileEntityRecordLinks', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwFileEntityRecordLinks'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwFileEntityRecordLinks');
  END IF;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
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
    reloptions  TEXT[],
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
        AND tc.relname = 'vwFileEntityRecordLinks'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, reloptions, depth)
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
      dc.reloptions,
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
                           AND tc.relname = 'vwFileEntityRecordLinks'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwFileEntityRecordLinks" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwFileEntityRecordLinks', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwFileEntityRecordLinks'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwFileEntityRecordLinks');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%_Unfiltered' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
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
GRANT SELECT ON "__mj"."vwFileEntityRecordLinks" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwFileEntityRecordLinks" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwFileEntityRecordLinks" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: File Entity Record Links
-- Item: spCreateFileEntityRecordLink
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR FileEntityRecordLink
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateFileEntityRecordLink'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateFileEntityRecordLink"(
    p_id UUID DEFAULT NULL,
    p_fileid UUID DEFAULT NULL,
    p_entityid UUID DEFAULT NULL,
    p_recordid varchar(750) DEFAULT NULL
) RETURNS SETOF "__mj"."vwFileEntityRecordLinks" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."FileEntityRecordLink"
        (
            "ID",
            "FileID",
                "EntityID",
                "RecordID"
        )
    VALUES
        (
            v_new_id,
            p_fileid,
                p_entityid,
                p_recordid
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwFileEntityRecordLinks"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateFileEntityRecordLink" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateFileEntityRecordLink" TO "cdp_Integration";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: File Entity Record Links
-- Item: spUpdateFileEntityRecordLink
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR FileEntityRecordLink
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateFileEntityRecordLink'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateFileEntityRecordLink"(
    p_id UUID,
    p_fileid UUID DEFAULT NULL,
    p_entityid UUID DEFAULT NULL,
    p_recordid varchar(750) DEFAULT NULL
) RETURNS SETOF "__mj"."vwFileEntityRecordLinks" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."FileEntityRecordLink"
    SET
        "FileID" = COALESCE(p_fileid, "FileID"),
        "EntityID" = COALESCE(p_entityid, "EntityID"),
        "RecordID" = COALESCE(p_recordid, "RecordID"),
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
    SELECT * FROM "__mj"."vwFileEntityRecordLinks"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateFileEntityRecordLink" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateFileEntityRecordLink" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the FileEntityRecordLink table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_file_entity_record_link"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_file_entity_record_link" ON "__mj"."FileEntityRecordLink";

CREATE TRIGGER "trg_update_file_entity_record_link"
BEFORE UPDATE ON "__mj"."FileEntityRecordLink"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_file_entity_record_link"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: File Entity Record Links
-- Item: spDeleteFileEntityRecordLink
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR FileEntityRecordLink
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteFileEntityRecordLink'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteFileEntityRecordLink"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."FileEntityRecordLink"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteFileEntityRecordLink" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteFileEntityRecordLink" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Artifacts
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
          AND t.relname = 'RecordArtifact'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_artifact_entity_id"
            ON "__mj"."RecordArtifact" ("EntityID");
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
          AND t.relname = 'RecordArtifact'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RecordID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_artifact_record_id"
            ON "__mj"."RecordArtifact" ("RecordID");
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
          AND t.relname = 'RecordArtifact'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ArtifactID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_artifact_artifact_id"
            ON "__mj"."RecordArtifact" ("ArtifactID");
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
          AND t.relname = 'RecordArtifact'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'PinnedArtifactVersionID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_artifact_pinned_artifact_version_id"
            ON "__mj"."RecordArtifact" ("PinnedArtifactVersionID");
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
          AND t.relname = 'RecordArtifact'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'LinkedByUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_artifact_linked_by_user_id"
            ON "__mj"."RecordArtifact" ("LinkedByUserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Artifacts
-- Item: vwRecordArtifacts
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Record Artifacts
-----               SCHEMA:      __mj
-----               BASE TABLE:  RecordArtifact
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwRecordArtifacts"
AS
SELECT
    r.*,
    MJEntity_EntityID."Name" AS "Entity",
    MJArtifact_ArtifactID."Name" AS "Artifact",
    MJArtifactVersion_PinnedArtifactVersionID."Name" AS "PinnedArtifactVersion",
    MJUser_LinkedByUserID."Name" AS "LinkedByUser"
FROM
    "__mj"."RecordArtifact" AS r
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_EntityID
  ON
    "r"."EntityID" = MJEntity_EntityID."ID"
LEFT OUTER JOIN
    "__mj"."Artifact" AS MJArtifact_ArtifactID
  ON
    "r"."ArtifactID" = MJArtifact_ArtifactID."ID"
LEFT OUTER JOIN
    "__mj"."ArtifactVersion" AS MJArtifactVersion_PinnedArtifactVersionID
  ON
    "r"."PinnedArtifactVersionID" = MJArtifactVersion_PinnedArtifactVersionID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_LinkedByUserID
  ON
    "r"."LinkedByUserID" = MJUser_LinkedByUserID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwRecordArtifacts'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwRecordArtifacts', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwRecordArtifacts'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwRecordArtifacts');
  END IF;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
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
    reloptions  TEXT[],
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
        AND tc.relname = 'vwRecordArtifacts'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, reloptions, depth)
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
      dc.reloptions,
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
                           AND tc.relname = 'vwRecordArtifacts'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwRecordArtifacts" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwRecordArtifacts', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwRecordArtifacts'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwRecordArtifacts');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%_Unfiltered' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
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
GRANT SELECT ON "__mj"."vwRecordArtifacts" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwRecordArtifacts" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwRecordArtifacts" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Artifacts
-- Item: spCreateRecordArtifact
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR RecordArtifact
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateRecordArtifact'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateRecordArtifact"(
    p_id UUID DEFAULT NULL,
    p_entityid UUID DEFAULT NULL,
    p_recordid varchar(700) DEFAULT NULL,
    p_artifactid UUID DEFAULT NULL,
    p_pinnedartifactversionid_clear boolean DEFAULT false,
    p_pinnedartifactversionid UUID DEFAULT NULL,
    p_role varchar(100) DEFAULT NULL,
    p_sequence int DEFAULT NULL,
    p_contextdescription_clear boolean DEFAULT false,
    p_contextdescription TEXT DEFAULT NULL,
    p_linkedbyuserid_clear boolean DEFAULT false,
    p_linkedbyuserid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwRecordArtifacts" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."RecordArtifact"
        (
            "ID",
            "EntityID",
                "RecordID",
                "ArtifactID",
                "PinnedArtifactVersionID",
                "Role",
                "Sequence",
                "ContextDescription",
                "LinkedByUserID"
        )
    VALUES
        (
            v_new_id,
            p_entityid,
                p_recordid,
                p_artifactid,
                CASE WHEN p_pinnedartifactversionid_clear = true THEN NULL ELSE COALESCE(p_pinnedartifactversionid, NULL) END,
                COALESCE(p_role, 'General'),
                COALESCE(p_sequence, 0),
                CASE WHEN p_contextdescription_clear = true THEN NULL ELSE COALESCE(p_contextdescription, NULL) END,
                CASE WHEN p_linkedbyuserid_clear = true THEN NULL ELSE COALESCE(p_linkedbyuserid, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwRecordArtifacts"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateRecordArtifact" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateRecordArtifact" TO "cdp_Integration";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Artifacts
-- Item: spUpdateRecordArtifact
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR RecordArtifact
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateRecordArtifact'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateRecordArtifact"(
    p_id UUID,
    p_entityid UUID DEFAULT NULL,
    p_recordid varchar(700) DEFAULT NULL,
    p_artifactid UUID DEFAULT NULL,
    p_pinnedartifactversionid_clear boolean DEFAULT false,
    p_pinnedartifactversionid UUID DEFAULT NULL,
    p_role varchar(100) DEFAULT NULL,
    p_sequence int DEFAULT NULL,
    p_contextdescription_clear boolean DEFAULT false,
    p_contextdescription TEXT DEFAULT NULL,
    p_linkedbyuserid_clear boolean DEFAULT false,
    p_linkedbyuserid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwRecordArtifacts" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."RecordArtifact"
    SET
        "EntityID" = COALESCE(p_entityid, "EntityID"),
        "RecordID" = COALESCE(p_recordid, "RecordID"),
        "ArtifactID" = COALESCE(p_artifactid, "ArtifactID"),
        "PinnedArtifactVersionID" = CASE WHEN p_pinnedartifactversionid_clear = true THEN NULL ELSE COALESCE(p_pinnedartifactversionid, "PinnedArtifactVersionID") END,
        "Role" = COALESCE(p_role, "Role"),
        "Sequence" = COALESCE(p_sequence, "Sequence"),
        "ContextDescription" = CASE WHEN p_contextdescription_clear = true THEN NULL ELSE COALESCE(p_contextdescription, "ContextDescription") END,
        "LinkedByUserID" = CASE WHEN p_linkedbyuserid_clear = true THEN NULL ELSE COALESCE(p_linkedbyuserid, "LinkedByUserID") END,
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
    SELECT * FROM "__mj"."vwRecordArtifacts"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateRecordArtifact" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateRecordArtifact" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the RecordArtifact table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_record_artifact"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_record_artifact" ON "__mj"."RecordArtifact";

CREATE TRIGGER "trg_update_record_artifact"
BEFORE UPDATE ON "__mj"."RecordArtifact"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_record_artifact"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Artifacts
-- Item: spDeleteRecordArtifact
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR RecordArtifact
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteRecordArtifact'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteRecordArtifact"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."RecordArtifact"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteRecordArtifact" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteRecordArtifact" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ParentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_parent_id"
            ON "__mj"."AIAgent" ("ParentID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ContextCompressionPromptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_context_compression_prompt_id"
            ON "__mj"."AIAgent" ("ContextCompressionPromptID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_type_id"
            ON "__mj"."AIAgent" ("TypeID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultArtifactTypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_default_artifact_type_id"
            ON "__mj"."AIAgent" ("DefaultArtifactTypeID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OwnerUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_owner_user_id"
            ON "__mj"."AIAgent" ("OwnerUserID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AttachmentStorageProviderID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_attachment_storage_provider_id"
            ON "__mj"."AIAgent" ("AttachmentStorageProviderID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CategoryID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_category_id"
            ON "__mj"."AIAgent" ("CategoryID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultStorageAccountID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_default_storage_account_id"
            ON "__mj"."AIAgent" ("DefaultStorageAccountID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultCoAgentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_default_co_agent_id"
            ON "__mj"."AIAgent" ("DefaultCoAgentID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RecordingStorageProviderID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_recording_storage_provider_id"
            ON "__mj"."AIAgent" ("RecordingStorageProviderID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultMediaCollectionID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_default_media_collection_id"
            ON "__mj"."AIAgent" ("DefaultMediaCollectionID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ConversationSummaryPromptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_conversation_summary_prompt_id"
            ON "__mj"."AIAgent" ("ConversationSummaryPromptID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'BaseAgentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_base_agent_id"
            ON "__mj"."AIAgent" ("BaseAgentID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: fn_ai_agent_parent_id_get_hierarchy_meta
-- ============================================================

------------------------------------------------------------
----- HIERARCHY METADATA FUNCTION FOR: AIAgent.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_agent_parent_id_get_hierarchy_meta"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS TABLE (
    "RootID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "ParentID",
            0 AS depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIAgent"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."ParentID",
            c.depth + 1 AS depth,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."AIAgent" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."ParentID"
        WHERE
            c.depth < 100
    )
    SELECT
        a."ID" AS "RootID",
        a.depth::INTEGER AS "Depth",
        a.path::TEXT AS "Path",
        (ch.child_count = 0)::BOOLEAN AS "IsLeaf",
        ch.child_count AS "ChildCount"
    FROM
        cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count
        FROM "__mj"."AIAgent"
        WHERE "ParentID" = p_record_id
    ) ch
    WHERE
        a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY
        a.depth DESC
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: fn_ai_agent_parent_id_get_descendants
-- ============================================================

------------------------------------------------------------
----- DESCENDANTS FUNCTION FOR: AIAgent.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_agent_parent_id_get_descendants"(
    p_root_id UUID,
    p_max_depth INTEGER DEFAULT NULL
) RETURNS TABLE (
    "ID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_descendants AS (
        SELECT
            "ID",
            "ParentID",
            0 AS relative_depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIAgent"
        WHERE
            "ID" = p_root_id

        UNION ALL

        SELECT
            c."ID",
            c."ParentID",
            p.relative_depth + 1 AS relative_depth,
            p.path || c."ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIAgent" c
        INNER JOIN
            cte_descendants p ON c."ParentID" = p."ID"
        WHERE
            (p_max_depth IS NULL OR p.relative_depth < p_max_depth)
            AND p.relative_depth < 100
    )
    SELECT
        d."ID" AS "ID",
        d.relative_depth AS "Depth",
        d.path AS "Path",
        (NOT EXISTS (SELECT 1 FROM "__mj"."AIAgent" WHERE "ParentID" = d."ID"))::BOOLEAN AS "IsLeaf",
        (SELECT COUNT(1)::INTEGER FROM "__mj"."AIAgent" WHERE "ParentID" = d."ID") AS "ChildCount"
    FROM
        cte_descendants d;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: fn_ai_agent_parent_id_get_ancestors
-- ============================================================

------------------------------------------------------------
----- ANCESTORS FUNCTION FOR: AIAgent.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_agent_parent_id_get_ancestors"(
    p_record_id UUID
) RETURNS TABLE (
    "ID" UUID,
    "LevelUp" INTEGER,
    "Path" TEXT
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "ParentID",
            0 AS level_up,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIAgent"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."ParentID",
            c.level_up + 1 AS level_up,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."AIAgent" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."ParentID"
        WHERE
            c.level_up < 100
    )
    SELECT
        a."ID" AS "ID",
        a.level_up AS "LevelUp",
        a.path AS "Path"
    FROM
        cte_ancestors a;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: fn_ai_agent_parent_id_get_root_id
-- ============================================================

------------------------------------------------------------
----- ROOT ID FUNCTION FOR: AIAgent.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_agent_parent_id_get_root_id"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS UUID AS $$
    WITH RECURSIVE cte_root_parent AS (
        -- Anchor: Start from p_parent_id if not null, otherwise start from p_record_id
        SELECT
            "ID",
            "ParentID",
            "ID" AS root_parent_id,
            0 AS depth
        FROM
            "__mj"."AIAgent"
        WHERE
            "ID" = COALESCE(p_parent_id, p_record_id)

        UNION ALL

        -- Recursive: Keep going up the hierarchy
        SELECT
            c."ID",
            c."ParentID",
            c."ID" AS root_parent_id,
            p.depth + 1 AS depth
        FROM
            "__mj"."AIAgent" c
        INNER JOIN
            cte_root_parent p ON c."ID" = p."ParentID"
        WHERE
            p.depth < 100  -- Prevent infinite loops
    )
    SELECT root_parent_id
    FROM cte_root_parent
    WHERE "ParentID" IS NULL
    ORDER BY root_parent_id
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: fn_ai_agent_base_agent_id_get_hierarchy_meta
-- ============================================================

------------------------------------------------------------
----- HIERARCHY METADATA FUNCTION FOR: AIAgent.BaseAgentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_agent_base_agent_id_get_hierarchy_meta"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS TABLE (
    "RootID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "BaseAgentID",
            0 AS depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIAgent"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."BaseAgentID",
            c.depth + 1 AS depth,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."AIAgent" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."BaseAgentID"
        WHERE
            c.depth < 100
    )
    SELECT
        a."ID" AS "RootID",
        a.depth::INTEGER AS "Depth",
        a.path::TEXT AS "Path",
        (ch.child_count = 0)::BOOLEAN AS "IsLeaf",
        ch.child_count AS "ChildCount"
    FROM
        cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count
        FROM "__mj"."AIAgent"
        WHERE "BaseAgentID" = p_record_id
    ) ch
    WHERE
        a."BaseAgentID" IS NULL OR p_parent_id IS NULL
    ORDER BY
        a.depth DESC
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: fn_ai_agent_base_agent_id_get_descendants
-- ============================================================

------------------------------------------------------------
----- DESCENDANTS FUNCTION FOR: AIAgent.BaseAgentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_agent_base_agent_id_get_descendants"(
    p_root_id UUID,
    p_max_depth INTEGER DEFAULT NULL
) RETURNS TABLE (
    "ID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_descendants AS (
        SELECT
            "ID",
            "BaseAgentID",
            0 AS relative_depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIAgent"
        WHERE
            "ID" = p_root_id

        UNION ALL

        SELECT
            c."ID",
            c."BaseAgentID",
            p.relative_depth + 1 AS relative_depth,
            p.path || c."ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIAgent" c
        INNER JOIN
            cte_descendants p ON c."BaseAgentID" = p."ID"
        WHERE
            (p_max_depth IS NULL OR p.relative_depth < p_max_depth)
            AND p.relative_depth < 100
    )
    SELECT
        d."ID" AS "ID",
        d.relative_depth AS "Depth",
        d.path AS "Path",
        (NOT EXISTS (SELECT 1 FROM "__mj"."AIAgent" WHERE "BaseAgentID" = d."ID"))::BOOLEAN AS "IsLeaf",
        (SELECT COUNT(1)::INTEGER FROM "__mj"."AIAgent" WHERE "BaseAgentID" = d."ID") AS "ChildCount"
    FROM
        cte_descendants d;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: fn_ai_agent_base_agent_id_get_ancestors
-- ============================================================

------------------------------------------------------------
----- ANCESTORS FUNCTION FOR: AIAgent.BaseAgentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_agent_base_agent_id_get_ancestors"(
    p_record_id UUID
) RETURNS TABLE (
    "ID" UUID,
    "LevelUp" INTEGER,
    "Path" TEXT
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "BaseAgentID",
            0 AS level_up,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIAgent"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."BaseAgentID",
            c.level_up + 1 AS level_up,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."AIAgent" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."BaseAgentID"
        WHERE
            c.level_up < 100
    )
    SELECT
        a."ID" AS "ID",
        a.level_up AS "LevelUp",
        a.path AS "Path"
    FROM
        cte_ancestors a;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: fn_ai_agent_base_agent_id_get_root_id
-- ============================================================

------------------------------------------------------------
----- ROOT ID FUNCTION FOR: AIAgent.BaseAgentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_agent_base_agent_id_get_root_id"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS UUID AS $$
    WITH RECURSIVE cte_root_parent AS (
        -- Anchor: Start from p_parent_id if not null, otherwise start from p_record_id
        SELECT
            "ID",
            "BaseAgentID",
            "ID" AS root_parent_id,
            0 AS depth
        FROM
            "__mj"."AIAgent"
        WHERE
            "ID" = COALESCE(p_parent_id, p_record_id)

        UNION ALL

        -- Recursive: Keep going up the hierarchy
        SELECT
            c."ID",
            c."BaseAgentID",
            c."ID" AS root_parent_id,
            p.depth + 1 AS depth
        FROM
            "__mj"."AIAgent" c
        INNER JOIN
            cte_root_parent p ON c."ID" = p."BaseAgentID"
        WHERE
            p.depth < 100  -- Prevent infinite loops
    )
    SELECT root_parent_id
    FROM cte_root_parent
    WHERE "BaseAgentID" IS NULL
    ORDER BY root_parent_id
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: vwAIAgents
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Agents
-----               SCHEMA:      __mj
-----               BASE TABLE:  AIAgent
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAIAgents"
AS
SELECT
    a.*,
    MJAIAgent_ParentID."Name" AS "Parent",
    MJAIPrompt_ContextCompressionPromptID."Name" AS "ContextCompressionPrompt",
    MJAIAgentType_TypeID."Name" AS "Type",
    MJArtifactType_DefaultArtifactTypeID."Name" AS "DefaultArtifactType",
    MJUser_OwnerUserID."Name" AS "OwnerUser",
    MJFileStorageProvider_AttachmentStorageProviderID."Name" AS "AttachmentStorageProvider",
    MJAIAgentCategory_CategoryID."Name" AS "Category",
    MJFileStorageAccount_DefaultStorageAccountID."Name" AS "DefaultStorageAccount",
    MJAIAgent_DefaultCoAgentID."Name" AS "DefaultCoAgent",
    MJFileStorageProvider_RecordingStorageProviderID."Name" AS "RecordingStorageProvider",
    MJCollection_DefaultMediaCollectionID."Name" AS "DefaultMediaCollection",
    MJAIPrompt_ConversationSummaryPromptID."Name" AS "ConversationSummaryPrompt",
    MJAIAgent_BaseAgentID."Name" AS "BaseAgent",
    hier_ParentID."RootID" AS "RootParentID",
    hier_ParentID."Depth" AS "ParentIDDepth",
    hier_ParentID."Path" AS "ParentIDPath",
    hier_ParentID."IsLeaf" AS "ParentIDIsLeaf",
    hier_ParentID."ChildCount" AS "ParentIDChildCount",
    hier_BaseAgentID."RootID" AS "RootBaseAgentID",
    hier_BaseAgentID."Depth" AS "BaseAgentIDDepth",
    hier_BaseAgentID."Path" AS "BaseAgentIDPath",
    hier_BaseAgentID."IsLeaf" AS "BaseAgentIDIsLeaf",
    hier_BaseAgentID."ChildCount" AS "BaseAgentIDChildCount"
FROM
    "__mj"."AIAgent" AS a
LEFT OUTER JOIN
    "__mj"."AIAgent" AS MJAIAgent_ParentID
  ON
    "a"."ParentID" = MJAIAgent_ParentID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_ContextCompressionPromptID
  ON
    "a"."ContextCompressionPromptID" = MJAIPrompt_ContextCompressionPromptID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgentType" AS MJAIAgentType_TypeID
  ON
    "a"."TypeID" = MJAIAgentType_TypeID."ID"
LEFT OUTER JOIN
    "__mj"."ArtifactType" AS MJArtifactType_DefaultArtifactTypeID
  ON
    "a"."DefaultArtifactTypeID" = MJArtifactType_DefaultArtifactTypeID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_OwnerUserID
  ON
    "a"."OwnerUserID" = MJUser_OwnerUserID."ID"
LEFT OUTER JOIN
    "__mj"."FileStorageProvider" AS MJFileStorageProvider_AttachmentStorageProviderID
  ON
    "a"."AttachmentStorageProviderID" = MJFileStorageProvider_AttachmentStorageProviderID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgentCategory" AS MJAIAgentCategory_CategoryID
  ON
    "a"."CategoryID" = MJAIAgentCategory_CategoryID."ID"
LEFT OUTER JOIN
    "__mj"."FileStorageAccount" AS MJFileStorageAccount_DefaultStorageAccountID
  ON
    "a"."DefaultStorageAccountID" = MJFileStorageAccount_DefaultStorageAccountID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgent" AS MJAIAgent_DefaultCoAgentID
  ON
    "a"."DefaultCoAgentID" = MJAIAgent_DefaultCoAgentID."ID"
LEFT OUTER JOIN
    "__mj"."FileStorageProvider" AS MJFileStorageProvider_RecordingStorageProviderID
  ON
    "a"."RecordingStorageProviderID" = MJFileStorageProvider_RecordingStorageProviderID."ID"
LEFT OUTER JOIN
    "__mj"."Collection" AS MJCollection_DefaultMediaCollectionID
  ON
    "a"."DefaultMediaCollectionID" = MJCollection_DefaultMediaCollectionID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_ConversationSummaryPromptID
  ON
    "a"."ConversationSummaryPromptID" = MJAIPrompt_ConversationSummaryPromptID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgent" AS MJAIAgent_BaseAgentID
  ON
    "a"."BaseAgentID" = MJAIAgent_BaseAgentID."ID"

LEFT JOIN LATERAL "__mj"."fn_ai_agent_parent_id_get_hierarchy_meta"(a."ID", a."ParentID") AS hier_ParentID ON true
LEFT JOIN LATERAL "__mj"."fn_ai_agent_base_agent_id_get_hierarchy_meta"(a."ID", a."BaseAgentID") AS hier_BaseAgentID ON true
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwAIAgents'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIAgents', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIAgents'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIAgents');
  END IF;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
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
    reloptions  TEXT[],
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
        AND tc.relname = 'vwAIAgents'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, reloptions, depth)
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
      dc.reloptions,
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
                           AND tc.relname = 'vwAIAgents'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwAIAgents" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIAgents', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIAgents'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIAgents');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%_Unfiltered' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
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
GRANT SELECT ON "__mj"."vwAIAgents" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwAIAgents" TO "cdp_Integration";
GRANT SELECT ON "__mj"."vwAIAgents" TO "cdp_UI";
DO $if_view_exists$
BEGIN
  IF to_regclass('"__mj"."vwAIAgentsActive"') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON "__mj"."vwAIAgentsActive" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwAIAgentsActive" TO "cdp_Integration";
GRANT SELECT ON "__mj"."vwAIAgentsActive" TO "cdp_UI";';
  END IF;
END
$if_view_exists$;


DO $if_view_exists$
BEGIN
  IF to_regclass('"__mj"."vwAIAgentsActive"') IS NOT NULL THEN
    EXECUTE 'SELECT "__mj"."spRebindLayeredOuterView"(''__mj'', ''vwAIAgentsActive'', ''vwAIAgents'');';
  END IF;
END
$if_view_exists$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: spCreateAIAgent
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AIAgent (JSON-arg shape)
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAIAgent'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAIAgent"(p_data JSONB)
RETURNS SETOF "__mj"."vwAIAgents"
AS $$
DECLARE
    v_id UUID;
    v_field_name TEXT;
    v_cast_expr  TEXT;
    v_col_list   TEXT;
    v_val_list   TEXT;
    v_sql        TEXT;
BEGIN
    IF p_data ? 'ID' THEN
        v_id := (p_data->>'ID')::UUID;
    ELSE
        v_id := gen_random_uuid();
    END IF;

    v_col_list := quote_ident('ID');
    v_val_list := quote_literal(v_id) || '::UUID';

    -- Build column / value lists from keys present in p_data. Absent keys are
    -- omitted entirely so the column's DEFAULT applies (matching the typed-arg
    -- sproc's default-substitution semantics).
    FOREACH v_field_name IN ARRAY ARRAY['Name', 'Description', 'LogoURL', 'ParentID', 'ExposeAsAction', 'ExecutionOrder', 'ExecutionMode', 'EnableContextCompression', 'ContextCompressionMessageThreshold', 'ContextCompressionPromptID', 'ContextCompressionMessageRetentionCount', 'TypeID', 'Status', 'DriverClass', 'IconClass', 'ModelSelectionMode', 'PayloadDownstreamPaths', 'PayloadUpstreamPaths', 'PayloadSelfReadPaths', 'PayloadSelfWritePaths', 'PayloadScope', 'FinalPayloadValidation', 'FinalPayloadValidationMode', 'FinalPayloadValidationMaxRetries', 'MaxCostPerRun', 'MaxTokensPerRun', 'MaxIterationsPerRun', 'MaxTimePerRun', 'MinExecutionsPerRun', 'MaxExecutionsPerRun', 'StartingPayloadValidation', 'StartingPayloadValidationMode', 'DefaultPromptEffortLevel', 'ChatHandlingOption', 'DefaultArtifactTypeID', 'OwnerUserID', 'InvocationMode', 'ArtifactCreationMode', 'FunctionalRequirements', 'TechnicalDesign', 'InjectNotes', 'MaxNotesToInject', 'NoteInjectionStrategy', 'InjectExamples', 'MaxExamplesToInject', 'ExampleInjectionStrategy', 'IsRestricted', 'MessageMode', 'MaxMessages', 'AttachmentStorageProviderID', 'AttachmentRootPath', 'InlineStorageThresholdBytes', 'AgentTypePromptParams', 'ScopeConfig', 'NoteRetentionDays', 'ExampleRetentionDays', 'AutoArchiveEnabled', 'RerankerConfiguration', 'CategoryID', 'AllowEphemeralClientTools', 'DefaultStorageAccountID', 'SearchScopeAccess', 'AcceptUnregisteredFiles', 'DefaultCoAgentID', 'TypeConfiguration', 'AllowMemoryWrite', 'RecordingDefault', 'RecordingStorageProviderID', 'DefaultMediaCollectionID', 'SupportsPlanMode', 'AcceptsSkills', 'SkillActivationMode', 'RequirePlanMode', 'ContextWindowMaxTokens', 'CompactionTriggerPercent', 'CompactionTargetPercent', 'ConversationSummaryPromptID', 'DeclareActionsAsNativeTools', 'MaxSubAgentConsultRounds', 'Isolation', 'BaseAgentID', 'InstantiationMode', 'AdditionalInstructions', 'IsPrimaryInstance', 'Configuration', 'AllowInFlightMemorySearch']
    LOOP
        IF p_data ? v_field_name THEN
            v_cast_expr := CASE v_field_name
        WHEN 'Name' THEN '($1->>''Name'')'
        WHEN 'Description' THEN '($1->>''Description'')'
        WHEN 'LogoURL' THEN '($1->>''LogoURL'')'
        WHEN 'ParentID' THEN '($1->>''ParentID'')::UUID'
        WHEN 'ExposeAsAction' THEN 'COALESCE(($1->>''ExposeAsAction'')::BOOLEAN, FALSE)'
        WHEN 'ExecutionOrder' THEN 'COALESCE(($1->>''ExecutionOrder'')::INT, 0)'
        WHEN 'ExecutionMode' THEN 'COALESCE(($1->>''ExecutionMode''), ''Sequential'')'
        WHEN 'EnableContextCompression' THEN 'COALESCE(($1->>''EnableContextCompression'')::BOOLEAN, FALSE)'
        WHEN 'ContextCompressionMessageThreshold' THEN '($1->>''ContextCompressionMessageThreshold'')::INT'
        WHEN 'ContextCompressionPromptID' THEN '($1->>''ContextCompressionPromptID'')::UUID'
        WHEN 'ContextCompressionMessageRetentionCount' THEN '($1->>''ContextCompressionMessageRetentionCount'')::INT'
        WHEN 'TypeID' THEN '($1->>''TypeID'')::UUID'
        WHEN 'Status' THEN 'COALESCE(($1->>''Status''), ''Pending'')'
        WHEN 'DriverClass' THEN '($1->>''DriverClass'')'
        WHEN 'IconClass' THEN '($1->>''IconClass'')'
        WHEN 'ModelSelectionMode' THEN 'COALESCE(($1->>''ModelSelectionMode''), ''Agent Type'')'
        WHEN 'PayloadDownstreamPaths' THEN 'COALESCE(($1->>''PayloadDownstreamPaths''), ''["*"]'')'
        WHEN 'PayloadUpstreamPaths' THEN 'COALESCE(($1->>''PayloadUpstreamPaths''), ''["*"]'')'
        WHEN 'PayloadSelfReadPaths' THEN '($1->>''PayloadSelfReadPaths'')'
        WHEN 'PayloadSelfWritePaths' THEN '($1->>''PayloadSelfWritePaths'')'
        WHEN 'PayloadScope' THEN '($1->>''PayloadScope'')'
        WHEN 'FinalPayloadValidation' THEN '($1->>''FinalPayloadValidation'')'
        WHEN 'FinalPayloadValidationMode' THEN 'COALESCE(($1->>''FinalPayloadValidationMode''), ''Retry'')'
        WHEN 'FinalPayloadValidationMaxRetries' THEN 'COALESCE(($1->>''FinalPayloadValidationMaxRetries'')::INT, 3)'
        WHEN 'MaxCostPerRun' THEN '($1->>''MaxCostPerRun'')::DECIMAL(10, 4)'
        WHEN 'MaxTokensPerRun' THEN '($1->>''MaxTokensPerRun'')::INT'
        WHEN 'MaxIterationsPerRun' THEN '($1->>''MaxIterationsPerRun'')::INT'
        WHEN 'MaxTimePerRun' THEN '($1->>''MaxTimePerRun'')::INT'
        WHEN 'MinExecutionsPerRun' THEN '($1->>''MinExecutionsPerRun'')::INT'
        WHEN 'MaxExecutionsPerRun' THEN '($1->>''MaxExecutionsPerRun'')::INT'
        WHEN 'StartingPayloadValidation' THEN '($1->>''StartingPayloadValidation'')'
        WHEN 'StartingPayloadValidationMode' THEN 'COALESCE(($1->>''StartingPayloadValidationMode''), ''Fail'')'
        WHEN 'DefaultPromptEffortLevel' THEN '($1->>''DefaultPromptEffortLevel'')::INT'
        WHEN 'ChatHandlingOption' THEN '($1->>''ChatHandlingOption'')'
        WHEN 'DefaultArtifactTypeID' THEN '($1->>''DefaultArtifactTypeID'')::UUID'
        WHEN 'OwnerUserID' THEN 'CASE WHEN ($1->>''OwnerUserID'')::UUID = ''00000000-0000-0000-0000-000000000000''::uuid THEN ''ECAFCCEC-6A37-EF11-86D4-000D3A4E707E'' ELSE COALESCE(($1->>''OwnerUserID'')::UUID, ''ECAFCCEC-6A37-EF11-86D4-000D3A4E707E'') END'
        WHEN 'InvocationMode' THEN 'COALESCE(($1->>''InvocationMode''), ''Any'')'
        WHEN 'ArtifactCreationMode' THEN 'COALESCE(($1->>''ArtifactCreationMode''), ''Always'')'
        WHEN 'FunctionalRequirements' THEN '($1->>''FunctionalRequirements'')'
        WHEN 'TechnicalDesign' THEN '($1->>''TechnicalDesign'')'
        WHEN 'InjectNotes' THEN 'COALESCE(($1->>''InjectNotes'')::BOOLEAN, TRUE)'
        WHEN 'MaxNotesToInject' THEN 'COALESCE(($1->>''MaxNotesToInject'')::INT, 5)'
        WHEN 'NoteInjectionStrategy' THEN 'COALESCE(($1->>''NoteInjectionStrategy''), ''Relevant'')'
        WHEN 'InjectExamples' THEN 'COALESCE(($1->>''InjectExamples'')::BOOLEAN, FALSE)'
        WHEN 'MaxExamplesToInject' THEN 'COALESCE(($1->>''MaxExamplesToInject'')::INT, 3)'
        WHEN 'ExampleInjectionStrategy' THEN 'COALESCE(($1->>''ExampleInjectionStrategy''), ''Semantic'')'
        WHEN 'IsRestricted' THEN 'COALESCE(($1->>''IsRestricted'')::BOOLEAN, FALSE)'
        WHEN 'MessageMode' THEN 'COALESCE(($1->>''MessageMode''), ''None'')'
        WHEN 'MaxMessages' THEN '($1->>''MaxMessages'')::INT'
        WHEN 'AttachmentStorageProviderID' THEN '($1->>''AttachmentStorageProviderID'')::UUID'
        WHEN 'AttachmentRootPath' THEN '($1->>''AttachmentRootPath'')'
        WHEN 'InlineStorageThresholdBytes' THEN '($1->>''InlineStorageThresholdBytes'')::INT'
        WHEN 'AgentTypePromptParams' THEN '($1->>''AgentTypePromptParams'')'
        WHEN 'ScopeConfig' THEN '($1->>''ScopeConfig'')'
        WHEN 'NoteRetentionDays' THEN '($1->>''NoteRetentionDays'')::INT'
        WHEN 'ExampleRetentionDays' THEN '($1->>''ExampleRetentionDays'')::INT'
        WHEN 'AutoArchiveEnabled' THEN 'COALESCE(($1->>''AutoArchiveEnabled'')::BOOLEAN, TRUE)'
        WHEN 'RerankerConfiguration' THEN '($1->>''RerankerConfiguration'')'
        WHEN 'CategoryID' THEN '($1->>''CategoryID'')::UUID'
        WHEN 'AllowEphemeralClientTools' THEN 'COALESCE(($1->>''AllowEphemeralClientTools'')::BOOLEAN, TRUE)'
        WHEN 'DefaultStorageAccountID' THEN '($1->>''DefaultStorageAccountID'')::UUID'
        WHEN 'SearchScopeAccess' THEN 'COALESCE(($1->>''SearchScopeAccess''), ''None'')'
        WHEN 'AcceptUnregisteredFiles' THEN 'COALESCE(($1->>''AcceptUnregisteredFiles'')::BOOLEAN, FALSE)'
        WHEN 'DefaultCoAgentID' THEN '($1->>''DefaultCoAgentID'')::UUID'
        WHEN 'TypeConfiguration' THEN '($1->>''TypeConfiguration'')'
        WHEN 'AllowMemoryWrite' THEN 'COALESCE(($1->>''AllowMemoryWrite'')::BOOLEAN, TRUE)'
        WHEN 'RecordingDefault' THEN '($1->>''RecordingDefault'')'
        WHEN 'RecordingStorageProviderID' THEN '($1->>''RecordingStorageProviderID'')::UUID'
        WHEN 'DefaultMediaCollectionID' THEN '($1->>''DefaultMediaCollectionID'')::UUID'
        WHEN 'SupportsPlanMode' THEN 'COALESCE(($1->>''SupportsPlanMode'')::BOOLEAN, TRUE)'
        WHEN 'AcceptsSkills' THEN 'COALESCE(($1->>''AcceptsSkills''), ''None'')'
        WHEN 'SkillActivationMode' THEN 'COALESCE(($1->>''SkillActivationMode''), ''RequestedOnly'')'
        WHEN 'RequirePlanMode' THEN 'COALESCE(($1->>''RequirePlanMode'')::BOOLEAN, FALSE)'
        WHEN 'ContextWindowMaxTokens' THEN '($1->>''ContextWindowMaxTokens'')::INT'
        WHEN 'CompactionTriggerPercent' THEN '($1->>''CompactionTriggerPercent'')::INT'
        WHEN 'CompactionTargetPercent' THEN '($1->>''CompactionTargetPercent'')::INT'
        WHEN 'ConversationSummaryPromptID' THEN '($1->>''ConversationSummaryPromptID'')::UUID'
        WHEN 'DeclareActionsAsNativeTools' THEN 'COALESCE(($1->>''DeclareActionsAsNativeTools'')::BOOLEAN, TRUE)'
        WHEN 'MaxSubAgentConsultRounds' THEN '($1->>''MaxSubAgentConsultRounds'')::INT'
        WHEN 'Isolation' THEN 'COALESCE(($1->>''Isolation''), ''InProcess'')'
        WHEN 'BaseAgentID' THEN '($1->>''BaseAgentID'')::UUID'
        WHEN 'InstantiationMode' THEN 'COALESCE(($1->>''InstantiationMode''), ''None'')'
        WHEN 'AdditionalInstructions' THEN '($1->>''AdditionalInstructions'')'
        WHEN 'IsPrimaryInstance' THEN 'COALESCE(($1->>''IsPrimaryInstance'')::BOOLEAN, FALSE)'
        WHEN 'Configuration' THEN '($1->>''Configuration'')'
        WHEN 'AllowInFlightMemorySearch' THEN 'COALESCE(($1->>''AllowInFlightMemorySearch'')::BOOLEAN, FALSE)'
            END;
            v_col_list := v_col_list || ', ' || quote_ident(v_field_name);
            v_val_list := v_val_list || ', ' || v_cast_expr;
        END IF;
    END LOOP;

    v_sql := format(
        'INSERT INTO "__mj"."AIAgent" (%s) VALUES (%s)',
        v_col_list,
        v_val_list
    );
    -- Pass p_data as a positional parameter so the cast expressions inside
    -- v_val_list (which reference $1) can read the JSONB payload.
    EXECUTE v_sql USING p_data;

    RETURN QUERY
    SELECT * FROM "__mj"."vwAIAgents"
    WHERE "ID" = v_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIAgent" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIAgent" TO "cdp_Integration";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIAgent" TO "cdp_UI";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: spUpdateAIAgent
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AIAgent (JSON-arg shape)
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAIAgent'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAIAgent"(p_data JSONB)
RETURNS SETOF "__mj"."vwAIAgents"
AS $$
DECLARE
    v_id UUID := (p_data->>'ID')::UUID;
    v_updated_count INTEGER;
BEGIN
    IF p_data IS NULL OR NOT (p_data ? 'ID') THEN
        RAISE EXCEPTION 'spUpdateAIAgent: p_data must include "ID"';
    END IF;

    UPDATE "__mj"."AIAgent"
    SET
        "Name" = CASE WHEN p_data ? 'Name' THEN (p_data->>'Name') ELSE "Name" END,
        "Description" = CASE WHEN p_data ? 'Description' THEN (p_data->>'Description') ELSE "Description" END,
        "LogoURL" = CASE WHEN p_data ? 'LogoURL' THEN (p_data->>'LogoURL') ELSE "LogoURL" END,
        "ParentID" = CASE WHEN p_data ? 'ParentID' THEN (p_data->>'ParentID')::UUID ELSE "ParentID" END,
        "ExposeAsAction" = CASE WHEN p_data ? 'ExposeAsAction' THEN (p_data->>'ExposeAsAction')::BOOLEAN ELSE "ExposeAsAction" END,
        "ExecutionOrder" = CASE WHEN p_data ? 'ExecutionOrder' THEN (p_data->>'ExecutionOrder')::INT ELSE "ExecutionOrder" END,
        "ExecutionMode" = CASE WHEN p_data ? 'ExecutionMode' THEN (p_data->>'ExecutionMode') ELSE "ExecutionMode" END,
        "EnableContextCompression" = CASE WHEN p_data ? 'EnableContextCompression' THEN (p_data->>'EnableContextCompression')::BOOLEAN ELSE "EnableContextCompression" END,
        "ContextCompressionMessageThreshold" = CASE WHEN p_data ? 'ContextCompressionMessageThreshold' THEN (p_data->>'ContextCompressionMessageThreshold')::INT ELSE "ContextCompressionMessageThreshold" END,
        "ContextCompressionPromptID" = CASE WHEN p_data ? 'ContextCompressionPromptID' THEN (p_data->>'ContextCompressionPromptID')::UUID ELSE "ContextCompressionPromptID" END,
        "ContextCompressionMessageRetentionCount" = CASE WHEN p_data ? 'ContextCompressionMessageRetentionCount' THEN (p_data->>'ContextCompressionMessageRetentionCount')::INT ELSE "ContextCompressionMessageRetentionCount" END,
        "TypeID" = CASE WHEN p_data ? 'TypeID' THEN (p_data->>'TypeID')::UUID ELSE "TypeID" END,
        "Status" = CASE WHEN p_data ? 'Status' THEN (p_data->>'Status') ELSE "Status" END,
        "DriverClass" = CASE WHEN p_data ? 'DriverClass' THEN (p_data->>'DriverClass') ELSE "DriverClass" END,
        "IconClass" = CASE WHEN p_data ? 'IconClass' THEN (p_data->>'IconClass') ELSE "IconClass" END,
        "ModelSelectionMode" = CASE WHEN p_data ? 'ModelSelectionMode' THEN (p_data->>'ModelSelectionMode') ELSE "ModelSelectionMode" END,
        "PayloadDownstreamPaths" = CASE WHEN p_data ? 'PayloadDownstreamPaths' THEN (p_data->>'PayloadDownstreamPaths') ELSE "PayloadDownstreamPaths" END,
        "PayloadUpstreamPaths" = CASE WHEN p_data ? 'PayloadUpstreamPaths' THEN (p_data->>'PayloadUpstreamPaths') ELSE "PayloadUpstreamPaths" END,
        "PayloadSelfReadPaths" = CASE WHEN p_data ? 'PayloadSelfReadPaths' THEN (p_data->>'PayloadSelfReadPaths') ELSE "PayloadSelfReadPaths" END,
        "PayloadSelfWritePaths" = CASE WHEN p_data ? 'PayloadSelfWritePaths' THEN (p_data->>'PayloadSelfWritePaths') ELSE "PayloadSelfWritePaths" END,
        "PayloadScope" = CASE WHEN p_data ? 'PayloadScope' THEN (p_data->>'PayloadScope') ELSE "PayloadScope" END,
        "FinalPayloadValidation" = CASE WHEN p_data ? 'FinalPayloadValidation' THEN (p_data->>'FinalPayloadValidation') ELSE "FinalPayloadValidation" END,
        "FinalPayloadValidationMode" = CASE WHEN p_data ? 'FinalPayloadValidationMode' THEN (p_data->>'FinalPayloadValidationMode') ELSE "FinalPayloadValidationMode" END,
        "FinalPayloadValidationMaxRetries" = CASE WHEN p_data ? 'FinalPayloadValidationMaxRetries' THEN (p_data->>'FinalPayloadValidationMaxRetries')::INT ELSE "FinalPayloadValidationMaxRetries" END,
        "MaxCostPerRun" = CASE WHEN p_data ? 'MaxCostPerRun' THEN (p_data->>'MaxCostPerRun')::DECIMAL(10, 4) ELSE "MaxCostPerRun" END,
        "MaxTokensPerRun" = CASE WHEN p_data ? 'MaxTokensPerRun' THEN (p_data->>'MaxTokensPerRun')::INT ELSE "MaxTokensPerRun" END,
        "MaxIterationsPerRun" = CASE WHEN p_data ? 'MaxIterationsPerRun' THEN (p_data->>'MaxIterationsPerRun')::INT ELSE "MaxIterationsPerRun" END,
        "MaxTimePerRun" = CASE WHEN p_data ? 'MaxTimePerRun' THEN (p_data->>'MaxTimePerRun')::INT ELSE "MaxTimePerRun" END,
        "MinExecutionsPerRun" = CASE WHEN p_data ? 'MinExecutionsPerRun' THEN (p_data->>'MinExecutionsPerRun')::INT ELSE "MinExecutionsPerRun" END,
        "MaxExecutionsPerRun" = CASE WHEN p_data ? 'MaxExecutionsPerRun' THEN (p_data->>'MaxExecutionsPerRun')::INT ELSE "MaxExecutionsPerRun" END,
        "StartingPayloadValidation" = CASE WHEN p_data ? 'StartingPayloadValidation' THEN (p_data->>'StartingPayloadValidation') ELSE "StartingPayloadValidation" END,
        "StartingPayloadValidationMode" = CASE WHEN p_data ? 'StartingPayloadValidationMode' THEN (p_data->>'StartingPayloadValidationMode') ELSE "StartingPayloadValidationMode" END,
        "DefaultPromptEffortLevel" = CASE WHEN p_data ? 'DefaultPromptEffortLevel' THEN (p_data->>'DefaultPromptEffortLevel')::INT ELSE "DefaultPromptEffortLevel" END,
        "ChatHandlingOption" = CASE WHEN p_data ? 'ChatHandlingOption' THEN (p_data->>'ChatHandlingOption') ELSE "ChatHandlingOption" END,
        "DefaultArtifactTypeID" = CASE WHEN p_data ? 'DefaultArtifactTypeID' THEN (p_data->>'DefaultArtifactTypeID')::UUID ELSE "DefaultArtifactTypeID" END,
        "OwnerUserID" = CASE WHEN p_data ? 'OwnerUserID' THEN (p_data->>'OwnerUserID')::UUID ELSE "OwnerUserID" END,
        "InvocationMode" = CASE WHEN p_data ? 'InvocationMode' THEN (p_data->>'InvocationMode') ELSE "InvocationMode" END,
        "ArtifactCreationMode" = CASE WHEN p_data ? 'ArtifactCreationMode' THEN (p_data->>'ArtifactCreationMode') ELSE "ArtifactCreationMode" END,
        "FunctionalRequirements" = CASE WHEN p_data ? 'FunctionalRequirements' THEN (p_data->>'FunctionalRequirements') ELSE "FunctionalRequirements" END,
        "TechnicalDesign" = CASE WHEN p_data ? 'TechnicalDesign' THEN (p_data->>'TechnicalDesign') ELSE "TechnicalDesign" END,
        "InjectNotes" = CASE WHEN p_data ? 'InjectNotes' THEN (p_data->>'InjectNotes')::BOOLEAN ELSE "InjectNotes" END,
        "MaxNotesToInject" = CASE WHEN p_data ? 'MaxNotesToInject' THEN (p_data->>'MaxNotesToInject')::INT ELSE "MaxNotesToInject" END,
        "NoteInjectionStrategy" = CASE WHEN p_data ? 'NoteInjectionStrategy' THEN (p_data->>'NoteInjectionStrategy') ELSE "NoteInjectionStrategy" END,
        "InjectExamples" = CASE WHEN p_data ? 'InjectExamples' THEN (p_data->>'InjectExamples')::BOOLEAN ELSE "InjectExamples" END,
        "MaxExamplesToInject" = CASE WHEN p_data ? 'MaxExamplesToInject' THEN (p_data->>'MaxExamplesToInject')::INT ELSE "MaxExamplesToInject" END,
        "ExampleInjectionStrategy" = CASE WHEN p_data ? 'ExampleInjectionStrategy' THEN (p_data->>'ExampleInjectionStrategy') ELSE "ExampleInjectionStrategy" END,
        "IsRestricted" = CASE WHEN p_data ? 'IsRestricted' THEN (p_data->>'IsRestricted')::BOOLEAN ELSE "IsRestricted" END,
        "MessageMode" = CASE WHEN p_data ? 'MessageMode' THEN (p_data->>'MessageMode') ELSE "MessageMode" END,
        "MaxMessages" = CASE WHEN p_data ? 'MaxMessages' THEN (p_data->>'MaxMessages')::INT ELSE "MaxMessages" END,
        "AttachmentStorageProviderID" = CASE WHEN p_data ? 'AttachmentStorageProviderID' THEN (p_data->>'AttachmentStorageProviderID')::UUID ELSE "AttachmentStorageProviderID" END,
        "AttachmentRootPath" = CASE WHEN p_data ? 'AttachmentRootPath' THEN (p_data->>'AttachmentRootPath') ELSE "AttachmentRootPath" END,
        "InlineStorageThresholdBytes" = CASE WHEN p_data ? 'InlineStorageThresholdBytes' THEN (p_data->>'InlineStorageThresholdBytes')::INT ELSE "InlineStorageThresholdBytes" END,
        "AgentTypePromptParams" = CASE WHEN p_data ? 'AgentTypePromptParams' THEN (p_data->>'AgentTypePromptParams') ELSE "AgentTypePromptParams" END,
        "ScopeConfig" = CASE WHEN p_data ? 'ScopeConfig' THEN (p_data->>'ScopeConfig') ELSE "ScopeConfig" END,
        "NoteRetentionDays" = CASE WHEN p_data ? 'NoteRetentionDays' THEN (p_data->>'NoteRetentionDays')::INT ELSE "NoteRetentionDays" END,
        "ExampleRetentionDays" = CASE WHEN p_data ? 'ExampleRetentionDays' THEN (p_data->>'ExampleRetentionDays')::INT ELSE "ExampleRetentionDays" END,
        "AutoArchiveEnabled" = CASE WHEN p_data ? 'AutoArchiveEnabled' THEN (p_data->>'AutoArchiveEnabled')::BOOLEAN ELSE "AutoArchiveEnabled" END,
        "RerankerConfiguration" = CASE WHEN p_data ? 'RerankerConfiguration' THEN (p_data->>'RerankerConfiguration') ELSE "RerankerConfiguration" END,
        "CategoryID" = CASE WHEN p_data ? 'CategoryID' THEN (p_data->>'CategoryID')::UUID ELSE "CategoryID" END,
        "AllowEphemeralClientTools" = CASE WHEN p_data ? 'AllowEphemeralClientTools' THEN (p_data->>'AllowEphemeralClientTools')::BOOLEAN ELSE "AllowEphemeralClientTools" END,
        "DefaultStorageAccountID" = CASE WHEN p_data ? 'DefaultStorageAccountID' THEN (p_data->>'DefaultStorageAccountID')::UUID ELSE "DefaultStorageAccountID" END,
        "SearchScopeAccess" = CASE WHEN p_data ? 'SearchScopeAccess' THEN (p_data->>'SearchScopeAccess') ELSE "SearchScopeAccess" END,
        "AcceptUnregisteredFiles" = CASE WHEN p_data ? 'AcceptUnregisteredFiles' THEN (p_data->>'AcceptUnregisteredFiles')::BOOLEAN ELSE "AcceptUnregisteredFiles" END,
        "DefaultCoAgentID" = CASE WHEN p_data ? 'DefaultCoAgentID' THEN (p_data->>'DefaultCoAgentID')::UUID ELSE "DefaultCoAgentID" END,
        "TypeConfiguration" = CASE WHEN p_data ? 'TypeConfiguration' THEN (p_data->>'TypeConfiguration') ELSE "TypeConfiguration" END,
        "AllowMemoryWrite" = CASE WHEN p_data ? 'AllowMemoryWrite' THEN (p_data->>'AllowMemoryWrite')::BOOLEAN ELSE "AllowMemoryWrite" END,
        "RecordingDefault" = CASE WHEN p_data ? 'RecordingDefault' THEN (p_data->>'RecordingDefault') ELSE "RecordingDefault" END,
        "RecordingStorageProviderID" = CASE WHEN p_data ? 'RecordingStorageProviderID' THEN (p_data->>'RecordingStorageProviderID')::UUID ELSE "RecordingStorageProviderID" END,
        "DefaultMediaCollectionID" = CASE WHEN p_data ? 'DefaultMediaCollectionID' THEN (p_data->>'DefaultMediaCollectionID')::UUID ELSE "DefaultMediaCollectionID" END,
        "SupportsPlanMode" = CASE WHEN p_data ? 'SupportsPlanMode' THEN (p_data->>'SupportsPlanMode')::BOOLEAN ELSE "SupportsPlanMode" END,
        "AcceptsSkills" = CASE WHEN p_data ? 'AcceptsSkills' THEN (p_data->>'AcceptsSkills') ELSE "AcceptsSkills" END,
        "SkillActivationMode" = CASE WHEN p_data ? 'SkillActivationMode' THEN (p_data->>'SkillActivationMode') ELSE "SkillActivationMode" END,
        "RequirePlanMode" = CASE WHEN p_data ? 'RequirePlanMode' THEN (p_data->>'RequirePlanMode')::BOOLEAN ELSE "RequirePlanMode" END,
        "ContextWindowMaxTokens" = CASE WHEN p_data ? 'ContextWindowMaxTokens' THEN (p_data->>'ContextWindowMaxTokens')::INT ELSE "ContextWindowMaxTokens" END,
        "CompactionTriggerPercent" = CASE WHEN p_data ? 'CompactionTriggerPercent' THEN (p_data->>'CompactionTriggerPercent')::INT ELSE "CompactionTriggerPercent" END,
        "CompactionTargetPercent" = CASE WHEN p_data ? 'CompactionTargetPercent' THEN (p_data->>'CompactionTargetPercent')::INT ELSE "CompactionTargetPercent" END,
        "ConversationSummaryPromptID" = CASE WHEN p_data ? 'ConversationSummaryPromptID' THEN (p_data->>'ConversationSummaryPromptID')::UUID ELSE "ConversationSummaryPromptID" END,
        "DeclareActionsAsNativeTools" = CASE WHEN p_data ? 'DeclareActionsAsNativeTools' THEN (p_data->>'DeclareActionsAsNativeTools')::BOOLEAN ELSE "DeclareActionsAsNativeTools" END,
        "MaxSubAgentConsultRounds" = CASE WHEN p_data ? 'MaxSubAgentConsultRounds' THEN (p_data->>'MaxSubAgentConsultRounds')::INT ELSE "MaxSubAgentConsultRounds" END,
        "Isolation" = CASE WHEN p_data ? 'Isolation' THEN (p_data->>'Isolation') ELSE "Isolation" END,
        "BaseAgentID" = CASE WHEN p_data ? 'BaseAgentID' THEN (p_data->>'BaseAgentID')::UUID ELSE "BaseAgentID" END,
        "InstantiationMode" = CASE WHEN p_data ? 'InstantiationMode' THEN (p_data->>'InstantiationMode') ELSE "InstantiationMode" END,
        "AdditionalInstructions" = CASE WHEN p_data ? 'AdditionalInstructions' THEN (p_data->>'AdditionalInstructions') ELSE "AdditionalInstructions" END,
        "IsPrimaryInstance" = CASE WHEN p_data ? 'IsPrimaryInstance' THEN (p_data->>'IsPrimaryInstance')::BOOLEAN ELSE "IsPrimaryInstance" END,
        "Configuration" = CASE WHEN p_data ? 'Configuration' THEN (p_data->>'Configuration') ELSE "Configuration" END,
        "AllowInFlightMemorySearch" = CASE WHEN p_data ? 'AllowInFlightMemorySearch' THEN (p_data->>'AllowInFlightMemorySearch')::BOOLEAN ELSE "AllowInFlightMemorySearch" END,
        "__mj_UpdatedAt" = NOW()
    WHERE
        "ID" = v_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwAIAgents"
    WHERE "ID" = v_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIAgent" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIAgent" TO "cdp_Integration";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIAgent" TO "cdp_UI";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIAgent table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_ai_agent"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_ai_agent" ON "__mj"."AIAgent";

CREATE TRIGGER "trg_update_ai_agent"
BEFORE UPDATE ON "__mj"."AIAgent"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_ai_agent"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: spDeleteAIAgent
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AIAgent
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAIAgent'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAIAgent"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
    v_rec RECORD;
BEGIN
    -- Cascade: Set MJ: AI Agent Actions.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentAction"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentAction"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Artifact Types records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentArtifactType"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentArtifactType"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Client Tools records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentClientTool"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentClientTool"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Co Agents records via CoAgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentCoAgent"
        WHERE "CoAgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentCoAgent"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Agent Co Agents.TargetAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentCoAgent"
        WHERE "TargetAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentCoAgent"
        SET "TargetAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Configurations records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentConfiguration"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentConfiguration"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Credentials records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentCredential"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentCredential"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Data Sources records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentDataSource"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentDataSource"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Examples records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentExample"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentExample"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Agent Learning Cycle Proposals.TargetAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentLearningCycleProposal"
        WHERE "TargetAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentLearningCycleProposal"
        SET "TargetAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Learning Cycles records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentLearningCycle"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentLearningCycle"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Modalities records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentModality"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentModality"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Agent Models.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentModel"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentModel"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agent Notes.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentNote"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentNote"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Permissions records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentPermission"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentPermission"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Personas records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentPersona"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentPersona"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Prompts records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentPrompt"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentPrompt"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Relationships records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentRelationship"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentRelationship"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Relationships records via SubAgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentRelationship"
        WHERE "SubAgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentRelationship"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Requests records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentRequest"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentRequest"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Rhythm Templates records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentRhythmTemplate"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentRhythmTemplate"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Rubrics records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentRubric"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentRubric"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Runs records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentRun"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentRun"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Search Scopes records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentSearchScope"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentSearchScope"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Sessions records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentSession"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentSession"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Skills records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentSkill"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentSkill"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Steps records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentStep"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentStep"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Agent Steps.SubAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentStep"
        WHERE "SubAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentStep"
        SET "SubAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Suggestions records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentSuggestion"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentSuggestion"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent User Policies records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentUserPolicy"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentUserPolicy"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Agents.ParentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgent"
        WHERE "ParentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgent"
        SET "ParentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agents.DefaultCoAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgent"
        WHERE "DefaultCoAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgent"
        SET "DefaultCoAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agents.BaseAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgent"
        WHERE "BaseAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgent"
        SET "BaseAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Bridge Agent Identities records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIBridgeAgentIdentity"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIBridgeAgentIdentity"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Prompt Runs.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptRun"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIPromptRun"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Result Cache.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIResultCache"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIResultCache"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Skill Sub Agents records via SubAgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AISkillSubAgent"
        WHERE "SubAgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAISkillSubAgent"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Actions.CreatedByAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Action"
        WHERE "CreatedByAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Action"
        SET "CreatedByAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Agent Channel Participants records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AgentChannelParticipant"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAgentChannelParticipant"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Conversation Details.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ConversationDetail"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."ConversationDetail"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Conversation Widget Instances records via PinnedAgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ConversationWidgetInstance"
        WHERE "PinnedAgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteConversationWidgetInstance"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Conversations.DefaultAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Conversation"
        WHERE "DefaultAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Conversation"
        SET "DefaultAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Entity Documents.ReasoningAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."EntityDocument"
        WHERE "ReasoningAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."EntityDocument"
        SET "ReasoningAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Interaction Events.ActorAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."InteractionEvent"
        WHERE "ActorAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."InteractionEvent"
        SET "ActorAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Interaction Offers.OfferedByAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."InteractionOffer"
        WHERE "OfferedByAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."InteractionOffer"
        SET "OfferedByAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Meeting Participants.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."MeetingParticipant"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."MeetingParticipant"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Record Processes.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."RecordProcess"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."RecordProcess"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Search Execution Logs.AIAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."SearchExecutionLog"
        WHERE "AIAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."SearchExecutionLog"
        SET "AIAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Tasks.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Task"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Task"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

    
    DELETE FROM "__mj"."AIAgent"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIAgent" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIAgent" TO "cdp_Integration";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIAgent" TO "cdp_UI";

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
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwApplications'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwApplications', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwApplications'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwApplications');
  END IF;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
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
    reloptions  TEXT[],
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, reloptions, depth)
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
      dc.reloptions,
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
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwApplications', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwApplications'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwApplications');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%_Unfiltered' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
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

        -- Cascade: Delete MJ: Metadata Overrides records via ApplicationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."MetadataOverride"
        WHERE "ApplicationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteMetadataOverride"(v_rec."ID");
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

-- Restore FORCE ROW LEVEL SECURITY on every __mj base table that had it before this migration.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN SELECT tbl FROM _mj_s4_0030_forced_rls
  LOOP
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', r.tbl);
  END LOOP;
END $$;
