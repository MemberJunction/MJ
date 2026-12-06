-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612061100__v6.3.x__WorkSurfaces_Permissions_And_RecordChanges_Hardening.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

ALTER TABLE __mj."UserWorkSurfacePreference"
  ADD COLUMN "AdminOptedInByUserID" UUID NULL CONSTRAINT "FK_UserWorkSurfacePreference_AdminOptedInByUser" REFERENCES __mj."User" (
    "ID"
  ),
  ADD COLUMN "AdminOptedInAt" TIMESTAMPTZ NULL,
  ADD COLUMN "UserOptedOutAt" TIMESTAMPTZ NULL
 /* ============================================================================= */ /* Chief of Staff Work Surfaces Hardening (F7, F8 & R1): */ /* Inline Owner-Only Permissions, RLS Filters, Record Changes Hygiene & */ /* Enterprise Admin Opt-In Transparency / Sticky User Opt-Out */ /* Amendment note for shipped Wave 9 migration */ /* V202612050900__v6.3.x__WorkSurfaces_And_WorkActivity: */ /* 1. Permissions & Record Changes (F7 & F8): V202612050900 created */ /*    WorkSurfaceType, UserWorkSurfacePreference, and WorkActivity with */ /*    CodeGen's default EntityPermission rows and TrackRecordChanges = 1, */ /*    relying on release-time metadata seed for owner-only permissions and */ /*    caching flags. This forward migration applies those controls inline so */ /*    any migrations-only database is hardened immediately. */ /* 2. Sponsor Ruling R1 (Enterprise Admin Opt-In Amendment): V202612050900's */ /*    header described UserWorkSurfacePreference as strictly self-only. Per */ /*    locked Sponsor Ruling R1, organization administrators (User.Type = 'Owner') */ /*    ARE permitted to opt users into Work Surfaces during enterprise rollouts */ /*    (while IsEnabled = 0 remains the safe creation default), subject to five */ /*    non-negotiable invariants enforced by this migration and server code: */ /*      a) Visible notice to the user naming WHO enabled it and WHEN */ /*         (server-managed AdminOptedInByUserID + AdminOptedInAt). */ /*      b) Sticky user opt-out (server-managed UserOptedOutAt): once a user */ /*         switches a surface off, an administrator cannot switch it back on */ /*         over their choice (ERR_USER_OPTED_OUT_STICKY); only the user can. */ /*      c) Durable audit record (AuditLogType 'Work Surface Admin Opt-In') */ /*         written for every admin opt-in. */ /*      d) Direct messages stay strictly per-person only (R3), and admins */ /*         cannot weaken owner exclusions or widen existing channel lists. */ /*      e) Zero administrator read access to MJ: Work Activities on both */ /*         SQL Server and PostgreSQL. */ /* Summary of changes in this migration: */ /* 1. (R1) Add server-managed AdminOptedInByUserID, AdminOptedInAt, and */ /*    UserOptedOutAt columns to UserWorkSurfacePreference. */ /* 2. (R1) Seed AuditLogType 'Work Surface Admin Opt-In' inline. */ /* 3. (F7) Seed owner-only RowLevelSecurityFilter rows and lock down */ /*    EntityPermission rows inline for WorkSurfaceType, */ /*    UserWorkSurfacePreference, and WorkActivity. */ /* 4. (F8) Set TrackRecordChanges = 0, AllowCaching = 0, and */ /*    TrustServerCacheCompletely = 0 on UserWorkSurfacePreference and */ /*    WorkActivity, and remove any pre-existing RecordChange rows (plus */ /*    referencing VersionLabelItem / RestoredFromID links). */ /* ============================================================================= */ /* ----------------------------------------------------------------------------- */ /* 1. (R1) Add server-managed admin opt-in notice & sticky user opt-out columns */ /* ----------------------------------------------------------------------------- */;

COMMENT ON COLUMN __mj."UserWorkSurfacePreference"."AdminOptedInByUserID" IS 'Server-managed FK to the organization administrator (User.Type = Owner) who enabled this work surface for the user during an enterprise rollout (R1); NULL when self-enabled or disabled.';

COMMENT ON COLUMN __mj."UserWorkSurfacePreference"."AdminOptedInAt" IS 'Server-managed UTC timestamp when an organization administrator enabled this work surface for the user (R1); displayed in the user-facing notice.';

COMMENT ON COLUMN __mj."UserWorkSurfacePreference"."UserOptedOutAt" IS 'Server-managed UTC timestamp stamped when the owning user explicitly switches this work surface off (R1 sticky opt-out). While non-NULL, administrators cannot re-enable this surface; cleared only when the user re-enables it themselves.';

/* ----------------------------------------------------------------------------- */
/* 2. (R1) Seed AuditLogType 'Work Surface Admin Opt-In' inline */
/* ----------------------------------------------------------------------------- */
INSERT INTO __mj."AuditLogType" (
  "ID",
  "Name",
  "Description"
)
SELECT
  'C4100003-8A2B-4E91-9D31-000000000001',
  'Work Surface Admin Opt-In',
  'Logged when an organization administrator (Owner) enables a Work Surface for another user during enterprise rollout (R1). Details JSON captures adminUserId, targetUserId, workSurfaceTypeId, preferenceId, and optedInAt.'
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."AuditLogType"
    WHERE
      "ID" = 'C4100003-8A2B-4E91-9D31-000000000001'
      OR "Name" = 'Work Surface Admin Opt-In'
  );

/* ----------------------------------------------------------------------------- */
/* 3. (F7) Seed owner-only RowLevelSecurityFilter rows inline */
/* ----------------------------------------------------------------------------- */
INSERT INTO __mj."RowLevelSecurityFilter" (
  "ID",
  "Name",
  "Description",
  "FilterText",
  "PlatformVariants"
)
SELECT
  'A2E5F3D9-4B78-4F62-9C83-7F5D2B0A8142',
  'UI: User Work Surface Preferences - Owner Rows',
  'Restricts UserWorkSurfacePreference rows strictly to the owning user.',
  '[UserID] = ''{{UserID}}''',
  '{"FilterText":{"postgresql":"\"UserID\" = ''{{UserID}}''"},"_meta":{"translatedBy":"generator","sourceDialect":"sqlserver","verified":true}}'
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."RowLevelSecurityFilter"
    WHERE
      "ID" = 'A2E5F3D9-4B78-4F62-9C83-7F5D2B0A8142'
      OR "Name" = 'UI: User Work Surface Preferences - Owner Rows'
  );
INSERT INTO __mj."RowLevelSecurityFilter" (
  "ID",
  "Name",
  "Description",
  "FilterText",
  "PlatformVariants"
)
SELECT
  'B3F604EA-5C89-4073-AD94-806E3C1B9253',
  'UI: Work Activities - Owner Rows',
  'Restricts WorkActivity rows strictly to the owning user with zero administrator read path.',
  '[OwnerUserID] = ''{{UserID}}''',
  '{"FilterText":{"postgresql":"\"OwnerUserID\" = ''{{UserID}}''"},"_meta":{"translatedBy":"generator","sourceDialect":"sqlserver","verified":true}}'
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."RowLevelSecurityFilter"
    WHERE
      "ID" = 'B3F604EA-5C89-4073-AD94-806E3C1B9253'
      OR "Name" = 'UI: Work Activities - Owner Rows'
  );

/* ----------------------------------------------------------------------------- */
/* 2. (F7) Lock down EntityPermission rows inline for all three entities */
/* ----------------------------------------------------------------------------- */
/* MJ: Work Surface Types (D51BB773-621F-4C0B-A945-0B284F9D2055) */
UPDATE __mj."EntityPermission" SET "CanRead" = TRUE, "CanCreate" = FALSE, "CanUpdate" = FALSE, "CanDelete" = FALSE
WHERE
  "EntityID" = 'D51BB773-621F-4C0B-A945-0B284F9D2055'
  AND "Type" = 'Allow'
  AND "RoleID" IN (
    SELECT
      "ID"
    FROM __mj."Role"
    WHERE
      "Name" IN ('UI', 'Integration')
  );
UPDATE __mj."EntityPermission" SET "CanRead" = TRUE, "CanCreate" = TRUE, "CanUpdate" = TRUE, "CanDelete" = FALSE
WHERE
  "EntityID" = 'D51BB773-621F-4C0B-A945-0B284F9D2055'
  AND "Type" = 'Allow'
  AND "RoleID" IN (
    SELECT
      "ID"
    FROM __mj."Role"
    WHERE
      "Name" = 'Developer'
  );
/* MJ: User Work Surface Preferences (FE0748AD-CE46-4B79-AAAC-BD39B752F581) */
UPDATE __mj."EntityPermission" SET "CanRead" = TRUE, "CanCreate" = TRUE, "CanUpdate" = TRUE, "CanDelete" = TRUE, "ReadRLSFilterID" = (
  SELECT
    "ID"
  FROM __mj."RowLevelSecurityFilter"
  WHERE
    "ID" = 'A2E5F3D9-4B78-4F62-9C83-7F5D2B0A8142'
    OR "Name" = 'UI: User Work Surface Preferences - Owner Rows'
  LIMIT 1
), "CreateRLSFilterID" = (
  SELECT
    "ID"
  FROM __mj."RowLevelSecurityFilter"
  WHERE
    "ID" = 'A2E5F3D9-4B78-4F62-9C83-7F5D2B0A8142'
    OR "Name" = 'UI: User Work Surface Preferences - Owner Rows'
  LIMIT 1
), "UpdateRLSFilterID" = (
  SELECT
    "ID"
  FROM __mj."RowLevelSecurityFilter"
  WHERE
    "ID" = 'A2E5F3D9-4B78-4F62-9C83-7F5D2B0A8142'
    OR "Name" = 'UI: User Work Surface Preferences - Owner Rows'
  LIMIT 1
), "DeleteRLSFilterID" = (
  SELECT
    "ID"
  FROM __mj."RowLevelSecurityFilter"
  WHERE
    "ID" = 'A2E5F3D9-4B78-4F62-9C83-7F5D2B0A8142'
    OR "Name" = 'UI: User Work Surface Preferences - Owner Rows'
  LIMIT 1
)
WHERE
  "EntityID" = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'
  AND "Type" = 'Allow'
  AND "RoleID" IN (
    SELECT
      "ID"
    FROM __mj."Role"
    WHERE
      "Name" = 'UI'
  );
UPDATE __mj."EntityPermission" SET "CanRead" = FALSE, "CanCreate" = FALSE, "CanUpdate" = FALSE, "CanDelete" = FALSE, "ReadRLSFilterID" = NULL, "CreateRLSFilterID" = NULL, "UpdateRLSFilterID" = NULL, "DeleteRLSFilterID" = NULL
WHERE
  "EntityID" = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'
  AND "Type" = 'Allow'
  AND "RoleID" IN (
    SELECT
      "ID"
    FROM __mj."Role"
    WHERE
      "Name" IN ('Developer', 'Integration')
  );
/* MJ: Work Activities (C3438C1A-E6C6-44D2-8B6B-C121681388A2) */
UPDATE __mj."EntityPermission" SET "CanRead" = TRUE, "CanCreate" = FALSE, "CanUpdate" = TRUE, "CanDelete" = TRUE, "ReadRLSFilterID" = (
  SELECT
    "ID"
  FROM __mj."RowLevelSecurityFilter"
  WHERE
    "ID" = 'B3F604EA-5C89-4073-AD94-806E3C1B9253'
    OR "Name" = 'UI: Work Activities - Owner Rows'
  LIMIT 1
), "CreateRLSFilterID" = NULL, "UpdateRLSFilterID" = (
  SELECT
    "ID"
  FROM __mj."RowLevelSecurityFilter"
  WHERE
    "ID" = 'B3F604EA-5C89-4073-AD94-806E3C1B9253'
    OR "Name" = 'UI: Work Activities - Owner Rows'
  LIMIT 1
), "DeleteRLSFilterID" = (
  SELECT
    "ID"
  FROM __mj."RowLevelSecurityFilter"
  WHERE
    "ID" = 'B3F604EA-5C89-4073-AD94-806E3C1B9253'
    OR "Name" = 'UI: Work Activities - Owner Rows'
  LIMIT 1
)
WHERE
  "EntityID" = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'
  AND "Type" = 'Allow'
  AND "RoleID" IN (
    SELECT
      "ID"
    FROM __mj."Role"
    WHERE
      "Name" = 'UI'
  );
UPDATE __mj."EntityPermission" SET "CanRead" = FALSE, "CanCreate" = FALSE, "CanUpdate" = FALSE, "CanDelete" = FALSE, "ReadRLSFilterID" = NULL, "CreateRLSFilterID" = NULL, "UpdateRLSFilterID" = NULL, "DeleteRLSFilterID" = NULL
WHERE
  "EntityID" = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'
  AND "Type" = 'Allow'
  AND "RoleID" IN (
    SELECT
      "ID"
    FROM __mj."Role"
    WHERE
      "Name" IN ('Developer', 'Integration')
  );
/* Ensure System role has full CRUD on all three entities */
INSERT INTO __mj."EntityPermission" (
  "ID",
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete"
)
SELECT
  'C4100002-8A2B-4E91-9D31-000000000001',
  'D51BB773-621F-4C0B-A945-0B284F9D2055',
  "r"."ID",
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE
FROM __mj."Role" AS "r"
WHERE
  "r"."Name" = 'System'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission" AS "ep"
    WHERE
      "ep"."EntityID" = 'D51BB773-621F-4C0B-A945-0B284F9D2055'
      AND "ep"."RoleID" = "r"."ID"
      AND "ep"."Type" = 'Allow'
  );
INSERT INTO __mj."EntityPermission" (
  "ID",
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete"
)
SELECT
  'C4100002-8A2B-4E91-9D31-000000000002',
  'FE0748AD-CE46-4B79-AAAC-BD39B752F581',
  "r"."ID",
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE
FROM __mj."Role" AS "r"
WHERE
  "r"."Name" = 'System'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission" AS "ep"
    WHERE
      "ep"."EntityID" = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'
      AND "ep"."RoleID" = "r"."ID"
      AND "ep"."Type" = 'Allow'
  );
INSERT INTO __mj."EntityPermission" (
  "ID",
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete"
)
SELECT
  'C4100002-8A2B-4E91-9D31-000000000003',
  'C3438C1A-E6C6-44D2-8B6B-C121681388A2',
  "r"."ID",
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE
FROM __mj."Role" AS "r"
WHERE
  "r"."Name" = 'System'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission" AS "ep"
    WHERE
      "ep"."EntityID" = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'
      AND "ep"."RoleID" = "r"."ID"
      AND "ep"."Type" = 'Allow'
  );

/* ----------------------------------------------------------------------------- */
/* 4. (F8) Disable Record Changes & server caching and purge pre-existing rows */
/* ----------------------------------------------------------------------------- */
UPDATE __mj."Entity" SET "TrackRecordChanges" = FALSE, "AllowCaching" = FALSE, "TrustServerCacheCompletely" = FALSE
WHERE
  "ID" IN ('FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2');
DELETE FROM __mj."VersionLabelItem"
WHERE
  "RecordChangeID" IN (
    SELECT
      "ID"
    FROM __mj."RecordChange"
    WHERE
      "EntityID" IN ('FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2')
  );
UPDATE __mj."RecordChange" SET "RestoredFromID" = NULL
WHERE
  "RestoredFromID" IN (
    SELECT
      "ID"
    FROM __mj."RecordChange"
    WHERE
      "EntityID" IN ('FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2')
  );
DELETE FROM __mj."RecordChange"
WHERE
  "EntityID" IN ('FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2');

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '775f371f-1761-4b73-86d3-31fab2f4219c' OR ("EntityID" = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND "Name" = 'AdminOptedInByUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('775f371f-1761-4b73-86d3-31fab2f4219c', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' /* Entity: MJ: User Work Surface Preferences */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'), 'AdminOptedInByUserID', 'Admin Opted In By User ID', 'Server-managed FK to the organization administrator (User.Type = Owner) who enabled this work surface for the user during an enterprise rollout (R1); NULL when self-enabled or disabled.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '092daccc-be42-4ab1-8d04-926f18aadea6' OR ("EntityID" = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND "Name" = 'AdminOptedInAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('092daccc-be42-4ab1-8d04-926f18aadea6', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' /* Entity: MJ: User Work Surface Preferences */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'), 'AdminOptedInAt', 'Admin Opted In At', 'Server-managed UTC timestamp when an organization administrator enabled this work surface for the user (R1); displayed in the user-facing notice.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd03bb883-50ed-49c7-96f2-79d75a322f8c' OR ("EntityID" = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND "Name" = 'UserOptedOutAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d03bb883-50ed-49c7-96f2-79d75a322f8c', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' /* Entity: MJ: User Work Surface Preferences */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'), 'UserOptedOutAt', 'User Opted Out At', 'Server-managed UTC timestamp stamped when the owning user explicitly switches this work surface off (R1 sticky opt-out). While non-NULL, administrators cannot re-enable this surface; cleared only when the user re-enables it themselves.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '0d75cd0f-f684-4d77-8899-6a91e03acbe1' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND "RelatedEntityJoinField" = 'AdminOptedInByUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0d75cd0f-f684-4d77-8899-6a91e03acbe1', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'AdminOptedInByUserID', 'One To Many', TRUE, TRUE, 165, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2eb1a6fc-8b08-429d-b8a9-db451c920501' OR ("EntityID" = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND "Name" = 'AdminOptedInByUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2eb1a6fc-8b08-429d-b8a9-db451c920501', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' /* Entity: MJ: User Work Surface Preferences */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'), 'AdminOptedInByUser', 'Admin Opted In By User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Work Surface Preferences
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
          AND t.relname = 'UserWorkSurfacePreference'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_user_work_surface_preference_user_id"
            ON "__mj"."UserWorkSurfacePreference" ("UserID");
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
          AND t.relname = 'UserWorkSurfacePreference'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'WorkSurfaceTypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_user_work_surface_preference_work_surface_type"
            ON "__mj"."UserWorkSurfacePreference" ("WorkSurfaceTypeID");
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
          AND t.relname = 'UserWorkSurfacePreference'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserConnectedAccountID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_user_work_surface_preference_user_connected_ac"
            ON "__mj"."UserWorkSurfacePreference" ("UserConnectedAccountID");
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
          AND t.relname = 'UserWorkSurfacePreference'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'SubscriptionID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_user_work_surface_preference_subscription_id"
            ON "__mj"."UserWorkSurfacePreference" ("SubscriptionID");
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
          AND t.relname = 'UserWorkSurfacePreference'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AdminOptedInByUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_user_work_surface_preference_admin_opted_in_by"
            ON "__mj"."UserWorkSurfacePreference" ("AdminOptedInByUserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Work Surface Preferences
-- Item: vwUserWorkSurfacePreferences
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: User Work Surface Preferences
-----               SCHEMA:      __mj
-----               BASE TABLE:  UserWorkSurfacePreference
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwUserWorkSurfacePreferences"
AS
SELECT
    u.*,
    MJUser_UserID."Name" AS "User",
    MJWorkSurfaceType_WorkSurfaceTypeID."Name" AS "WorkSurfaceType",
    MJCommunicationSubscription_SubscriptionID."AddressOrMailbox" AS "Subscription",
    MJUser_AdminOptedInByUserID."Name" AS "AdminOptedInByUser"
FROM
    "__mj"."UserWorkSurfacePreference" AS u
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_UserID
  ON
    "u"."UserID" = MJUser_UserID."ID"
LEFT OUTER JOIN
    "__mj"."WorkSurfaceType" AS MJWorkSurfaceType_WorkSurfaceTypeID
  ON
    "u"."WorkSurfaceTypeID" = MJWorkSurfaceType_WorkSurfaceTypeID."ID"
LEFT OUTER JOIN
    "__mj"."CommunicationSubscription" AS MJCommunicationSubscription_SubscriptionID
  ON
    "u"."SubscriptionID" = MJCommunicationSubscription_SubscriptionID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_AdminOptedInByUserID
  ON
    "u"."AdminOptedInByUserID" = MJUser_AdminOptedInByUserID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwUserWorkSurfacePreferences'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwUserWorkSurfacePreferences', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwUserWorkSurfacePreferences'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwUserWorkSurfacePreferences');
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
        AND tc.relname = 'vwUserWorkSurfacePreferences'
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
                           AND tc.relname = 'vwUserWorkSurfacePreferences'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwUserWorkSurfacePreferences" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwUserWorkSurfacePreferences', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwUserWorkSurfacePreferences'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwUserWorkSurfacePreferences');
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
GRANT SELECT ON "__mj"."vwUserWorkSurfacePreferences" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwUserWorkSurfacePreferences" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwUserWorkSurfacePreferences" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Work Surface Preferences
-- Item: spCreateUserWorkSurfacePreference
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR UserWorkSurfacePreference
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateUserWorkSurfacePreference'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateUserWorkSurfacePreference"(
    p_id UUID DEFAULT NULL,
    p_userid UUID DEFAULT NULL,
    p_worksurfacetypeid UUID DEFAULT NULL,
    p_userconnectedaccountid_clear boolean DEFAULT false,
    p_userconnectedaccountid UUID DEFAULT NULL,
    p_isenabled BOOLEAN DEFAULT NULL,
    p_includedirectmessages BOOLEAN DEFAULT NULL,
    p_selectedchannelsjson_clear boolean DEFAULT false,
    p_selectedchannelsjson TEXT DEFAULT NULL,
    p_exclusionsjson_clear boolean DEFAULT false,
    p_exclusionsjson TEXT DEFAULT NULL,
    p_dailycostcapusd decimal(10, 4) DEFAULT NULL,
    p_dailyspendusd decimal(10, 4) DEFAULT NULL,
    p_dailyspenddate_clear boolean DEFAULT false,
    p_dailyspenddate date DEFAULT NULL,
    p_synccursor_clear boolean DEFAULT false,
    p_synccursor varchar(1000) DEFAULT NULL,
    p_subscriptionid_clear boolean DEFAULT false,
    p_subscriptionid UUID DEFAULT NULL,
    p_lastsyncedat_clear boolean DEFAULT false,
    p_lastsyncedat TIMESTAMPTZ DEFAULT NULL,
    p_lasterror_clear boolean DEFAULT false,
    p_lasterror TEXT DEFAULT NULL,
    p_adminoptedinat_clear boolean DEFAULT false,
    p_adminoptedinat TIMESTAMPTZ DEFAULT NULL,
    p_useroptedoutat_clear boolean DEFAULT false,
    p_useroptedoutat TIMESTAMPTZ DEFAULT NULL,
    p_adminoptedinbyuserid_clear boolean DEFAULT false,
    p_adminoptedinbyuserid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwUserWorkSurfacePreferences" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."UserWorkSurfacePreference"
        (
            "ID",
            "UserID",
                "WorkSurfaceTypeID",
                "UserConnectedAccountID",
                "IsEnabled",
                "IncludeDirectMessages",
                "SelectedChannelsJSON",
                "ExclusionsJSON",
                "DailyCostCapUSD",
                "DailySpendUSD",
                "DailySpendDate",
                "SyncCursor",
                "SubscriptionID",
                "LastSyncedAt",
                "LastError",
                "AdminOptedInAt",
                "UserOptedOutAt",
                "AdminOptedInByUserID"
        )
    VALUES
        (
            v_new_id,
            p_userid,
                p_worksurfacetypeid,
                CASE WHEN p_userconnectedaccountid_clear = true THEN NULL ELSE COALESCE(p_userconnectedaccountid, NULL) END,
                COALESCE(p_isenabled, FALSE),
                COALESCE(p_includedirectmessages, FALSE),
                CASE WHEN p_selectedchannelsjson_clear = true THEN NULL ELSE COALESCE(p_selectedchannelsjson, NULL) END,
                CASE WHEN p_exclusionsjson_clear = true THEN NULL ELSE COALESCE(p_exclusionsjson, NULL) END,
                COALESCE(p_dailycostcapusd, 1.0000),
                COALESCE(p_dailyspendusd, 0.0000),
                CASE WHEN p_dailyspenddate_clear = true THEN NULL ELSE COALESCE(p_dailyspenddate, NULL) END,
                CASE WHEN p_synccursor_clear = true THEN NULL ELSE COALESCE(p_synccursor, NULL) END,
                CASE WHEN p_subscriptionid_clear = true THEN NULL ELSE COALESCE(p_subscriptionid, NULL) END,
                CASE WHEN p_lastsyncedat_clear = true THEN NULL ELSE COALESCE(p_lastsyncedat, NULL) END,
                CASE WHEN p_lasterror_clear = true THEN NULL ELSE COALESCE(p_lasterror, NULL) END,
                CASE WHEN p_adminoptedinat_clear = true THEN NULL ELSE COALESCE(p_adminoptedinat, NULL) END,
                CASE WHEN p_useroptedoutat_clear = true THEN NULL ELSE COALESCE(p_useroptedoutat, NULL) END,
                CASE WHEN p_adminoptedinbyuserid_clear = true THEN NULL ELSE COALESCE(p_adminoptedinbyuserid, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwUserWorkSurfacePreferences"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateUserWorkSurfacePreference" TO "cdp_UI";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Work Surface Preferences
-- Item: spUpdateUserWorkSurfacePreference
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR UserWorkSurfacePreference
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateUserWorkSurfacePreference'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateUserWorkSurfacePreference"(
    p_id UUID,
    p_userid UUID DEFAULT NULL,
    p_worksurfacetypeid UUID DEFAULT NULL,
    p_userconnectedaccountid_clear boolean DEFAULT false,
    p_userconnectedaccountid UUID DEFAULT NULL,
    p_isenabled BOOLEAN DEFAULT NULL,
    p_includedirectmessages BOOLEAN DEFAULT NULL,
    p_selectedchannelsjson_clear boolean DEFAULT false,
    p_selectedchannelsjson TEXT DEFAULT NULL,
    p_exclusionsjson_clear boolean DEFAULT false,
    p_exclusionsjson TEXT DEFAULT NULL,
    p_dailycostcapusd decimal(10, 4) DEFAULT NULL,
    p_dailyspendusd decimal(10, 4) DEFAULT NULL,
    p_dailyspenddate_clear boolean DEFAULT false,
    p_dailyspenddate date DEFAULT NULL,
    p_synccursor_clear boolean DEFAULT false,
    p_synccursor varchar(1000) DEFAULT NULL,
    p_subscriptionid_clear boolean DEFAULT false,
    p_subscriptionid UUID DEFAULT NULL,
    p_lastsyncedat_clear boolean DEFAULT false,
    p_lastsyncedat TIMESTAMPTZ DEFAULT NULL,
    p_lasterror_clear boolean DEFAULT false,
    p_lasterror TEXT DEFAULT NULL,
    p_adminoptedinat_clear boolean DEFAULT false,
    p_adminoptedinat TIMESTAMPTZ DEFAULT NULL,
    p_useroptedoutat_clear boolean DEFAULT false,
    p_useroptedoutat TIMESTAMPTZ DEFAULT NULL,
    p_adminoptedinbyuserid_clear boolean DEFAULT false,
    p_adminoptedinbyuserid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwUserWorkSurfacePreferences" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."UserWorkSurfacePreference"
    SET
        "UserID" = COALESCE(p_userid, "UserID"),
        "WorkSurfaceTypeID" = COALESCE(p_worksurfacetypeid, "WorkSurfaceTypeID"),
        "UserConnectedAccountID" = CASE WHEN p_userconnectedaccountid_clear = true THEN NULL ELSE COALESCE(p_userconnectedaccountid, "UserConnectedAccountID") END,
        "IsEnabled" = COALESCE(p_isenabled, "IsEnabled"),
        "IncludeDirectMessages" = COALESCE(p_includedirectmessages, "IncludeDirectMessages"),
        "SelectedChannelsJSON" = CASE WHEN p_selectedchannelsjson_clear = true THEN NULL ELSE COALESCE(p_selectedchannelsjson, "SelectedChannelsJSON") END,
        "ExclusionsJSON" = CASE WHEN p_exclusionsjson_clear = true THEN NULL ELSE COALESCE(p_exclusionsjson, "ExclusionsJSON") END,
        "DailyCostCapUSD" = COALESCE(p_dailycostcapusd, "DailyCostCapUSD"),
        "DailySpendUSD" = COALESCE(p_dailyspendusd, "DailySpendUSD"),
        "DailySpendDate" = CASE WHEN p_dailyspenddate_clear = true THEN NULL ELSE COALESCE(p_dailyspenddate, "DailySpendDate") END,
        "SyncCursor" = CASE WHEN p_synccursor_clear = true THEN NULL ELSE COALESCE(p_synccursor, "SyncCursor") END,
        "SubscriptionID" = CASE WHEN p_subscriptionid_clear = true THEN NULL ELSE COALESCE(p_subscriptionid, "SubscriptionID") END,
        "LastSyncedAt" = CASE WHEN p_lastsyncedat_clear = true THEN NULL ELSE COALESCE(p_lastsyncedat, "LastSyncedAt") END,
        "LastError" = CASE WHEN p_lasterror_clear = true THEN NULL ELSE COALESCE(p_lasterror, "LastError") END,
        "AdminOptedInAt" = CASE WHEN p_adminoptedinat_clear = true THEN NULL ELSE COALESCE(p_adminoptedinat, "AdminOptedInAt") END,
        "UserOptedOutAt" = CASE WHEN p_useroptedoutat_clear = true THEN NULL ELSE COALESCE(p_useroptedoutat, "UserOptedOutAt") END,
        "AdminOptedInByUserID" = CASE WHEN p_adminoptedinbyuserid_clear = true THEN NULL ELSE COALESCE(p_adminoptedinbyuserid, "AdminOptedInByUserID") END,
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
    SELECT * FROM "__mj"."vwUserWorkSurfacePreferences"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateUserWorkSurfacePreference" TO "cdp_UI";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the UserWorkSurfacePreference table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_user_work_surface_preference"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_user_work_surface_preference" ON "__mj"."UserWorkSurfacePreference";

CREATE TRIGGER "trg_update_user_work_surface_preference"
BEFORE UPDATE ON "__mj"."UserWorkSurfacePreference"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_user_work_surface_preference"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Work Surface Preferences
-- Item: spDeleteUserWorkSurfacePreference
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR UserWorkSurfacePreference
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteUserWorkSurfacePreference'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteUserWorkSurfacePreference"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."UserWorkSurfacePreference"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteUserWorkSurfacePreference" TO "cdp_UI";
