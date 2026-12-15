-- @mj-pg-provenance: split-bake v1 source=V202612150625__v6.3.x__MeetingRecordingSegment_And_RLS.sql source-sha256=804623e1c6c550ee1d21b4f0d787b50fa46550c3e2b58a927c7d274e74b5f9af mode=needs-hand-rebaked
-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612150625__v6.3.x__MeetingRecordingSegment_And_RLS.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

-- ╔══ CONVERSION GAPS — resolve before relying on this migration ══╗
-- UNHANDLED BY THE AST TRANSPILER (13 statement(s)):
--   [1] (sp_addextendedproperty) EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'Ordered
--   [2] (sp_addextendedproperty) EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'FK to t
--   [3] (sp_addextendedproperty) EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'Optiona
--   [4] (sp_addextendedproperty) EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'Unique
--   [5] (sp_addextendedproperty) EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'1-based
--   [6] (sp_addextendedproperty) EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'LiveKit
--   [7] (sp_addextendedproperty) EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'Lifecyc
--   [8] (sp_addextendedproperty) EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'Timesta
--   [9] (sp_addextendedproperty) EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'Timesta
--   [10] (sp_addextendedproperty) EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'Recorde
--   [11] (sp_addextendedproperty) EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'Output
--   [12] (sp_addextendedproperty) EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'MIME ty
--   [13] (sp_addextendedproperty) EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'Diagnos
--   Each statement above was REPORTED, not silently dropped — port it manually.
-- ╚════════════════════════════════════════════════════════════════╝

/*
 * Migration: MeetingRecordingSegment Table and Native RLS Support (D4)
 *
 * Adds __mj.MeetingRecordingSegment to support multi-segment pause/resume cloud recording,
 * AudioOnly/Composite/PerTrack recording modes, idempotent LiveKit egress_ended registration
 * (via unique EgressID), and ordered post-meeting playlist replay under strict host/participant RLS.
 */
/* ============================================================================= */
/* 1. Create MeetingRecordingSegment table (CodeGen adds __mj_CreatedAt/__mj_UpdatedAt) */
/* ============================================================================= */
CREATE TABLE __mj."MeetingRecordingSegment" (
  "ID" UUID NOT NULL DEFAULT GEN_RANDOM_UUID() CONSTRAINT "PK_MeetingRecordingSegment" PRIMARY KEY,
  "MeetingID" UUID NOT NULL CONSTRAINT "FK_MeetingRecordingSegment_Meeting" REFERENCES __mj."Meeting" (
    "ID"
  ),
  "FileID" UUID NULL CONSTRAINT "FK_MeetingRecordingSegment_File" REFERENCES __mj."File" (
    "ID"
  ),
  "EgressID" VARCHAR(200) NOT NULL,
  "SegmentIndex" INT NOT NULL CONSTRAINT "CK_MeetingRecordingSegment_SegmentIndex" CHECK ("SegmentIndex" >= 1),
  "RecordingMode" VARCHAR(20) NOT NULL DEFAULT 'Composite' CONSTRAINT "CK_MeetingRecordingSegment_RecordingMode" CHECK ("RecordingMode" IN ('Composite', 'AudioOnly', 'PerTrack')),
  "Status" VARCHAR(20) NOT NULL DEFAULT 'Recording' CONSTRAINT "CK_MeetingRecordingSegment_Status" CHECK ("Status" IN ('Recording', 'Processing', 'Ready', 'Failed')),
  "StartedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "EndedAt" TIMESTAMPTZ NULL,
  "DurationSeconds" INT NULL CONSTRAINT "CK_MeetingRecordingSegment_Duration" CHECK ("DurationSeconds" IS NULL OR "DurationSeconds" >= 0),
  "FileSizeBytes" BIGINT NULL CONSTRAINT "CK_MeetingRecordingSegment_FileSize" CHECK ("FileSizeBytes" IS NULL OR "FileSizeBytes" >= 0),
  "MimeType" VARCHAR(100) NULL,
  "ErrorMessage" TEXT NULL,
  CONSTRAINT "UQ_MeetingRecordingSegment_MeetingID_SegmentIndex" UNIQUE NULLS NOT DISTINCT (
    "MeetingID",
    "SegmentIndex"
  ),
  CONSTRAINT "UQ_MeetingRecordingSegment_EgressID" UNIQUE NULLS NOT DISTINCT (
    "EgressID"
  )
);

CREATE INDEX "IX_MeetingRecordingSegment_MeetingID" ON __mj."MeetingRecordingSegment"("MeetingID");

CREATE INDEX "IX_MeetingRecordingSegment_FileID" ON __mj."MeetingRecordingSegment"("FileID")
WHERE
  NOT "FileID" IS NULL;

COMMENT ON TABLE __mj."MeetingRecordingSegment" IS 'Ordered cloud recording segments produced by LiveKit egress runs for a meeting, supporting pause/resume multi-segment replay and idempotent webhook registration.';
COMMENT ON COLUMN __mj."MeetingRecordingSegment"."MeetingID" IS 'FK to the Meeting that owns this recording segment.';
COMMENT ON COLUMN __mj."MeetingRecordingSegment"."FileID" IS 'Optional FK to the MJ: Files record created once egress completes and registers the output media.';
COMMENT ON COLUMN __mj."MeetingRecordingSegment"."EgressID" IS 'Unique LiveKit egress identifier used to correlate pause/resume runs and enforce idempotent egress_ended webhook processing.';
COMMENT ON COLUMN __mj."MeetingRecordingSegment"."SegmentIndex" IS '1-based chronological segment ordinal within the meeting recording playlist.';
COMMENT ON COLUMN __mj."MeetingRecordingSegment"."RecordingMode" IS 'LiveKit egress capture mode: Composite (audio+video), AudioOnly, or PerTrack.';
COMMENT ON COLUMN __mj."MeetingRecordingSegment"."Status" IS 'Lifecycle status of the recording segment: Recording, Processing, Ready, or Failed.';
COMMENT ON COLUMN __mj."MeetingRecordingSegment"."StartedAt" IS 'Timestamp with offset when this recording segment began capturing.';
COMMENT ON COLUMN __mj."MeetingRecordingSegment"."EndedAt" IS 'Timestamp with offset when this recording segment finished or failed.';
COMMENT ON COLUMN __mj."MeetingRecordingSegment"."DurationSeconds" IS 'Recorded duration of this segment in whole seconds.';
COMMENT ON COLUMN __mj."MeetingRecordingSegment"."FileSizeBytes" IS 'Output media file size in bytes as reported by LiveKit egress.';
COMMENT ON COLUMN __mj."MeetingRecordingSegment"."MimeType" IS 'MIME type of the recorded segment media (e.g., video/mp4 or audio/mp4).';
COMMENT ON COLUMN __mj."MeetingRecordingSegment"."ErrorMessage" IS 'Diagnostic error message populated when Status is Failed.';


/* ============================================================================= */
/* CodeGen Output for MJ: Meeting Recording Segments */
/* ============================================================================= */
/* SQL generated to create new entity MJ: Meeting Recording Segments */
INSERT INTO __mj."Entity" (
  "ID",
  "Name",
  "DisplayName",
  "Description",
  "NameSuffix",
  "BaseTable",
  "BaseView",
  "SchemaName",
  "IncludeInAPI",
  "AllowUserSearchAPI",
  "AllowCaching",
  "TrackRecordChanges",
  "AuditRecordAccess",
  "AuditViewRuns",
  "AllowAllRowsAPI",
  "AllowCreateAPI",
  "AllowUpdateAPI",
  "AllowDeleteAPI",
  "UserViewMaxRows",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '32b37498-8c27-4240-a557-c046af0f91c1',
    'MJ: Meeting Recording Segments',
    'Meeting Recording Segments',
    'Ordered cloud recording segments produced by LiveKit egress runs for a meeting, supporting pause/resume multi-segment replay and idempotent webhook registration.',
    NULL,
    'MeetingRecordingSegment',
    'vwMeetingRecordingSegments',
    '__mj',
    TRUE,
    TRUE,
    TRUE,
    TRUE,
    FALSE,
    FALSE,
    FALSE,
    TRUE,
    TRUE,
    TRUE,
    1000,
    NOW(),
    NOW()
  );
/* SQL generated to add entity MJ: Meeting Recording Segments to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO __mj."ApplicationEntity" (
  "ApplicationID",
  "EntityID",
  "Sequence",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E',
    '32b37498-8c27-4240-a557-c046af0f91c1',
    (
      SELECT
        COALESCE(MAX("Sequence"), 0) + 1
      FROM __mj."ApplicationEntity"
      WHERE
        "ApplicationID" = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'
    ),
    NOW(),
    NOW()
  );
/* SQL generated to add new permission for entity MJ: Meeting Recording Segments for role UI */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('32b37498-8c27-4240-a557-c046af0f91c1' AS UUID),
  CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  FALSE,
  FALSE,
  FALSE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('32b37498-8c27-4240-a557-c046af0f91c1' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: Meeting Recording Segments for role Developer */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('32b37498-8c27-4240-a557-c046af0f91c1' AS UUID),
  CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('32b37498-8c27-4240-a557-c046af0f91c1' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: Meeting Recording Segments for role Integration */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('32b37498-8c27-4240-a557-c046af0f91c1' AS UUID),
  CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('32b37498-8c27-4240-a557-c046af0f91c1' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
ALTER TABLE __mj."MeetingRecordingSegment"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.MeetingRecordingSegment */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.MeetingRecordingSegment */
UPDATE __mj."MeetingRecordingSegment" SET "__mj_CreatedAt" = NOW()
WHERE
  "__mj_CreatedAt" IS NULL;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'MeetingRecordingSegment' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."MeetingRecordingSegment" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."MeetingRecordingSegment" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."MeetingRecordingSegment"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.MeetingRecordingSegment */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.MeetingRecordingSegment */
UPDATE __mj."MeetingRecordingSegment" SET "__mj_UpdatedAt" = NOW()
WHERE
  "__mj_UpdatedAt" IS NULL;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'MeetingRecordingSegment' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."MeetingRecordingSegment" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."MeetingRecordingSegment" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1e1ec1e9-af21-43c5-b984-6308dc48a743' OR ("EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1e1ec1e9-af21-43c5-b984-6308dc48a743', '32B37498-8C27-4240-A557-C046AF0F91C1' /* Entity: MJ: Meeting Recording Segments */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e43de0a7-3060-4ca1-9498-5798af1ccba8' OR ("EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "Name" = 'MeetingID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e43de0a7-3060-4ca1-9498-5798af1ccba8', '32B37498-8C27-4240-A557-C046AF0F91C1' /* Entity: MJ: Meeting Recording Segments */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'), 'MeetingID', 'Meeting ID', 'FK to the Meeting that owns this recording segment.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'D2A67D87-F495-43E3-A91B-5A46E5553C31', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '389d3cd9-597c-47ab-92c8-462114bc61da' OR ("EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "Name" = 'FileID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('389d3cd9-597c-47ab-92c8-462114bc61da', '32B37498-8C27-4240-A557-C046AF0F91C1' /* Entity: MJ: Meeting Recording Segments */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'), 'FileID', 'File ID', 'Optional FK to the MJ: Files record created once egress completes and registers the output media.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '29248F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cee6c803-cba9-4c67-bd1f-e1013aa6b817' OR ("EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "Name" = 'EgressID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cee6c803-cba9-4c67-bd1f-e1013aa6b817', '32B37498-8C27-4240-A557-C046AF0F91C1' /* Entity: MJ: Meeting Recording Segments */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'), 'EgressID', 'Egress ID', 'Unique LiveKit egress identifier used to correlate pause/resume runs and enforce idempotent egress_ended webhook processing.', 'nvarchar', 400, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7c51615a-9f09-42f9-9838-07b616e31eab' OR ("EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "Name" = 'SegmentIndex')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7c51615a-9f09-42f9-9838-07b616e31eab', '32B37498-8C27-4240-A557-C046AF0F91C1' /* Entity: MJ: Meeting Recording Segments */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'), 'SegmentIndex', 'Segment Index', '1-based chronological segment ordinal within the meeting recording playlist.', 'int', 4, 10, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c3a3e3fb-3c3e-4cc9-a716-262e1d7f7cc9' OR ("EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "Name" = 'RecordingMode')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c3a3e3fb-3c3e-4cc9-a716-262e1d7f7cc9', '32B37498-8C27-4240-A557-C046AF0F91C1' /* Entity: MJ: Meeting Recording Segments */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'), 'RecordingMode', 'Recording Mode', 'LiveKit egress capture mode: Composite (audio+video), AudioOnly, or PerTrack.', 'nvarchar', 40, 0, 0, FALSE, 'Composite', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3af066e8-22cf-470a-9101-90b9737b4c63' OR ("EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3af066e8-22cf-470a-9101-90b9737b4c63', '32B37498-8C27-4240-A557-C046AF0F91C1' /* Entity: MJ: Meeting Recording Segments */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'), 'Status', 'Status', 'Lifecycle status of the recording segment: Recording, Processing, Ready, or Failed.', 'nvarchar', 40, 0, 0, FALSE, 'Recording', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '819d597d-5963-4d40-b551-3ffa62addc48' OR ("EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "Name" = 'StartedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('819d597d-5963-4d40-b551-3ffa62addc48', '32B37498-8C27-4240-A557-C046AF0F91C1' /* Entity: MJ: Meeting Recording Segments */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'), 'StartedAt', 'Started At', 'Timestamp with offset when this recording segment began capturing.', 'datetimeoffset', 10, 34, 7, FALSE, 'sysdatetimeoffset()', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '923a5354-f41c-4c0c-87a7-33baa5d5ec70' OR ("EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "Name" = 'EndedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('923a5354-f41c-4c0c-87a7-33baa5d5ec70', '32B37498-8C27-4240-A557-C046AF0F91C1' /* Entity: MJ: Meeting Recording Segments */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'), 'EndedAt', 'Ended At', 'Timestamp with offset when this recording segment finished or failed.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '02cbf1e5-2fce-4f31-9a4c-9c3c0ecdd888' OR ("EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "Name" = 'DurationSeconds')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('02cbf1e5-2fce-4f31-9a4c-9c3c0ecdd888', '32B37498-8C27-4240-A557-C046AF0F91C1' /* Entity: MJ: Meeting Recording Segments */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'), 'DurationSeconds', 'Duration Seconds', 'Recorded duration of this segment in whole seconds.', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '69df193b-7d4b-4441-a4a4-20601dc28a0f' OR ("EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "Name" = 'FileSizeBytes')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('69df193b-7d4b-4441-a4a4-20601dc28a0f', '32B37498-8C27-4240-A557-C046AF0F91C1' /* Entity: MJ: Meeting Recording Segments */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'), 'FileSizeBytes', 'File Size Bytes', 'Output media file size in bytes as reported by LiveKit egress.', 'bigint', 8, 19, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0d99edc6-8289-4ac0-b3ee-e1be6120aab1' OR ("EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "Name" = 'MimeType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0d99edc6-8289-4ac0-b3ee-e1be6120aab1', '32B37498-8C27-4240-A557-C046AF0F91C1' /* Entity: MJ: Meeting Recording Segments */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'), 'MimeType', 'Mime Type', 'MIME type of the recorded segment media (e.g., video/mp4 or audio/mp4).', 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '332db3e4-2ae0-4a55-9ec5-e160324aefe7' OR ("EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "Name" = 'ErrorMessage')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('332db3e4-2ae0-4a55-9ec5-e160324aefe7', '32B37498-8C27-4240-A557-C046AF0F91C1' /* Entity: MJ: Meeting Recording Segments */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'), 'ErrorMessage', 'Error Message', 'Diagnostic error message populated when Status is Failed.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '879d680a-d892-4162-963a-8bb3d891ad61' OR ("EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('879d680a-d892-4162-963a-8bb3d891ad61', '32B37498-8C27-4240-A557-C046AF0F91C1' /* Entity: MJ: Meeting Recording Segments */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '06315b2f-a1fc-4bb0-8a77-cebf3da837c7' OR ("EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('06315b2f-a1fc-4bb0-8a77-cebf3da837c7', '32B37498-8C27-4240-A557-C046AF0F91C1' /* Entity: MJ: Meeting Recording Segments */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c4d716d4-7204-43d8-a0c6-ca5c1539694d' OR ("EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "Name" = 'Meeting')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c4d716d4-7204-43d8-a0c6-ca5c1539694d', '32B37498-8C27-4240-A557-C046AF0F91C1' /* Entity: MJ: Meeting Recording Segments */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'), 'Meeting', 'Meeting', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '62faccfd-7413-4685-b9fd-2d80bbaccc87' OR ("EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "Name" = 'File')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('62faccfd-7413-4685-b9fd-2d80bbaccc87', '32B37498-8C27-4240-A557-C046AF0F91C1' /* Entity: MJ: Meeting Recording Segments */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'), 'File', 'File', NULL, 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

SELECT * FROM __mj."spUpdateEntityFieldRelatedEntityNameFieldMap"('e43de0a7-3060-4ca1-9498-5798af1ccba8', 'Meeting');
SELECT * FROM __mj."spUpdateEntityFieldRelatedEntityNameFieldMap"('389d3cd9-597c-47ab-92c8-462114bc61da', 'File');

/* SQL text to sync entity unique keys (2 added, 0 updated, 0 removed) */
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
VALUES
  (
    '6cfc3a06-fe24-4119-b7c0-5277f16107e3',
    '32B37498-8C27-4240-A557-C046AF0F91C1',
    'UQ_MeetingRecordingSegment_EgressID',
    'EgressID',
    NULL
  );
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
VALUES
  (
    'cfd00850-065f-42a8-a9c7-1e8720db4e9b',
    '32B37498-8C27-4240-A557-C046AF0F91C1',
    'UQ_MeetingRecordingSegment_MeetingID_SegmentIndex',
    'MeetingID,SegmentIndex',
    NULL
  );
/* SQL text to sync entity indexes (46 added, 0 updated, 0 removed) */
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
  '573562d8-908e-4999-b889-b22adc2fbc48',
  '32B37498-8C27-4240-A557-C046AF0F91C1',
  'IX_MeetingRecordingSegment_FileID',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  '([FileID] IS NOT NULL)',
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
      "existing"."EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'
      AND "existing"."Name" = 'IX_MeetingRecordingSegment_FileID'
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
  '367e0a56-d7ec-4d01-9331-718a90f625c0',
  "ei"."ID",
  '389D3CD9-597C-47AB-92C8-462114BC61DA',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'
  AND "ei"."Name" = 'IX_MeetingRecordingSegment_FileID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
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
  'beafa881-9874-4e79-9c6b-221575a6c481',
  '32B37498-8C27-4240-A557-C046AF0F91C1',
  'IX_MeetingRecordingSegment_MeetingID',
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
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'
      AND "existing"."Name" = 'IX_MeetingRecordingSegment_MeetingID'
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
  '2e268bed-8435-46f9-93f6-3f969b83e815',
  "ei"."ID",
  'E43DE0A7-3060-4CA1-9498-5798AF1CCBA8',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'
  AND "ei"."Name" = 'IX_MeetingRecordingSegment_MeetingID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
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
  '767689ea-9fac-402c-bb6a-5e8548d18b6e',
  '32B37498-8C27-4240-A557-C046AF0F91C1',
  'PK_MeetingRecordingSegment',
  'BTree',
  'CLUSTERED',
  TRUE,
  TRUE,
  TRUE,
  NULL,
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
      "existing"."EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'
      AND "existing"."Name" = 'PK_MeetingRecordingSegment'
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
  '8a16e8aa-2a88-48cb-8bd6-abcd32831fc6',
  "ei"."ID",
  '1E1EC1E9-AF21-43C5-B984-6308DC48A743',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'
  AND "ei"."Name" = 'PK_MeetingRecordingSegment'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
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
  'f3eb359b-b09a-4823-b3cc-b6b6c784e26a',
  '32B37498-8C27-4240-A557-C046AF0F91C1',
  'UQ_MeetingRecordingSegment_EgressID',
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
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'
      AND "existing"."Name" = 'UQ_MeetingRecordingSegment_EgressID'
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
  'ffa0a0fd-3604-406c-90b3-7e80a41b6e24',
  "ei"."ID",
  'CEE6C803-CBA9-4C67-BD1F-E1013AA6B817',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'
  AND "ei"."Name" = 'UQ_MeetingRecordingSegment_EgressID'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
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
  'd4aeb322-e5a8-4ae4-a3b4-c527f38ba305',
  '32B37498-8C27-4240-A557-C046AF0F91C1',
  'UQ_MeetingRecordingSegment_MeetingID_SegmentIndex',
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
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'
      AND "existing"."Name" = 'UQ_MeetingRecordingSegment_MeetingID_SegmentIndex'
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
  '9fd9349f-47a4-4d72-a6ed-df9352063c0b',
  "ei"."ID",
  'E43DE0A7-3060-4CA1-9498-5798AF1CCBA8',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'
  AND "ei"."Name" = 'UQ_MeetingRecordingSegment_MeetingID_SegmentIndex'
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
  '13472ac5-09bd-47d4-a1c3-51bcf7ae4aa1',
  "ei"."ID",
  '7C51615A-9F09-42F9-9838-07B616E31EAB',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1'
  AND "ei"."Name" = 'UQ_MeetingRecordingSegment_MeetingID_SegmentIndex'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
  );
/* SQL text to sync 3 entity field value row(s) for entity field ID C3A3E3FB-3C3E-4CC9-A716-262E1D7F7CC9 */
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
    'cfb5afe8-067b-4a55-b2cc-53681a42c0af',
    'C3A3E3FB-3C3E-4CC9-A716-262E1D7F7CC9',
    1,
    'AudioOnly',
    'AudioOnly',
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
    '8ffafae0-60db-4d86-a1f4-1bb478dfbac5',
    'C3A3E3FB-3C3E-4CC9-A716-262E1D7F7CC9',
    2,
    'Composite',
    'Composite',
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
    '47bf0888-d73e-40f6-81f5-35fe12d91301',
    'C3A3E3FB-3C3E-4CC9-A716-262E1D7F7CC9',
    3,
    'PerTrack',
    'PerTrack',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID C3A3E3FB-3C3E-4CC9-A716-262E1D7F7CC9 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'C3A3E3FB-3C3E-4CC9-A716-262E1D7F7CC9';
/* SQL text to sync 4 entity field value row(s) for entity field ID 3AF066E8-22CF-470A-9101-90B9737B4C63 */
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
    'f0b374a5-4be5-49b7-b068-30da9d72a3e9',
    '3AF066E8-22CF-470A-9101-90B9737B4C63',
    1,
    'Failed',
    'Failed',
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
    '360413ef-5b99-4b46-ab4d-c6ea378fee91',
    '3AF066E8-22CF-470A-9101-90B9737B4C63',
    2,
    'Processing',
    'Processing',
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
    '70a71e79-c710-4778-bf45-7a81ed3c6ede',
    '3AF066E8-22CF-470A-9101-90B9737B4C63',
    3,
    'Ready',
    'Ready',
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
    'bcc6306a-107b-4e4b-924e-a4e63b1aff9c',
    '3AF066E8-22CF-470A-9101-90B9737B4C63',
    4,
    'Recording',
    'Recording',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 3AF066E8-22CF-470A-9101-90B9737B4C63 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '3AF066E8-22CF-470A-9101-90B9737B4C63';
/* Deterministic search-flag hygiene — clear AllowUserSearchAPI */
UPDATE __mj."Entity" SET "AllowUserSearchAPI" = FALSE
WHERE
  "ID" IN (
    SELECT
      "e"."ID"
    FROM __mj."Entity" AS "e"
    WHERE
      "e"."AllowUserSearchAPI" = TRUE
      AND "e"."AutoUpdateAllowUserSearchAPI" = TRUE
      AND "e"."VirtualEntity" = FALSE
      AND COALESCE("e"."FullTextSearchEnabled", FALSE) = FALSE
      AND NOT "e"."SchemaName" IN ('sys', 'staging')
      AND NOT EXISTS(
        SELECT
          1
        FROM __mj."EntityField" AS "f2"
        WHERE
          "f2"."EntityID" = "e"."ID" AND "f2"."IncludeInUserSearchAPI" = TRUE
      )
  );
/* Create Entity Relationship: MJ: Meetings -> MJ: Meeting Recording Segments (One To Many via MeetingID) */;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '71de74d9-2c62-4a4a-a002-09f532515663' OR ("EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND "RelatedEntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "RelatedEntityJoinField" = 'MeetingID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('71de74d9-2c62-4a4a-a002-09f532515663', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', '32B37498-8C27-4240-A557-C046AF0F91C1', 'MeetingID', 'One To Many', TRUE, TRUE, 4, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '988323c2-1094-4766-a42c-e54a5105f3c6' OR ("EntityID" = '29248F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '32B37498-8C27-4240-A557-C046AF0F91C1' AND "RelatedEntityJoinField" = 'FileID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('988323c2-1094-4766-a42c-e54a5105f3c6', '29248F34-2837-EF11-86D4-6045BDEE16E6', '32B37498-8C27-4240-A557-C046AF0F91C1', 'FileID', 'One To Many', TRUE, TRUE, 17, NOW(), NOW());
  END IF;
END $$;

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
  '7D6A68D7-6424-4A6A-A8C2-9E9B01A5C1D2',
  "e"."ID",
  "r"."ID",
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE
FROM __mj."Entity" AS "e"
CROSS JOIN __mj."Role" AS "r"
WHERE
  "e"."Name" = 'MJ: Meeting Recording Segments'
  AND LOWER("r"."Name") = LOWER('System')
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission" AS "ep"
    WHERE
      "ep"."EntityID" = "e"."ID"
      AND "ep"."RoleID" = "r"."ID"
      AND LOWER("ep"."Type") = LOWER('Allow')
  );

-- Declarative metadata parity (AllowCaching, RowLevelSecurityFilter, EntityPermissions)
UPDATE __mj."Entity"
SET "AllowCaching" = FALSE
WHERE "Name" = 'MJ: Meeting Recording Segments';

INSERT INTO __mj."RowLevelSecurityFilter" (
  "ID",
  "Name",
  "Description",
  "FilterText",
  "PlatformVariants",
  "EnforcementAnalysis",
  "EnforcementLayer",
  "EnforcementAnalyzedAt",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES (
  'A6311887-5E0A-4B84-878B-7BCB40F6D2CC',
  'UI: Meeting Recording Segments - Readable Rows',
  'Allows reading MJ: Meeting Recording Segments only when the caller is HostUserID of the parent Meeting or an unbanned MeetingParticipant of that Meeting.',
  '([MeetingID] IN (SELECT [m].[ID] FROM [__mj].[Meeting] [m] WHERE [m].[HostUserID] = ''{{UserID}}'') OR [MeetingID] IN (SELECT [mp].[MeetingID] FROM [__mj].[MeetingParticipant] [mp] WHERE [mp].[UserID] = ''{{UserID}}'' AND [mp].[BannedAt] IS NULL))',
  '{"FilterText":{"postgresql":"(\"MeetingID\" IN (SELECT m.\"ID\" FROM \"__mj\".\"Meeting\" m WHERE m.\"HostUserID\" = ''{{UserID}}'') OR \"MeetingID\" IN (SELECT mp.\"MeetingID\" FROM \"__mj\".\"MeetingParticipant\" mp WHERE mp.\"UserID\" = ''{{UserID}}'' AND mp.\"BannedAt\" IS NULL))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}',
  '{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-15T06:29:30.548Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false},{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingRecordingSegment","Columns":["MeetingID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Recording Segments''"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false},{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingRecordingSegment","Columns":["MeetingID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Recording Segments''"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meeting Recording Segments"]}',
  'Native',
  '2026-12-15T06:29:30.548Z',
  NOW(),
  NOW()
)
ON CONFLICT ("ID") DO UPDATE SET
  "Name" = EXCLUDED."Name",
  "Description" = EXCLUDED."Description",
  "FilterText" = EXCLUDED."FilterText",
  "PlatformVariants" = EXCLUDED."PlatformVariants",
  "EnforcementAnalysis" = EXCLUDED."EnforcementAnalysis",
  "EnforcementLayer" = EXCLUDED."EnforcementLayer",
  "EnforcementAnalyzedAt" = EXCLUDED."EnforcementAnalyzedAt",
  "__mj_UpdatedAt" = NOW();


-- Update UI: Accessible Files RLS filter to include MeetingRecordingSegment (Host or unbanned MeetingParticipant)
UPDATE __mj."RowLevelSecurityFilter"
SET "Description" = 'Allows reading MJ: Files via direct RecordAccessGrant, FileEntityRecordLink targets, ArtifactVersion, Conversation/Attachment, NotetakerSession, AI Agent/Prompt Run Media, MeetingRecordingSegment (Host or unbanned MeetingParticipant), or CatalogReadCheck links.',
    "FilterText" = '([ID] IN (SELECT [rag].[RecordUUID] FROM [__mj].[RecordAccessGrant] AS [rag] INNER JOIN [__mj].[UserEffectivePrincipal] AS [uep] ON [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] WHERE [rag].[EntityID] = ''29248F34-2837-EF11-86D4-6045BDEE16E6'' AND [rag].[RecordUUID] IS NOT NULL AND [uep].[UserID] = ''{{UserID}}'' AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE()) AND [rag].[CanRead] = 1 AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())) OR [ID] IN (SELECT [rag_b].[RecordUUID] FROM [__mj].[RecordAccessGrant] AS [rag_b] WHERE [rag_b].[EntityID] = ''29248F34-2837-EF11-86D4-6045BDEE16E6'' AND [rag_b].[RecordUUID] IS NOT NULL AND [rag_b].[CanRead] = 1 AND ([rag_b].[ExpiresAt] IS NULL OR [rag_b].[ExpiresAt] > GETUTCDATE()) AND ([rag_b].[PrincipalType] = N''Public'' OR ([rag_b].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')))) OR [ID] IN (SELECT [al].[FileID] FROM [__mj].[FileEntityRecordLink] AS [al] INNER JOIN [__mj].[Entity] AS [te] ON [te].[ID] = [al].[EntityID] WHERE [al].[FileID] IS NOT NULL AND [al].[EntityID] IS NOT NULL AND [al].[EntityID] NOT IN (''29248F34-2837-EF11-86D4-6045BDEE16E6'', ''58C8C895-E3AA-48C2-BA68-808337235873'', ''1615C276-3021-4A0B-B2E8-0121273577E8'', ''D4B4E749-81D8-4341-AE73-19B866CC20E6'', ''12248F34-2837-EF11-86D4-6045BDEE16E6'', ''355ECE47-BC5B-45D7-8B52-967446517137'', ''C43A32A6-3400-4A03-A0E3-8817D24C341D'', ''16AB21D1-8047-41B9-8AEA-CD253DED9743'', ''4EDC5656-949F-4FA4-B909-DFC61AD4E1C3'', ''DE8EE300-B423-4B86-9E92-B06CAF7F0C3E'', ''D2021771-50D7-4E0F-A2A8-27AC37E01B34'', ''F3C49FE2-B5D9-40D4-8562-6596261772A0'', ''99273DAD-560E-4ABC-8332-C97AB58B7463'', ''890BDDC2-36D4-4330-9D37-655655E3491E'', ''0BD74CB0-4984-4684-8D14-C396CB04C76D'', ''1AE6BA62-CE7F-457C-8FA3-E5D12EF86761'', ''AEB408D2-162A-49AE-9DC2-DBE9A21A3C01'', ''5D4BC8D7-AB3F-444E-B85A-FC89297887B2'', ''19846E1A-FD8E-405F-A0FA-42A7AA44758D'', ''C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111'', ''55E5A944-6ECD-491D-A4E9-99E1453FEBDB'', ''2B248F34-2837-EF11-86D4-6045BDEE16E6'', ''E70CB104-6DDB-4590-938B-988D5ECCBA80'', ''FE2D86F3-5F03-4CF7-80EE-8C3F6F938886'', ''2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D'', ''03BDCB52-1A3A-408A-8079-879493A8598A'', ''7CACEB65-9239-4708-9304-95CFA929FB16'', ''122ED707-2BC0-42E8-B25F-6BDDE7164962'', ''47805F46-7EC5-47B6-84E0-1696F4F3F0A6'', ''BB2D871A-6A6B-4A45-A591-459F25CE1D78'', ''B6C212B2-332C-4D3A-8341-7D0BFB100B3E'', ''3F0D6CE5-AC53-4BBA-874A-3161B480CD97'', ''9E7091CE-D7D8-45A3-A9F4-25EF63E914A4'', ''603A95CB-2FF5-4179-BB54-5FCBC966882E'', ''669F9AC2-2A15-4EE0-8012-3709CD861B7C'', ''7532F81D-FD61-4A7B-9039-FCC6900287A7'') AND (([te].[RecordAccessModel] = N''RecordGrant'' AND (EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] WHERE [rag].[EntityID] = [al].[EntityID] AND (([al].[RecordUUID] IS NOT NULL AND [rag].[RecordUUID] = [al].[RecordUUID]) OR ([al].[RecordUUID] IS NULL AND [rag].[RecordKey] = (CASE WHEN DATALENGTH(LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [al].[RecordID])))) <= 350 THEN CONVERT(NVARCHAR(350), LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [al].[RecordID])))) WHEN LEN(LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [al].[RecordID])))) > 350 AND PATINDEX(N''%['' + NCHAR(128) + N''-'' + NCHAR(65535) + N'']%'', LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [al].[RecordID]))) COLLATE Latin1_General_100_BIN2) = 0 THEN CONVERT(NVARCHAR(350), N''sha256:'' + LOWER(CONVERT(NVARCHAR(64), HASHBYTES(''SHA2_256'', CONVERT(VARCHAR(MAX), LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [al].[RecordID]))))), 2))) ELSE CONVERT(NVARCHAR(350), LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [al].[RecordID])))) END))) AND [rag].[PropagatesToLinked] = 1 AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [__mj].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE())))) OR ([te].[HasContainmentClosure] = 1 AND [al].[RecordUUID] IS NOT NULL AND EXISTS (SELECT 1 FROM [__mj].[RecordHierarchyClosure] AS [rhc_p] INNER JOIN [__mj].[RecordAccessGrant] AS [rag] ON [rag].[EntityID] = [rhc_p].[EntityID] AND [rag].[RecordUUID] = [rhc_p].[AncestorUUID] WHERE [rhc_p].[EntityID] = [al].[EntityID] AND [rhc_p].[InheritanceScope] = N''Containment'' AND [rhc_p].[DescendantUUID] = [al].[RecordUUID] AND [rhc_p].[Depth] > 0 AND [rag].[PropagatesToLinked] = 1 AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [__mj].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE()))))))) OR ([te].[RecordAccessModel] = N''Catalog'' AND NOT EXISTS (SELECT 1 FROM [__mj].[FileEntityRecordLink] AS [al_scoped] INNER JOIN [__mj].[Entity] AS [te_scoped] ON [te_scoped].[ID] = [al_scoped].[EntityID] WHERE [al_scoped].[FileID] = [al].[FileID] AND [te_scoped].[RecordAccessModel] <> N''Catalog'') AND EXISTS (SELECT 1 FROM [__mj].[EntityPermission] AS [ep] INNER JOIN [__mj].[UserRole] AS [ur] ON [ur].[RoleID] = [ep].[RoleID] WHERE [ep].[EntityID] = [al].[EntityID] AND [ur].[UserID] = ''{{UserID}}'' AND [ep].[CanRead] = 1 AND ([ep].[Type] IS NULL OR [ep].[Type] <> N''Deny'')) AND NOT EXISTS (SELECT 1 FROM [__mj].[EntityPermission] AS [epd] INNER JOIN [__mj].[UserRole] AS [urd] ON [urd].[RoleID] = [epd].[RoleID] WHERE [epd].[EntityID] = [al].[EntityID] AND [urd].[UserID] = ''{{UserID}}'' AND [epd].[CanRead] = 1 AND [epd].[Type] = N''Deny'')) OR ([te].[RecordAccessModel] = N''LegacyRowFilter'' AND [al].[RecordUUID] IS NOT NULL AND NOT EXISTS (SELECT 1 FROM [__mj].[EntityPermission] AS [epd_l] INNER JOIN [__mj].[UserRole] AS [urd_l] ON [urd_l].[RoleID] = [epd_l].[RoleID] WHERE [epd_l].[EntityID] = [al].[EntityID] AND [urd_l].[UserID] = ''{{UserID}}'' AND [epd_l].[CanRead] = 1 AND [epd_l].[Type] = N''Deny'') AND EXISTS (SELECT 1 FROM [__mj].[EntityPermission] AS [ep_l] INNER JOIN [__mj].[UserRole] AS [ur_l] ON [ur_l].[RoleID] = [ep_l].[RoleID] WHERE [ep_l].[EntityID] = [al].[EntityID] AND [ur_l].[UserID] = ''{{UserID}}'' AND [ep_l].[CanRead] = 1 AND ([ep_l].[Type] IS NULL OR [ep_l].[Type] <> N''Deny'') AND (([te].[ID] = ''A9F4E293-3D67-480A-99AB-9AC4ADFC232B'' AND ([ep_l].[ReadRLSFilterID] IS NULL OR ([ep_l].[ReadRLSFilterID] = ''B88C6E58-3CFE-4B89-B994-89C2F7E0474F'' AND EXISTS (SELECT 1 FROM [__mj].[AIAgentSuggestion] AS [lt_0_0] WHERE [lt_0_0].[ID] = [al].[RecordUUID] AND (([lt_0_0].[UserID] = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM [__mj].[User] [u] LEFT JOIN [__mj].[UserRole] [ur] ON [ur].[UserID] = [u].[ID] LEFT JOIN [__mj].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [u].[ID] = ''{{UserID}}'' AND (LTRIM(RTRIM([u].[Type])) = ''Owner'' OR [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration''))))))))) OR ([te].[ID] = ''CDB135CC-6D3C-480B-90AE-25B7805F82C1'' AND ([ep_l].[ReadRLSFilterID] IS NULL OR ([ep_l].[ReadRLSFilterID] = ''6FCE5955-49D9-4AD8-98E1-595EFEC85133'' AND EXISTS (SELECT 1 FROM [__mj].[AIAgent] AS [lt_1_0] WHERE [lt_1_0].[ID] = [al].[RecordUUID] AND (([lt_1_0].[OwnerUserID] = ''{{UserID}}'' OR ([lt_1_0].[BaseAgentID] IS NULL AND [lt_1_0].[ID] NOT IN (SELECT [ap].[AgentID] FROM [__mj].[AIAgentPermission] [ap] WHERE [ap].[AgentID] IS NOT NULL)) OR [lt_1_0].[ID] IN (SELECT [ap].[AgentID] FROM [__mj].[AIAgentPermission] [ap] WHERE [ap].[AgentID] IS NOT NULL AND ([ap].[CanView] = 1 OR [ap].[CanRun] = 1 OR [ap].[CanEdit] = 1 OR [ap].[CanDelete] = 1 OR [ap].[CanInstantiate] = 1) AND ([ap].[UserID] = ''{{UserID}}'' OR [ap].[RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))) OR EXISTS (SELECT 1 FROM [__mj].[User] [u] LEFT JOIN [__mj].[UserRole] [ur] ON [ur].[UserID] = [u].[ID] LEFT JOIN [__mj].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [u].[ID] = ''{{UserID}}'' AND (LTRIM(RTRIM([u].[Type])) = ''Owner'' OR [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'', ''Agent Administrator''))))))) OR ([ep_l].[ReadRLSFilterID] = ''D3A9E2C4-5F6B-4C7D-AE8F-9A0B1C2D3E4F'' AND EXISTS (SELECT 1 FROM [__mj].[AIAgent] AS [lt_1_1] WHERE [lt_1_1].[ID] = [al].[RecordUUID] AND ([lt_1_1].[ID] IN (SELECT [cwi].[PinnedAgentID] FROM [__mj].[ConversationWidgetInstance] [cwi] WHERE [cwi].[Status] = N''Active'' AND [cwi].[PinnedAgentID] IS NOT NULL)))))) OR ([te].[ID] = ''7C1C98D0-3978-4CE8-8E3F-C90301E59767'' AND ([ep_l].[ReadRLSFilterID] IS NULL OR ([ep_l].[ReadRLSFilterID] = ''E1AF0003-0000-4000-B000-000000000003'' AND EXISTS (SELECT 1 FROM [__mj].[AIPromptRun] AS [lt_2_0] WHERE [lt_2_0].[ID] = [al].[RecordUUID] AND ([lt_2_0].[ID] IN (SELECT [ars].[TargetLogID] FROM [__mj].[AIAgentRunStep] [ars] INNER JOIN [__mj].[AIAgentRun] [ar] ON [ar].[ID] = [ars].[AgentRunID] WHERE [ars].[StepType] = N''Prompt'' AND [ars].[TargetLogID] IS NOT NULL AND [ar].[UserID] = ''{{UserID}}'')))))) OR ([te].[ID] = ''6D3D08A7-12F2-42EA-BD15-128FBE4A4259'' AND ([ep_l].[ReadRLSFilterID] IS NULL OR ([ep_l].[ReadRLSFilterID] = ''C04BCFB7-B880-44A6-9D6E-1633A4D03469'' AND EXISTS (SELECT 1 FROM [__mj].[ApplicationRole] AS [lt_3_0] WHERE [lt_3_0].[ID] = [al].[RecordUUID] AND ([lt_3_0].[RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}'')))))) OR ([te].[ID] = ''3BED585D-B150-4899-AB06-8A19624EA9BE'' AND ([ep_l].[ReadRLSFilterID] IS NULL OR ([ep_l].[ReadRLSFilterID] = ''A7AAF229-B929-4A1E-9EA1-2123A0642CEA'' AND EXISTS (SELECT 1 FROM [__mj].[FeatureValue] AS [lt_4_0] WHERE [lt_4_0].[ID] = [al].[RecordUUID] AND ([lt_4_0].[Source] <> ''Model'' OR [lt_4_0].[MLModelScoringBindingID] IN (SELECT b.ID FROM __mj.MLModelScoringBinding b JOIN __mj.vwUserHeldAuthorizations a ON a.AuthorizationID = b.ViewAuthorizationID WHERE a.UserID = ''{{UserID}}'')))))) OR ([te].[ID] = ''1A487757-9198-4346-85CE-8A5374E82FE9'' AND ([ep_l].[ReadRLSFilterID] IS NULL OR ([ep_l].[ReadRLSFilterID] = ''462D8750-FF1F-4FEC-BF4B-074F1B451481'' AND EXISTS (SELECT 1 FROM [__mj].[Graph] AS [lt_5_0] WHERE [lt_5_0].[ID] = [al].[RecordUUID] AND ((([lt_5_0].[ID] NOT IN (SELECT [d].[GraphID] FROM [__mj].[GraphPermission] [d] WHERE [d].[UserID] = ''{{UserID}}'' AND [d].[PermissionLevel] = ''None'') AND ([lt_5_0].[ID] IN (SELECT [gp].[GraphID] FROM [__mj].[GraphPermission] [gp] WHERE [gp].[PermissionLevel] IN (''Read'', ''Use'', ''Approve'') AND ([gp].[UserID] = ''{{UserID}}'' OR [gp].[RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT [ur].[UserID] FROM [__mj].[UserRole] [ur] INNER JOIN [__mj].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [ur].[UserID] = ''{{UserID}}'' AND [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'')))) OR ''{{UserID}}'' IN (SELECT [u].[ID] FROM [__mj].[User] [u] WHERE [u].[ID] = ''{{UserID}}'' AND LTRIM(RTRIM([u].[Type])) = ''Owner''))))))) OR ([te].[ID] = ''7FAA091D-C1A3-48A7-82D2-3D17729470F9'' AND ([ep_l].[ReadRLSFilterID] IS NULL OR ([ep_l].[ReadRLSFilterID] = ''4D421671-D531-4208-8068-2FC92685305A'' AND EXISTS (SELECT 1 FROM [__mj].[RubricEvaluation] AS [lt_6_0] WHERE [lt_6_0].[ID] = [al].[RecordUUID] AND (([lt_6_0].[EvaluatorUserID] = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM [__mj].[AuthorizationRole] AS [ar] INNER JOIN [__mj].[UserRole] AS [ur] ON [ur].[RoleID] = [ar].[RoleID] INNER JOIN [__mj].[Authorization] AS [auth] ON [auth].[ID] = [ar].[AuthorizationID] WHERE [ur].[UserID] = ''{{UserID}}'' AND [auth].[Name] = N''Administer Rubric Evaluations'' AND [auth].[IsActive] = 1 AND [ar].[Type] = N''Allow'' AND NOT EXISTS (SELECT 1 FROM [__mj].[AuthorizationRole] AS [denied] INNER JOIN [__mj].[UserRole] AS [deniedUserRole] ON [deniedUserRole].[RoleID] = [denied].[RoleID] WHERE [deniedUserRole].[UserID] = ''{{UserID}}'' AND [denied].[AuthorizationID] = [auth].[ID] AND [denied].[Type] = N''Deny''))))))))))))) OR [ID] IN (SELECT [av_f].[FileID] FROM [__mj].[ArtifactVersion] AS [av_f] INNER JOIN [__mj].[Artifact] AS [a_f] ON [a_f].[ID] = [av_f].[ArtifactID] WHERE [av_f].[FileID] IS NOT NULL AND ((([a_f].[DelegateEntityID] IS NULL OR [a_f].[DelegateRecordID] IS NULL) AND ([a_f].[UserID] = ''{{UserID}}'' AND [a_f].[UserID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')) OR EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] WHERE [rag].[EntityID] = ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'' AND [rag].[RecordUUID] = [a_f].[ID] AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [__mj].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE())))) OR EXISTS (SELECT 1 FROM [__mj].[RecordHierarchyClosure] AS [rhc_p] INNER JOIN [__mj].[RecordAccessGrant] AS [rag] ON [rag].[EntityID] = [rhc_p].[EntityID] AND [rag].[RecordUUID] = [rhc_p].[AncestorUUID] WHERE [rhc_p].[EntityID] = ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'' AND [rhc_p].[InheritanceScope] = N''Containment'' AND [rhc_p].[DescendantUUID] = [a_f].[ID] AND [rhc_p].[Depth] > 0 AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [__mj].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE())))) OR ([a_f].[DelegateEntityID] IS NOT NULL AND [a_f].[DelegateEntityID] NOT IN (''58C8C895-E3AA-48C2-BA68-808337235873'', ''1615C276-3021-4A0B-B2E8-0121273577E8'', ''D4B4E749-81D8-4341-AE73-19B866CC20E6'', ''12248F34-2837-EF11-86D4-6045BDEE16E6'', ''355ECE47-BC5B-45D7-8B52-967446517137'', ''C43A32A6-3400-4A03-A0E3-8817D24C341D'', ''16AB21D1-8047-41B9-8AEA-CD253DED9743'', ''4EDC5656-949F-4FA4-B909-DFC61AD4E1C3'', ''DE8EE300-B423-4B86-9E92-B06CAF7F0C3E'', ''D2021771-50D7-4E0F-A2A8-27AC37E01B34'', ''F3C49FE2-B5D9-40D4-8562-6596261772A0'', ''99273DAD-560E-4ABC-8332-C97AB58B7463'', ''890BDDC2-36D4-4330-9D37-655655E3491E'', ''0BD74CB0-4984-4684-8D14-C396CB04C76D'', ''1AE6BA62-CE7F-457C-8FA3-E5D12EF86761'', ''AEB408D2-162A-49AE-9DC2-DBE9A21A3C01'', ''5D4BC8D7-AB3F-444E-B85A-FC89297887B2'', ''19846E1A-FD8E-405F-A0FA-42A7AA44758D'', ''C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111'', ''55E5A944-6ECD-491D-A4E9-99E1453FEBDB'', ''2B248F34-2837-EF11-86D4-6045BDEE16E6'', ''E70CB104-6DDB-4590-938B-988D5ECCBA80'', ''FE2D86F3-5F03-4CF7-80EE-8C3F6F938886'', ''2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D'', ''03BDCB52-1A3A-408A-8079-879493A8598A'', ''7CACEB65-9239-4708-9304-95CFA929FB16'', ''122ED707-2BC0-42E8-B25F-6BDDE7164962'', ''47805F46-7EC5-47B6-84E0-1696F4F3F0A6'', ''BB2D871A-6A6B-4A45-A591-459F25CE1D78'', ''B6C212B2-332C-4D3A-8341-7D0BFB100B3E'', ''3F0D6CE5-AC53-4BBA-874A-3161B480CD97'', ''9E7091CE-D7D8-45A3-A9F4-25EF63E914A4'', ''603A95CB-2FF5-4179-BB54-5FCBC966882E'', ''669F9AC2-2A15-4EE0-8012-3709CD861B7C'', ''7532F81D-FD61-4A7B-9039-FCC6900287A7'', ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'') AND EXISTS (SELECT 1 FROM [__mj].[Entity] AS [te] WHERE [a_f].[DelegateEntityID] IS NOT NULL AND [te].[ID] = [a_f].[DelegateEntityID] AND (([te].[RecordAccessModel] = N''RecordGrant'' AND (EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] WHERE [a_f].[DelegateEntityID] IS NOT NULL AND [rag].[EntityID] = [te].[ID] AND (([a_f].[DelegateRecordUUID] IS NOT NULL AND [rag].[RecordUUID] = [a_f].[DelegateRecordUUID]) OR ([a_f].[DelegateRecordUUID] IS NULL AND [rag].[RecordKey] = (CASE WHEN DATALENGTH(LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [a_f].[DelegateRecordID])))) <= 350 THEN CONVERT(NVARCHAR(350), LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [a_f].[DelegateRecordID])))) WHEN LEN(LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [a_f].[DelegateRecordID])))) > 350 AND PATINDEX(N''%['' + NCHAR(128) + N''-'' + NCHAR(65535) + N'']%'', LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [a_f].[DelegateRecordID]))) COLLATE Latin1_General_100_BIN2) = 0 THEN CONVERT(NVARCHAR(350), N''sha256:'' + LOWER(CONVERT(NVARCHAR(64), HASHBYTES(''SHA2_256'', CONVERT(VARCHAR(MAX), LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [a_f].[DelegateRecordID]))))), 2))) ELSE CONVERT(NVARCHAR(350), LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [a_f].[DelegateRecordID])))) END))) AND [rag].[PropagatesToLinked] = 1 AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [__mj].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE())))) OR ([te].[HasContainmentClosure] = 1 AND [a_f].[DelegateRecordUUID] IS NOT NULL AND EXISTS (SELECT 1 FROM [__mj].[RecordHierarchyClosure] AS [rhc_p] INNER JOIN [__mj].[RecordAccessGrant] AS [rag] ON [rag].[EntityID] = [rhc_p].[EntityID] AND [rag].[RecordUUID] = [rhc_p].[AncestorUUID] WHERE [a_f].[DelegateEntityID] IS NOT NULL AND [rhc_p].[EntityID] = [te].[ID] AND [rhc_p].[InheritanceScope] = N''Containment'' AND [rhc_p].[DescendantUUID] = [a_f].[DelegateRecordUUID] AND [rhc_p].[Depth] > 0 AND [rag].[PropagatesToLinked] = 1 AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [__mj].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE()))))))) OR ([te].[RecordAccessModel] = N''Catalog'' AND EXISTS (SELECT 1 FROM [__mj].[EntityPermission] AS [ep] INNER JOIN [__mj].[UserRole] AS [ur] ON [ur].[RoleID] = [ep].[RoleID] WHERE [a_f].[DelegateEntityID] IS NOT NULL AND [ep].[EntityID] = [te].[ID] AND [ur].[UserID] = ''{{UserID}}'' AND [ep].[CanRead] = 1 AND ([ep].[Type] IS NULL OR [ep].[Type] <> N''Deny'')) AND NOT EXISTS (SELECT 1 FROM [__mj].[EntityPermission] AS [epd] INNER JOIN [__mj].[UserRole] AS [urd] ON [urd].[RoleID] = [epd].[RoleID] WHERE [a_f].[DelegateEntityID] IS NOT NULL AND [epd].[EntityID] = [te].[ID] AND [urd].[UserID] = ''{{UserID}}'' AND [epd].[CanRead] = 1 AND [epd].[Type] = N''Deny''))))) OR [a_f].[ID] IN (SELECT [rhc_ca].[DescendantUUID] FROM [__mj].[RecordHierarchyClosure] AS [rhc_ca] INNER JOIN [__mj].[CollectionArtifact] AS [ca] ON [ca].[ArtifactID] = [rhc_ca].[AncestorUUID] WHERE [rhc_ca].[EntityID] = ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'' AND [rhc_ca].[InheritanceScope] = N''Containment'' AND (([rhc_ca].[Depth] = 0 AND (([a_f].[DelegateEntityID] IS NULL OR [a_f].[DelegateRecordID] IS NULL) OR ([a_f].[DelegateEntityID] = ''E50C590A-4FA8-4697-9C21-BD6C3A37F7DC'' AND [a_f].[DelegateRecordUUID] IS NOT NULL AND EXISTS (SELECT 1 FROM [__mj].[NotetakerSession] AS [ns_d] WHERE [ns_d].[ID] = [a_f].[DelegateRecordUUID] AND [ns_d].[VisibilityScope] = N''Shared'')))) OR ([rhc_ca].[Depth] > 0 AND EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag_co] WHERE [rag_co].[EntityID] = ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'' AND [rag_co].[RecordUUID] = [rhc_ca].[AncestorUUID] AND [rag_co].[SourceKind] = N''Owner''))) AND (EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag_c] WHERE [rag_c].[EntityID] = ''FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'' AND [rag_c].[RecordUUID] = [ca].[CollectionID] AND [rag_c].[CanRead] = 1 AND ([rag_c].[ExpiresAt] IS NULL OR [rag_c].[ExpiresAt] > GETUTCDATE()) AND (([rag_c].[PrincipalType] = N''Public'' OR ([rag_c].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [__mj].[UserEffectivePrincipal] AS [uep_c] WHERE [uep_c].[UserID] = ''{{UserID}}'' AND [uep_c].[PrincipalType] = [rag_c].[PrincipalType] AND [uep_c].[PrincipalID] = [rag_c].[PrincipalID] AND [uep_c].[MaxVisibilityTier] <= [rag_c].[MaxVisibilityTier] AND ([rag_c].[InheritUpHierarchy] = 1 OR [uep_c].[ViaHierarchy] = 0) AND ([uep_c].[ExpiresAt] IS NULL OR [uep_c].[ExpiresAt] > GETUTCDATE())))) OR EXISTS (SELECT 1 FROM [__mj].[RecordHierarchyClosure] AS [rhc_c] INNER JOIN [__mj].[RecordAccessGrant] AS [rag_c] ON [rag_c].[EntityID] = [rhc_c].[EntityID] AND [rag_c].[RecordUUID] = [rhc_c].[AncestorUUID] WHERE [rhc_c].[EntityID] = ''FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'' AND [rhc_c].[InheritanceScope] = N''Containment'' AND [rhc_c].[DescendantUUID] = [ca].[CollectionID] AND [rhc_c].[Depth] > 0 AND [rag_c].[CanRead] = 1 AND ([rag_c].[ExpiresAt] IS NULL OR [rag_c].[ExpiresAt] > GETUTCDATE()) AND (([rag_c].[PrincipalType] = N''Public'' OR ([rag_c].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [__mj].[UserEffectivePrincipal] AS [uep_c] WHERE [uep_c].[UserID] = ''{{UserID}}'' AND [uep_c].[PrincipalType] = [rag_c].[PrincipalType] AND [uep_c].[PrincipalID] = [rag_c].[PrincipalID] AND [uep_c].[MaxVisibilityTier] <= [rag_c].[MaxVisibilityTier] AND ([rag_c].[InheritUpHierarchy] = 1 OR [uep_c].[ViaHierarchy] = 0) AND ([uep_c].[ExpiresAt] IS NULL OR [uep_c].[ExpiresAt] > GETUTCDATE())))))))) OR EXISTS (SELECT 1 FROM [__mj].[Conversation] AS [c_f] WHERE [c_f].[__mj_DeletedAt] IS NULL AND ([c_f].[RecordingFileID] = [File].[ID] OR EXISTS (SELECT 1 FROM [__mj].[ConversationDetailAttachment] AS [cda_f] INNER JOIN [__mj].[ConversationDetail] AS [cd_f] ON [cd_f].[ID] = [cda_f].[ConversationDetailID] WHERE [cda_f].[FileID] = [File].[ID] AND [cd_f].[ConversationID] = [c_f].[ID])) AND ((([c_f].[AnchorType] IS NULL OR [c_f].[LinkedEntityID] IS NULL OR [c_f].[LinkedRecordID] IS NULL) AND ([c_f].[UserID] = ''{{UserID}}'' AND [c_f].[UserID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')) OR EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] WHERE [rag].[EntityID] = ''13248F34-2837-EF11-86D4-6045BDEE16E6'' AND [rag].[RecordUUID] = [c_f].[ID] AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [__mj].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE())))) OR ([c_f].[AnchorType] IS NOT NULL AND [c_f].[LinkedEntityID] IS NOT NULL AND [c_f].[LinkedEntityID] NOT IN (''58C8C895-E3AA-48C2-BA68-808337235873'', ''1615C276-3021-4A0B-B2E8-0121273577E8'', ''D4B4E749-81D8-4341-AE73-19B866CC20E6'', ''12248F34-2837-EF11-86D4-6045BDEE16E6'', ''355ECE47-BC5B-45D7-8B52-967446517137'', ''C43A32A6-3400-4A03-A0E3-8817D24C341D'', ''16AB21D1-8047-41B9-8AEA-CD253DED9743'', ''4EDC5656-949F-4FA4-B909-DFC61AD4E1C3'', ''DE8EE300-B423-4B86-9E92-B06CAF7F0C3E'', ''D2021771-50D7-4E0F-A2A8-27AC37E01B34'', ''F3C49FE2-B5D9-40D4-8562-6596261772A0'', ''99273DAD-560E-4ABC-8332-C97AB58B7463'', ''890BDDC2-36D4-4330-9D37-655655E3491E'', ''0BD74CB0-4984-4684-8D14-C396CB04C76D'', ''1AE6BA62-CE7F-457C-8FA3-E5D12EF86761'', ''AEB408D2-162A-49AE-9DC2-DBE9A21A3C01'', ''5D4BC8D7-AB3F-444E-B85A-FC89297887B2'', ''19846E1A-FD8E-405F-A0FA-42A7AA44758D'', ''C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111'', ''55E5A944-6ECD-491D-A4E9-99E1453FEBDB'', ''2B248F34-2837-EF11-86D4-6045BDEE16E6'', ''E70CB104-6DDB-4590-938B-988D5ECCBA80'', ''FE2D86F3-5F03-4CF7-80EE-8C3F6F938886'', ''2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D'', ''03BDCB52-1A3A-408A-8079-879493A8598A'', ''7CACEB65-9239-4708-9304-95CFA929FB16'', ''122ED707-2BC0-42E8-B25F-6BDDE7164962'', ''47805F46-7EC5-47B6-84E0-1696F4F3F0A6'', ''BB2D871A-6A6B-4A45-A591-459F25CE1D78'', ''B6C212B2-332C-4D3A-8341-7D0BFB100B3E'', ''3F0D6CE5-AC53-4BBA-874A-3161B480CD97'', ''9E7091CE-D7D8-45A3-A9F4-25EF63E914A4'', ''603A95CB-2FF5-4179-BB54-5FCBC966882E'', ''669F9AC2-2A15-4EE0-8012-3709CD861B7C'', ''7532F81D-FD61-4A7B-9039-FCC6900287A7'', ''13248F34-2837-EF11-86D4-6045BDEE16E6'', ''B46E1990-487D-45D6-B91E-A77D58ED0229'', ''02E26617-130C-4A5A-B4D2-76F06F01C6A1'') AND EXISTS (SELECT 1 FROM [__mj].[Entity] AS [te] WHERE [c_f].[AnchorType] IS NOT NULL AND [c_f].[LinkedEntityID] IS NOT NULL AND [te].[ID] = [c_f].[LinkedEntityID] AND (([te].[RecordAccessModel] = N''RecordGrant'' AND (EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] WHERE [c_f].[AnchorType] IS NOT NULL AND [c_f].[LinkedEntityID] IS NOT NULL AND [rag].[EntityID] = [te].[ID] AND (([c_f].[LinkedRecordUUID] IS NOT NULL AND [rag].[RecordUUID] = [c_f].[LinkedRecordUUID]) OR ([c_f].[LinkedRecordUUID] IS NULL AND [rag].[RecordKey] = (CASE WHEN DATALENGTH(LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [c_f].[LinkedRecordID])))) <= 350 THEN CONVERT(NVARCHAR(350), LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [c_f].[LinkedRecordID])))) WHEN LEN(LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [c_f].[LinkedRecordID])))) > 350 AND PATINDEX(N''%['' + NCHAR(128) + N''-'' + NCHAR(65535) + N'']%'', LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [c_f].[LinkedRecordID]))) COLLATE Latin1_General_100_BIN2) = 0 THEN CONVERT(NVARCHAR(350), N''sha256:'' + LOWER(CONVERT(NVARCHAR(64), HASHBYTES(''SHA2_256'', CONVERT(VARCHAR(MAX), LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [c_f].[LinkedRecordID]))))), 2))) ELSE CONVERT(NVARCHAR(350), LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [c_f].[LinkedRecordID])))) END))) AND [rag].[PropagatesToLinked] = 1 AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [__mj].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE())))) OR ([te].[HasContainmentClosure] = 1 AND [c_f].[LinkedRecordUUID] IS NOT NULL AND EXISTS (SELECT 1 FROM [__mj].[RecordHierarchyClosure] AS [rhc_p] INNER JOIN [__mj].[RecordAccessGrant] AS [rag] ON [rag].[EntityID] = [rhc_p].[EntityID] AND [rag].[RecordUUID] = [rhc_p].[AncestorUUID] WHERE [c_f].[AnchorType] IS NOT NULL AND [c_f].[LinkedEntityID] IS NOT NULL AND [rhc_p].[EntityID] = [te].[ID] AND [rhc_p].[InheritanceScope] = N''Containment'' AND [rhc_p].[DescendantUUID] = [c_f].[LinkedRecordUUID] AND [rhc_p].[Depth] > 0 AND [rag].[PropagatesToLinked] = 1 AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [__mj].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE()))))))) OR ([te].[RecordAccessModel] = N''Catalog'' AND EXISTS (SELECT 1 FROM [__mj].[EntityPermission] AS [ep] INNER JOIN [__mj].[UserRole] AS [ur] ON [ur].[RoleID] = [ep].[RoleID] WHERE [c_f].[AnchorType] IS NOT NULL AND [c_f].[LinkedEntityID] IS NOT NULL AND [ep].[EntityID] = [te].[ID] AND [ur].[UserID] = ''{{UserID}}'' AND [ep].[CanRead] = 1 AND ([ep].[Type] IS NULL OR [ep].[Type] <> N''Deny'')) AND NOT EXISTS (SELECT 1 FROM [__mj].[EntityPermission] AS [epd] INNER JOIN [__mj].[UserRole] AS [urd] ON [urd].[RoleID] = [epd].[RoleID] WHERE [c_f].[AnchorType] IS NOT NULL AND [c_f].[LinkedEntityID] IS NOT NULL AND [epd].[EntityID] = [te].[ID] AND [urd].[UserID] = ''{{UserID}}'' AND [epd].[CanRead] = 1 AND [epd].[Type] = N''Deny''))))) OR (([c_f].[AnchorType] IS NULL OR [c_f].[LinkedEntityID] IS NULL OR [c_f].[LinkedRecordID] IS NULL) AND ([c_f].[TypeID] IS NULL OR [c_f].[TypeID] <> N''09E7A069-DB29-4329-BB29-4DF8CB998D94'') AND [c_f].[ParentID] IS NULL AND [c_f].[ProjectID] IS NOT NULL AND (LOWER([c_f].[AdditionalData]) LIKE N''%"inheritfolderaccess":true%'' OR LOWER([c_f].[AdditionalData]) LIKE N''%"inheritfolderaccess": true%'' OR LOWER([c_f].[AdditionalData]) LIKE N''%"inheritfolderaccess":"true"%'' OR LOWER([c_f].[AdditionalData]) LIKE N''%"inheritfolderaccess": "true"%'' OR LOWER([c_f].[AdditionalData]) LIKE N''%"inheritfolderaccess":1%'' OR LOWER([c_f].[AdditionalData]) LIKE N''%"inheritfolderaccess": 1%'') AND EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag_f] WHERE [c_f].[ProjectID] IS NOT NULL AND [rag_f].[EntityID] = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND [rag_f].[RecordUUID] = [c_f].[ProjectID] AND [rag_f].[CanRead] = 1 AND ([rag_f].[ExpiresAt] IS NULL OR [rag_f].[ExpiresAt] > GETUTCDATE()) AND (([rag_f].[PrincipalType] = N''Public'' OR ([rag_f].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [__mj].[UserEffectivePrincipal] AS [uep_f] WHERE [uep_f].[UserID] = ''{{UserID}}'' AND [uep_f].[PrincipalType] = [rag_f].[PrincipalType] AND [uep_f].[PrincipalID] = [rag_f].[PrincipalID] AND [uep_f].[MaxVisibilityTier] <= [rag_f].[MaxVisibilityTier] AND ([rag_f].[InheritUpHierarchy] = 1 OR [uep_f].[ViaHierarchy] = 0) AND ([uep_f].[ExpiresAt] IS NULL OR [uep_f].[ExpiresAt] > GETUTCDATE()))))))) OR [ID] IN (SELECT [ns_f].[AudioFileID] FROM [__mj].[NotetakerSession] AS [ns_f] WHERE [ns_f].[AudioFileID] IS NOT NULL AND EXISTS (SELECT 1 FROM [__mj].[RecordAccessGrant] AS [rag] WHERE [rag].[EntityID] = ''E50C590A-4FA8-4697-9C21-BD6C3A37F7DC'' AND [rag].[RecordUUID] = [ns_f].[ID] AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [__mj].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [__mj].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE()))))) OR [ID] IN (SELECT [aas_f].[RecordingFileID] FROM [__mj].[AIAgentSession] AS [aas_f] WHERE [aas_f].[RecordingFileID] IS NOT NULL AND [aas_f].[UserID] = ''{{UserID}}'' AND [aas_f].[UserID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR [ID] IN (SELECT [arm_f].[FileID] FROM [__mj].[AIAgentRunMedia] AS [arm_f] INNER JOIN [__mj].[AIAgentRun] AS [ar_f] ON [ar_f].[ID] = [arm_f].[AgentRunID] WHERE [arm_f].[FileID] IS NOT NULL AND [ar_f].[UserID] = ''{{UserID}}'' AND [ar_f].[UserID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR [ID] IN (SELECT [prm_f].[FileID] FROM [__mj].[AIPromptRunMedia] AS [prm_f] INNER JOIN [__mj].[AIAgentRunStep] AS [ars_f] ON [ars_f].[TargetLogID] = [prm_f].[PromptRunID] AND [ars_f].[StepType] = N''Prompt'' INNER JOIN [__mj].[AIAgentRun] AS [ar_pf] ON [ar_pf].[ID] = [ars_f].[AgentRunID] WHERE [prm_f].[FileID] IS NOT NULL AND [ar_pf].[UserID] = ''{{UserID}}'' AND [ar_pf].[UserID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR [ID] IN (SELECT [mrs_h].[FileID] FROM [__mj].[MeetingRecordingSegment] AS [mrs_h] INNER JOIN [__mj].[Meeting] AS [m_mrs] ON [m_mrs].[ID] = [mrs_h].[MeetingID] WHERE [mrs_h].[FileID] IS NOT NULL AND [m_mrs].[HostUserID] = ''{{UserID}}'' AND [m_mrs].[HostUserID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR [ID] IN (SELECT [mrs_p].[FileID] FROM [__mj].[MeetingRecordingSegment] AS [mrs_p] INNER JOIN [__mj].[MeetingParticipant] AS [mp_mrs] ON [mp_mrs].[MeetingID] = [mrs_p].[MeetingID] AND [mp_mrs].[BannedAt] IS NULL WHERE [mrs_p].[FileID] IS NOT NULL AND [mp_mrs].[UserID] = ''{{UserID}}'' AND [mp_mrs].[UserID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR [ID] IN (SELECT [bka_f].[FileID] FROM [__mj].[BrandKitAsset] AS [bka_f] WHERE [bka_f].[FileID] IS NOT NULL AND EXISTS (SELECT 1 FROM [__mj].[EntityPermission] AS [ep_c] INNER JOIN [__mj].[UserRole] AS [ur_c] ON [ur_c].[RoleID] = [ep_c].[RoleID] WHERE [ep_c].[EntityID] = ''712D12AA-7673-4221-A3FB-2BB7E4E50677'' AND [ur_c].[UserID] = ''{{UserID}}'' AND [ep_c].[CanRead] = 1 AND ([ep_c].[Type] IS NULL OR [ep_c].[Type] <> N''Deny'')) AND NOT EXISTS (SELECT 1 FROM [__mj].[EntityPermission] AS [epd_c] INNER JOIN [__mj].[UserRole] AS [urd_c] ON [urd_c].[RoleID] = [epd_c].[RoleID] WHERE [epd_c].[EntityID] = ''712D12AA-7673-4221-A3FB-2BB7E4E50677'' AND [urd_c].[UserID] = ''{{UserID}}'' AND [epd_c].[CanRead] = 1 AND [epd_c].[Type] = N''Deny'')) OR [ID] IN (SELECT [ci_f].[FileID] FROM [__mj].[ContentItem] AS [ci_f] WHERE [ci_f].[FileID] IS NOT NULL AND EXISTS (SELECT 1 FROM [__mj].[EntityPermission] AS [ep_c] INNER JOIN [__mj].[UserRole] AS [ur_c] ON [ur_c].[RoleID] = [ep_c].[RoleID] WHERE [ep_c].[EntityID] = ''B693AD50-0E66-EF11-A752-C0A5E8ACCB22'' AND [ur_c].[UserID] = ''{{UserID}}'' AND [ep_c].[CanRead] = 1 AND ([ep_c].[Type] IS NULL OR [ep_c].[Type] <> N''Deny'')) AND NOT EXISTS (SELECT 1 FROM [__mj].[EntityPermission] AS [epd_c] INNER JOIN [__mj].[UserRole] AS [urd_c] ON [urd_c].[RoleID] = [epd_c].[RoleID] WHERE [epd_c].[EntityID] = ''B693AD50-0E66-EF11-A752-C0A5E8ACCB22'' AND [urd_c].[UserID] = ''{{UserID}}'' AND [epd_c].[CanRead] = 1 AND [epd_c].[Type] = N''Deny'')) OR [ID] IN (SELECT [db_f].[FileID] FROM [__mj].[DiagnosticBundle] AS [db_f] WHERE [db_f].[FileID] IS NOT NULL AND EXISTS (SELECT 1 FROM [__mj].[EntityPermission] AS [ep_c] INNER JOIN [__mj].[UserRole] AS [ur_c] ON [ur_c].[RoleID] = [ep_c].[RoleID] WHERE [ep_c].[EntityID] = ''A385086E-1147-4042-AE36-D808CE850EF9'' AND [ur_c].[UserID] = ''{{UserID}}'' AND [ep_c].[CanRead] = 1 AND ([ep_c].[Type] IS NULL OR [ep_c].[Type] <> N''Deny'')) AND NOT EXISTS (SELECT 1 FROM [__mj].[EntityPermission] AS [epd_c] INNER JOIN [__mj].[UserRole] AS [urd_c] ON [urd_c].[RoleID] = [epd_c].[RoleID] WHERE [epd_c].[EntityID] = ''A385086E-1147-4042-AE36-D808CE850EF9'' AND [urd_c].[UserID] = ''{{UserID}}'' AND [epd_c].[CanRead] = 1 AND [epd_c].[Type] = N''Deny'')) OR [ID] IN (SELECT [mlm_f].[ArtifactFileID] FROM [__mj].[MLModel] AS [mlm_f] WHERE [mlm_f].[ArtifactFileID] IS NOT NULL AND EXISTS (SELECT 1 FROM [__mj].[EntityPermission] AS [ep_c] INNER JOIN [__mj].[UserRole] AS [ur_c] ON [ur_c].[RoleID] = [ep_c].[RoleID] WHERE [ep_c].[EntityID] = ''A3997636-011D-46E0-BC01-8B1E61E1087B'' AND [ur_c].[UserID] = ''{{UserID}}'' AND [ep_c].[CanRead] = 1 AND ([ep_c].[Type] IS NULL OR [ep_c].[Type] <> N''Deny'')) AND NOT EXISTS (SELECT 1 FROM [__mj].[EntityPermission] AS [epd_c] INNER JOIN [__mj].[UserRole] AS [urd_c] ON [urd_c].[RoleID] = [epd_c].[RoleID] WHERE [epd_c].[EntityID] = ''A3997636-011D-46E0-BC01-8B1E61E1087B'' AND [urd_c].[UserID] = ''{{UserID}}'' AND [epd_c].[CanRead] = 1 AND [epd_c].[Type] = N''Deny'')) OR EXISTS (SELECT 1 FROM [__mj].[MLTrainingSnapshot] AS [mts_f] WHERE ([mts_f].[MatrixFileID] = [File].[ID] OR [mts_f].[ProvenanceFileID] = [File].[ID] OR [mts_f].[RowManifestFileID] = [File].[ID]) AND EXISTS (SELECT 1 FROM [__mj].[EntityPermission] AS [ep_c] INNER JOIN [__mj].[UserRole] AS [ur_c] ON [ur_c].[RoleID] = [ep_c].[RoleID] WHERE [ep_c].[EntityID] = ''F36CDE0E-DBCD-4527-9AF6-66D8C710C8E6'' AND [ur_c].[UserID] = ''{{UserID}}'' AND [ep_c].[CanRead] = 1 AND ([ep_c].[Type] IS NULL OR [ep_c].[Type] <> N''Deny'')) AND NOT EXISTS (SELECT 1 FROM [__mj].[EntityPermission] AS [epd_c] INNER JOIN [__mj].[UserRole] AS [urd_c] ON [urd_c].[RoleID] = [epd_c].[RoleID] WHERE [epd_c].[EntityID] = ''F36CDE0E-DBCD-4527-9AF6-66D8C710C8E6'' AND [urd_c].[UserID] = ''{{UserID}}'' AND [epd_c].[CanRead] = 1 AND [epd_c].[Type] = N''Deny'')))',
    "PlatformVariants" = '{"FilterText":{"postgresql":"(\"ID\" IN (SELECT rag.\"RecordUUID\" FROM \"__mj\".\"RecordAccessGrant\" AS rag INNER JOIN \"__mj\".\"UserEffectivePrincipal\" AS uep ON uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" WHERE rag.\"EntityID\" = ''29248F34-2837-EF11-86D4-6045BDEE16E6'' AND rag.\"RecordUUID\" IS NOT NULL AND uep.\"UserID\" = ''{{UserID}}'' AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW()) AND rag.\"CanRead\" = TRUE AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW())) OR \"ID\" IN (SELECT rag_b.\"RecordUUID\" FROM \"__mj\".\"RecordAccessGrant\" AS rag_b WHERE rag_b.\"EntityID\" = ''29248F34-2837-EF11-86D4-6045BDEE16E6'' AND rag_b.\"RecordUUID\" IS NOT NULL AND rag_b.\"CanRead\" = TRUE AND (rag_b.\"ExpiresAt\" IS NULL OR rag_b.\"ExpiresAt\" > NOW()) AND (rag_b.\"PrincipalType\" = ''Public'' OR (rag_b.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')))) OR \"ID\" IN (SELECT al.\"FileID\" FROM \"__mj\".\"FileEntityRecordLink\" AS al INNER JOIN \"__mj\".\"Entity\" AS te ON te.\"ID\" = al.\"EntityID\" WHERE al.\"FileID\" IS NOT NULL AND al.\"EntityID\" IS NOT NULL AND al.\"EntityID\" NOT IN (''29248F34-2837-EF11-86D4-6045BDEE16E6'', ''58C8C895-E3AA-48C2-BA68-808337235873'', ''1615C276-3021-4A0B-B2E8-0121273577E8'', ''D4B4E749-81D8-4341-AE73-19B866CC20E6'', ''12248F34-2837-EF11-86D4-6045BDEE16E6'', ''355ECE47-BC5B-45D7-8B52-967446517137'', ''C43A32A6-3400-4A03-A0E3-8817D24C341D'', ''16AB21D1-8047-41B9-8AEA-CD253DED9743'', ''4EDC5656-949F-4FA4-B909-DFC61AD4E1C3'', ''DE8EE300-B423-4B86-9E92-B06CAF7F0C3E'', ''D2021771-50D7-4E0F-A2A8-27AC37E01B34'', ''F3C49FE2-B5D9-40D4-8562-6596261772A0'', ''99273DAD-560E-4ABC-8332-C97AB58B7463'', ''890BDDC2-36D4-4330-9D37-655655E3491E'', ''0BD74CB0-4984-4684-8D14-C396CB04C76D'', ''1AE6BA62-CE7F-457C-8FA3-E5D12EF86761'', ''AEB408D2-162A-49AE-9DC2-DBE9A21A3C01'', ''5D4BC8D7-AB3F-444E-B85A-FC89297887B2'', ''19846E1A-FD8E-405F-A0FA-42A7AA44758D'', ''C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111'', ''55E5A944-6ECD-491D-A4E9-99E1453FEBDB'', ''2B248F34-2837-EF11-86D4-6045BDEE16E6'', ''E70CB104-6DDB-4590-938B-988D5ECCBA80'', ''FE2D86F3-5F03-4CF7-80EE-8C3F6F938886'', ''2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D'', ''03BDCB52-1A3A-408A-8079-879493A8598A'', ''7CACEB65-9239-4708-9304-95CFA929FB16'', ''122ED707-2BC0-42E8-B25F-6BDDE7164962'', ''47805F46-7EC5-47B6-84E0-1696F4F3F0A6'', ''BB2D871A-6A6B-4A45-A591-459F25CE1D78'', ''B6C212B2-332C-4D3A-8341-7D0BFB100B3E'', ''3F0D6CE5-AC53-4BBA-874A-3161B480CD97'', ''9E7091CE-D7D8-45A3-A9F4-25EF63E914A4'', ''603A95CB-2FF5-4179-BB54-5FCBC966882E'', ''669F9AC2-2A15-4EE0-8012-3709CD861B7C'', ''7532F81D-FD61-4A7B-9039-FCC6900287A7'') AND ((te.\"RecordAccessModel\" = ''RecordGrant'' AND (EXISTS (SELECT 1 FROM \"__mj\".\"RecordAccessGrant\" AS rag WHERE rag.\"EntityID\" = al.\"EntityID\" AND ((al.\"RecordUUID\" IS NOT NULL AND rag.\"RecordUUID\" = al.\"RecordUUID\") OR (al.\"RecordUUID\" IS NULL AND rag.\"RecordKey\" = (CASE WHEN octet_length(convert_to(lower(btrim((al.\"RecordID\")::text, E'' \\t\\r\\n\\f\\v\\u00a0'')), ''UTF8'')) <= 350 THEN lower(btrim((al.\"RecordID\")::text, E'' \\t\\r\\n\\f\\v\\u00a0'')) ELSE ''sha256:'' || encode(sha256(convert_to(lower(btrim((al.\"RecordID\")::text, E'' \\t\\r\\n\\f\\v\\u00a0'')), ''UTF8'')), ''hex'') END))) AND rag.\"PropagatesToLinked\" = TRUE AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW())))) OR (te.\"HasContainmentClosure\" = TRUE AND al.\"RecordUUID\" IS NOT NULL AND EXISTS (SELECT 1 FROM \"__mj\".\"RecordHierarchyClosure\" AS rhc_p INNER JOIN \"__mj\".\"RecordAccessGrant\" AS rag ON rag.\"EntityID\" = rhc_p.\"EntityID\" AND rag.\"RecordUUID\" = rhc_p.\"AncestorUUID\" WHERE rhc_p.\"EntityID\" = al.\"EntityID\" AND rhc_p.\"InheritanceScope\" = ''Containment'' AND rhc_p.\"DescendantUUID\" = al.\"RecordUUID\" AND rhc_p.\"Depth\" > 0 AND rag.\"PropagatesToLinked\" = TRUE AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW()))))))) OR (te.\"RecordAccessModel\" = ''Catalog'' AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"FileEntityRecordLink\" AS al_scoped INNER JOIN \"__mj\".\"Entity\" AS te_scoped ON te_scoped.\"ID\" = al_scoped.\"EntityID\" WHERE al_scoped.\"FileID\" = al.\"FileID\" AND te_scoped.\"RecordAccessModel\" <> ''Catalog'') AND EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS ep INNER JOIN \"__mj\".\"UserRole\" AS ur ON ur.\"RoleID\" = ep.\"RoleID\" WHERE ep.\"EntityID\" = al.\"EntityID\" AND ur.\"UserID\" = ''{{UserID}}'' AND ep.\"CanRead\" = TRUE AND (ep.\"Type\" IS NULL OR ep.\"Type\" <> ''Deny'')) AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS epd INNER JOIN \"__mj\".\"UserRole\" AS urd ON urd.\"RoleID\" = epd.\"RoleID\" WHERE epd.\"EntityID\" = al.\"EntityID\" AND urd.\"UserID\" = ''{{UserID}}'' AND epd.\"CanRead\" = TRUE AND epd.\"Type\" = ''Deny'')) OR (te.\"RecordAccessModel\" = ''LegacyRowFilter'' AND al.\"RecordUUID\" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS epd_l INNER JOIN \"__mj\".\"UserRole\" AS urd_l ON urd_l.\"RoleID\" = epd_l.\"RoleID\" WHERE epd_l.\"EntityID\" = al.\"EntityID\" AND urd_l.\"UserID\" = ''{{UserID}}'' AND epd_l.\"CanRead\" = TRUE AND epd_l.\"Type\" = ''Deny'') AND EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS ep_l INNER JOIN \"__mj\".\"UserRole\" AS ur_l ON ur_l.\"RoleID\" = ep_l.\"RoleID\" WHERE ep_l.\"EntityID\" = al.\"EntityID\" AND ur_l.\"UserID\" = ''{{UserID}}'' AND ep_l.\"CanRead\" = TRUE AND (ep_l.\"Type\" IS NULL OR ep_l.\"Type\" <> ''Deny'') AND ((te.\"ID\" = ''A9F4E293-3D67-480A-99AB-9AC4ADFC232B'' AND (ep_l.\"ReadRLSFilterID\" IS NULL OR (ep_l.\"ReadRLSFilterID\" = ''B88C6E58-3CFE-4B89-B994-89C2F7E0474F'' AND EXISTS (SELECT 1 FROM \"__mj\".\"AIAgentSuggestion\" AS lt_0_0 WHERE lt_0_0.\"ID\" = al.\"RecordUUID\" AND ((lt_0_0.\"UserID\" = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM \"__mj\".\"User\" u LEFT JOIN \"__mj\".\"UserRole\" ur ON ur.\"UserID\" = u.\"ID\" LEFT JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE u.\"ID\" = ''{{UserID}}'' AND (BTRIM(u.\"Type\") = ''Owner'' OR r.\"Name\" IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration''))))))))) OR (te.\"ID\" = ''CDB135CC-6D3C-480B-90AE-25B7805F82C1'' AND (ep_l.\"ReadRLSFilterID\" IS NULL OR (ep_l.\"ReadRLSFilterID\" = ''6FCE5955-49D9-4AD8-98E1-595EFEC85133'' AND EXISTS (SELECT 1 FROM \"__mj\".\"AIAgent\" AS lt_1_0 WHERE lt_1_0.\"ID\" = al.\"RecordUUID\" AND ((lt_1_0.\"OwnerUserID\" = ''{{UserID}}'' OR (lt_1_0.\"BaseAgentID\" IS NULL AND lt_1_0.\"ID\" NOT IN (SELECT ap.\"AgentID\" FROM \"__mj\".\"AIAgentPermission\" ap WHERE ap.\"AgentID\" IS NOT NULL)) OR lt_1_0.\"ID\" IN (SELECT ap.\"AgentID\" FROM \"__mj\".\"AIAgentPermission\" ap WHERE ap.\"AgentID\" IS NOT NULL AND (ap.\"CanView\" = TRUE OR ap.\"CanRun\" = TRUE OR ap.\"CanEdit\" = TRUE OR ap.\"CanDelete\" = TRUE OR ap.\"CanInstantiate\" = TRUE) AND (ap.\"UserID\" = ''{{UserID}}'' OR ap.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"User\" u LEFT JOIN \"__mj\".\"UserRole\" ur ON ur.\"UserID\" = u.\"ID\" LEFT JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE u.\"ID\" = ''{{UserID}}'' AND (BTRIM(u.\"Type\") = ''Owner'' OR r.\"Name\" IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'', ''Agent Administrator''))))))) OR (ep_l.\"ReadRLSFilterID\" = ''D3A9E2C4-5F6B-4C7D-AE8F-9A0B1C2D3E4F'' AND EXISTS (SELECT 1 FROM \"__mj\".\"AIAgent\" AS lt_1_1 WHERE lt_1_1.\"ID\" = al.\"RecordUUID\" AND (lt_1_1.\"ID\" IN (SELECT cwi.\"PinnedAgentID\" FROM \"__mj\".\"ConversationWidgetInstance\" cwi WHERE cwi.\"Status\" = ''Active'' AND cwi.\"PinnedAgentID\" IS NOT NULL)))))) OR (te.\"ID\" = ''7C1C98D0-3978-4CE8-8E3F-C90301E59767'' AND (ep_l.\"ReadRLSFilterID\" IS NULL OR (ep_l.\"ReadRLSFilterID\" = ''E1AF0003-0000-4000-B000-000000000003'' AND EXISTS (SELECT 1 FROM \"__mj\".\"AIPromptRun\" AS lt_2_0 WHERE lt_2_0.\"ID\" = al.\"RecordUUID\" AND (lt_2_0.\"ID\" IN (SELECT ars.\"TargetLogID\" FROM \"__mj\".\"AIAgentRunStep\" ars INNER JOIN \"__mj\".\"AIAgentRun\" ar ON ar.\"ID\" = ars.\"AgentRunID\" WHERE ars.\"StepType\" = ''Prompt'' AND ars.\"TargetLogID\" IS NOT NULL AND ar.\"UserID\" = ''{{UserID}}'')))))) OR (te.\"ID\" = ''6D3D08A7-12F2-42EA-BD15-128FBE4A4259'' AND (ep_l.\"ReadRLSFilterID\" IS NULL OR (ep_l.\"ReadRLSFilterID\" = ''C04BCFB7-B880-44A6-9D6E-1633A4D03469'' AND EXISTS (SELECT 1 FROM \"__mj\".\"ApplicationRole\" AS lt_3_0 WHERE lt_3_0.\"ID\" = al.\"RecordUUID\" AND (lt_3_0.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}'')))))) OR (te.\"ID\" = ''3BED585D-B150-4899-AB06-8A19624EA9BE'' AND (ep_l.\"ReadRLSFilterID\" IS NULL OR (ep_l.\"ReadRLSFilterID\" = ''A7AAF229-B929-4A1E-9EA1-2123A0642CEA'' AND EXISTS (SELECT 1 FROM \"__mj\".\"FeatureValue\" AS lt_4_0 WHERE lt_4_0.\"ID\" = al.\"RecordUUID\" AND (lt_4_0.\"Source\" <> ''Model'' OR lt_4_0.\"MLModelScoringBindingID\" IN (SELECT b.\"ID\" FROM \"__mj\".\"MLModelScoringBinding\" b JOIN \"__mj\".\"vwUserHeldAuthorizations\" a ON a.\"AuthorizationID\" = b.\"ViewAuthorizationID\" WHERE a.\"UserID\" = ''{{UserID}}'')))))) OR (te.\"ID\" = ''1A487757-9198-4346-85CE-8A5374E82FE9'' AND (ep_l.\"ReadRLSFilterID\" IS NULL OR (ep_l.\"ReadRLSFilterID\" = ''462D8750-FF1F-4FEC-BF4B-074F1B451481'' AND EXISTS (SELECT 1 FROM \"__mj\".\"Graph\" AS lt_5_0 WHERE lt_5_0.\"ID\" = al.\"RecordUUID\" AND (((lt_5_0.\"ID\" NOT IN (SELECT d.\"GraphID\" FROM \"__mj\".\"GraphPermission\" d WHERE d.\"UserID\" = ''{{UserID}}'' AND d.\"PermissionLevel\" = ''None'') AND (lt_5_0.\"ID\" IN (SELECT gp.\"GraphID\" FROM \"__mj\".\"GraphPermission\" gp WHERE gp.\"PermissionLevel\" IN (''Read'', ''Use'', ''Approve'') AND (gp.\"UserID\" = ''{{UserID}}'' OR gp.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT ur.\"UserID\" FROM \"__mj\".\"UserRole\" ur INNER JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE ur.\"UserID\" = ''{{UserID}}'' AND LOWER(BTRIM(r.\"Name\")) IN (''system administrator'', ''administrator'', ''admin'', ''administration'')))) OR ''{{UserID}}'' IN (SELECT u.\"ID\" FROM \"__mj\".\"User\" u WHERE u.\"ID\" = ''{{UserID}}'' AND LOWER(BTRIM(u.\"Type\")) = ''owner''))))))) OR (te.\"ID\" = ''7FAA091D-C1A3-48A7-82D2-3D17729470F9'' AND (ep_l.\"ReadRLSFilterID\" IS NULL OR (ep_l.\"ReadRLSFilterID\" = ''4D421671-D531-4208-8068-2FC92685305A'' AND EXISTS (SELECT 1 FROM \"__mj\".\"RubricEvaluation\" AS lt_6_0 WHERE lt_6_0.\"ID\" = al.\"RecordUUID\" AND ((lt_6_0.\"EvaluatorUserID\" = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM \"__mj\".\"AuthorizationRole\" ar INNER JOIN \"__mj\".\"UserRole\" ur ON ur.\"RoleID\" = ar.\"RoleID\" INNER JOIN \"__mj\".\"Authorization\" auth ON auth.\"ID\" = ar.\"AuthorizationID\" WHERE ur.\"UserID\" = ''{{UserID}}'' AND auth.\"Name\" = ''Administer Rubric Evaluations'' AND auth.\"IsActive\" = TRUE AND ar.\"Type\" = ''Allow'' AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"AuthorizationRole\" denied INNER JOIN \"__mj\".\"UserRole\" deniedUserRole ON deniedUserRole.\"RoleID\" = denied.\"RoleID\" WHERE deniedUserRole.\"UserID\" = ''{{UserID}}'' AND denied.\"AuthorizationID\" = auth.\"ID\" AND denied.\"Type\" = ''Deny''))))))))))))) OR \"ID\" IN (SELECT av_f.\"FileID\" FROM \"__mj\".\"ArtifactVersion\" AS av_f INNER JOIN \"__mj\".\"Artifact\" AS a_f ON a_f.\"ID\" = av_f.\"ArtifactID\" WHERE av_f.\"FileID\" IS NOT NULL AND (((a_f.\"DelegateEntityID\" IS NULL OR a_f.\"DelegateRecordID\" IS NULL) AND (a_f.\"UserID\" = ''{{UserID}}'' AND a_f.\"UserID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')) OR EXISTS (SELECT 1 FROM \"__mj\".\"RecordAccessGrant\" AS rag WHERE rag.\"EntityID\" = ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'' AND rag.\"RecordUUID\" = a_f.\"ID\" AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW())))) OR EXISTS (SELECT 1 FROM \"__mj\".\"RecordHierarchyClosure\" AS rhc_p INNER JOIN \"__mj\".\"RecordAccessGrant\" AS rag ON rag.\"EntityID\" = rhc_p.\"EntityID\" AND rag.\"RecordUUID\" = rhc_p.\"AncestorUUID\" WHERE rhc_p.\"EntityID\" = ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'' AND rhc_p.\"InheritanceScope\" = ''Containment'' AND rhc_p.\"DescendantUUID\" = a_f.\"ID\" AND rhc_p.\"Depth\" > 0 AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW())))) OR (a_f.\"DelegateEntityID\" IS NOT NULL AND a_f.\"DelegateEntityID\" NOT IN (''58C8C895-E3AA-48C2-BA68-808337235873'', ''1615C276-3021-4A0B-B2E8-0121273577E8'', ''D4B4E749-81D8-4341-AE73-19B866CC20E6'', ''12248F34-2837-EF11-86D4-6045BDEE16E6'', ''355ECE47-BC5B-45D7-8B52-967446517137'', ''C43A32A6-3400-4A03-A0E3-8817D24C341D'', ''16AB21D1-8047-41B9-8AEA-CD253DED9743'', ''4EDC5656-949F-4FA4-B909-DFC61AD4E1C3'', ''DE8EE300-B423-4B86-9E92-B06CAF7F0C3E'', ''D2021771-50D7-4E0F-A2A8-27AC37E01B34'', ''F3C49FE2-B5D9-40D4-8562-6596261772A0'', ''99273DAD-560E-4ABC-8332-C97AB58B7463'', ''890BDDC2-36D4-4330-9D37-655655E3491E'', ''0BD74CB0-4984-4684-8D14-C396CB04C76D'', ''1AE6BA62-CE7F-457C-8FA3-E5D12EF86761'', ''AEB408D2-162A-49AE-9DC2-DBE9A21A3C01'', ''5D4BC8D7-AB3F-444E-B85A-FC89297887B2'', ''19846E1A-FD8E-405F-A0FA-42A7AA44758D'', ''C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111'', ''55E5A944-6ECD-491D-A4E9-99E1453FEBDB'', ''2B248F34-2837-EF11-86D4-6045BDEE16E6'', ''E70CB104-6DDB-4590-938B-988D5ECCBA80'', ''FE2D86F3-5F03-4CF7-80EE-8C3F6F938886'', ''2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D'', ''03BDCB52-1A3A-408A-8079-879493A8598A'', ''7CACEB65-9239-4708-9304-95CFA929FB16'', ''122ED707-2BC0-42E8-B25F-6BDDE7164962'', ''47805F46-7EC5-47B6-84E0-1696F4F3F0A6'', ''BB2D871A-6A6B-4A45-A591-459F25CE1D78'', ''B6C212B2-332C-4D3A-8341-7D0BFB100B3E'', ''3F0D6CE5-AC53-4BBA-874A-3161B480CD97'', ''9E7091CE-D7D8-45A3-A9F4-25EF63E914A4'', ''603A95CB-2FF5-4179-BB54-5FCBC966882E'', ''669F9AC2-2A15-4EE0-8012-3709CD861B7C'', ''7532F81D-FD61-4A7B-9039-FCC6900287A7'', ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'') AND EXISTS (SELECT 1 FROM \"__mj\".\"Entity\" AS te WHERE a_f.\"DelegateEntityID\" IS NOT NULL AND te.\"ID\" = a_f.\"DelegateEntityID\" AND ((te.\"RecordAccessModel\" = ''RecordGrant'' AND (EXISTS (SELECT 1 FROM \"__mj\".\"RecordAccessGrant\" AS rag WHERE a_f.\"DelegateEntityID\" IS NOT NULL AND rag.\"EntityID\" = te.\"ID\" AND ((a_f.\"DelegateRecordUUID\" IS NOT NULL AND rag.\"RecordUUID\" = a_f.\"DelegateRecordUUID\") OR (a_f.\"DelegateRecordUUID\" IS NULL AND rag.\"RecordKey\" = (CASE WHEN octet_length(convert_to(lower(btrim((a_f.\"DelegateRecordID\")::text, E'' \\t\\r\\n\\f\\v\\u00a0'')), ''UTF8'')) <= 350 THEN lower(btrim((a_f.\"DelegateRecordID\")::text, E'' \\t\\r\\n\\f\\v\\u00a0'')) ELSE ''sha256:'' || encode(sha256(convert_to(lower(btrim((a_f.\"DelegateRecordID\")::text, E'' \\t\\r\\n\\f\\v\\u00a0'')), ''UTF8'')), ''hex'') END))) AND rag.\"PropagatesToLinked\" = TRUE AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW())))) OR (te.\"HasContainmentClosure\" = TRUE AND a_f.\"DelegateRecordUUID\" IS NOT NULL AND EXISTS (SELECT 1 FROM \"__mj\".\"RecordHierarchyClosure\" AS rhc_p INNER JOIN \"__mj\".\"RecordAccessGrant\" AS rag ON rag.\"EntityID\" = rhc_p.\"EntityID\" AND rag.\"RecordUUID\" = rhc_p.\"AncestorUUID\" WHERE a_f.\"DelegateEntityID\" IS NOT NULL AND rhc_p.\"EntityID\" = te.\"ID\" AND rhc_p.\"InheritanceScope\" = ''Containment'' AND rhc_p.\"DescendantUUID\" = a_f.\"DelegateRecordUUID\" AND rhc_p.\"Depth\" > 0 AND rag.\"PropagatesToLinked\" = TRUE AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW()))))))) OR (te.\"RecordAccessModel\" = ''Catalog'' AND EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS ep INNER JOIN \"__mj\".\"UserRole\" AS ur ON ur.\"RoleID\" = ep.\"RoleID\" WHERE a_f.\"DelegateEntityID\" IS NOT NULL AND ep.\"EntityID\" = te.\"ID\" AND ur.\"UserID\" = ''{{UserID}}'' AND ep.\"CanRead\" = TRUE AND (ep.\"Type\" IS NULL OR ep.\"Type\" <> ''Deny'')) AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS epd INNER JOIN \"__mj\".\"UserRole\" AS urd ON urd.\"RoleID\" = epd.\"RoleID\" WHERE a_f.\"DelegateEntityID\" IS NOT NULL AND epd.\"EntityID\" = te.\"ID\" AND urd.\"UserID\" = ''{{UserID}}'' AND epd.\"CanRead\" = TRUE AND epd.\"Type\" = ''Deny''))))) OR a_f.\"ID\" IN (SELECT rhc_ca.\"DescendantUUID\" FROM \"__mj\".\"RecordHierarchyClosure\" AS rhc_ca INNER JOIN \"__mj\".\"CollectionArtifact\" AS ca ON ca.\"ArtifactID\" = rhc_ca.\"AncestorUUID\" WHERE rhc_ca.\"EntityID\" = ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'' AND rhc_ca.\"InheritanceScope\" = ''Containment'' AND ((rhc_ca.\"Depth\" = 0 AND ((a_f.\"DelegateEntityID\" IS NULL OR a_f.\"DelegateRecordID\" IS NULL) OR (a_f.\"DelegateEntityID\" = ''F89B45D0-ADF1-4168-B60F-D62D62B94822'' AND a_f.\"DelegateRecordUUID\" IS NOT NULL AND EXISTS (SELECT 1 FROM \"__mj\".\"NotetakerSession\" AS ns_d WHERE ns_d.\"ID\" = a_f.\"DelegateRecordUUID\" AND ns_d.\"VisibilityScope\" = ''Shared'')))) OR (rhc_ca.\"Depth\" > 0 AND EXISTS (SELECT 1 FROM \"__mj\".\"RecordAccessGrant\" AS rag_co WHERE rag_co.\"EntityID\" = ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'' AND rag_co.\"RecordUUID\" = rhc_ca.\"AncestorUUID\" AND rag_co.\"SourceKind\" = ''Owner''))) AND (EXISTS (SELECT 1 FROM \"__mj\".\"RecordAccessGrant\" AS rag_c WHERE rag_c.\"EntityID\" = ''FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'' AND rag_c.\"RecordUUID\" = ca.\"CollectionID\" AND rag_c.\"CanRead\" = TRUE AND (rag_c.\"ExpiresAt\" IS NULL OR rag_c.\"ExpiresAt\" > NOW()) AND ((rag_c.\"PrincipalType\" = ''Public'' OR (rag_c.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep_c WHERE uep_c.\"UserID\" = ''{{UserID}}'' AND uep_c.\"PrincipalType\" = rag_c.\"PrincipalType\" AND uep_c.\"PrincipalID\" = rag_c.\"PrincipalID\" AND uep_c.\"MaxVisibilityTier\" <= rag_c.\"MaxVisibilityTier\" AND (rag_c.\"InheritUpHierarchy\" = TRUE OR uep_c.\"ViaHierarchy\" = FALSE) AND (uep_c.\"ExpiresAt\" IS NULL OR uep_c.\"ExpiresAt\" > NOW())))) OR EXISTS (SELECT 1 FROM \"__mj\".\"RecordHierarchyClosure\" AS rhc_c INNER JOIN \"__mj\".\"RecordAccessGrant\" AS rag_c ON rag_c.\"EntityID\" = rhc_c.\"EntityID\" AND rag_c.\"RecordUUID\" = rhc_c.\"AncestorUUID\" WHERE rhc_c.\"EntityID\" = ''FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'' AND rhc_c.\"InheritanceScope\" = ''Containment'' AND rhc_c.\"DescendantUUID\" = ca.\"CollectionID\" AND rhc_c.\"Depth\" > 0 AND rag_c.\"CanRead\" = TRUE AND (rag_c.\"ExpiresAt\" IS NULL OR rag_c.\"ExpiresAt\" > NOW()) AND ((rag_c.\"PrincipalType\" = ''Public'' OR (rag_c.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep_c WHERE uep_c.\"UserID\" = ''{{UserID}}'' AND uep_c.\"PrincipalType\" = rag_c.\"PrincipalType\" AND uep_c.\"PrincipalID\" = rag_c.\"PrincipalID\" AND uep_c.\"MaxVisibilityTier\" <= rag_c.\"MaxVisibilityTier\" AND (rag_c.\"InheritUpHierarchy\" = TRUE OR uep_c.\"ViaHierarchy\" = FALSE) AND (uep_c.\"ExpiresAt\" IS NULL OR uep_c.\"ExpiresAt\" > NOW())))))))) OR EXISTS (SELECT 1 FROM \"__mj\".\"Conversation\" AS c_f WHERE c_f.\"__mj_DeletedAt\" IS NULL AND (c_f.\"RecordingFileID\" = \"File\".\"ID\" OR EXISTS (SELECT 1 FROM \"__mj\".\"ConversationDetailAttachment\" AS cda_f INNER JOIN \"__mj\".\"ConversationDetail\" AS cd_f ON cd_f.\"ID\" = cda_f.\"ConversationDetailID\" WHERE cda_f.\"FileID\" = \"File\".\"ID\" AND cd_f.\"ConversationID\" = c_f.\"ID\")) AND (((c_f.\"AnchorType\" IS NULL OR c_f.\"LinkedEntityID\" IS NULL OR c_f.\"LinkedRecordID\" IS NULL) AND (c_f.\"UserID\" = ''{{UserID}}'' AND c_f.\"UserID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')) OR EXISTS (SELECT 1 FROM \"__mj\".\"RecordAccessGrant\" AS rag WHERE rag.\"EntityID\" = ''13248F34-2837-EF11-86D4-6045BDEE16E6'' AND rag.\"RecordUUID\" = c_f.\"ID\" AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW())))) OR (c_f.\"AnchorType\" IS NOT NULL AND c_f.\"LinkedEntityID\" IS NOT NULL AND c_f.\"LinkedEntityID\" NOT IN (''58C8C895-E3AA-48C2-BA68-808337235873'', ''1615C276-3021-4A0B-B2E8-0121273577E8'', ''D4B4E749-81D8-4341-AE73-19B866CC20E6'', ''12248F34-2837-EF11-86D4-6045BDEE16E6'', ''355ECE47-BC5B-45D7-8B52-967446517137'', ''C43A32A6-3400-4A03-A0E3-8817D24C341D'', ''16AB21D1-8047-41B9-8AEA-CD253DED9743'', ''4EDC5656-949F-4FA4-B909-DFC61AD4E1C3'', ''DE8EE300-B423-4B86-9E92-B06CAF7F0C3E'', ''D2021771-50D7-4E0F-A2A8-27AC37E01B34'', ''F3C49FE2-B5D9-40D4-8562-6596261772A0'', ''99273DAD-560E-4ABC-8332-C97AB58B7463'', ''890BDDC2-36D4-4330-9D37-655655E3491E'', ''0BD74CB0-4984-4684-8D14-C396CB04C76D'', ''1AE6BA62-CE7F-457C-8FA3-E5D12EF86761'', ''AEB408D2-162A-49AE-9DC2-DBE9A21A3C01'', ''5D4BC8D7-AB3F-444E-B85A-FC89297887B2'', ''19846E1A-FD8E-405F-A0FA-42A7AA44758D'', ''C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111'', ''55E5A944-6ECD-491D-A4E9-99E1453FEBDB'', ''2B248F34-2837-EF11-86D4-6045BDEE16E6'', ''E70CB104-6DDB-4590-938B-988D5ECCBA80'', ''FE2D86F3-5F03-4CF7-80EE-8C3F6F938886'', ''2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D'', ''03BDCB52-1A3A-408A-8079-879493A8598A'', ''7CACEB65-9239-4708-9304-95CFA929FB16'', ''122ED707-2BC0-42E8-B25F-6BDDE7164962'', ''47805F46-7EC5-47B6-84E0-1696F4F3F0A6'', ''BB2D871A-6A6B-4A45-A591-459F25CE1D78'', ''B6C212B2-332C-4D3A-8341-7D0BFB100B3E'', ''3F0D6CE5-AC53-4BBA-874A-3161B480CD97'', ''9E7091CE-D7D8-45A3-A9F4-25EF63E914A4'', ''603A95CB-2FF5-4179-BB54-5FCBC966882E'', ''669F9AC2-2A15-4EE0-8012-3709CD861B7C'', ''7532F81D-FD61-4A7B-9039-FCC6900287A7'', ''13248F34-2837-EF11-86D4-6045BDEE16E6'', ''B46E1990-487D-45D6-B91E-A77D58ED0229'', ''02E26617-130C-4A5A-B4D2-76F06F01C6A1'') AND EXISTS (SELECT 1 FROM \"__mj\".\"Entity\" AS te WHERE c_f.\"AnchorType\" IS NOT NULL AND c_f.\"LinkedEntityID\" IS NOT NULL AND te.\"ID\" = c_f.\"LinkedEntityID\" AND ((te.\"RecordAccessModel\" = ''RecordGrant'' AND (EXISTS (SELECT 1 FROM \"__mj\".\"RecordAccessGrant\" AS rag WHERE c_f.\"AnchorType\" IS NOT NULL AND c_f.\"LinkedEntityID\" IS NOT NULL AND rag.\"EntityID\" = te.\"ID\" AND ((c_f.\"LinkedRecordUUID\" IS NOT NULL AND rag.\"RecordUUID\" = c_f.\"LinkedRecordUUID\") OR (c_f.\"LinkedRecordUUID\" IS NULL AND rag.\"RecordKey\" = (CASE WHEN octet_length(convert_to(lower(btrim((c_f.\"LinkedRecordID\")::text, E'' \\t\\r\\n\\f\\v\\u00a0'')), ''UTF8'')) <= 350 THEN lower(btrim((c_f.\"LinkedRecordID\")::text, E'' \\t\\r\\n\\f\\v\\u00a0'')) ELSE ''sha256:'' || encode(sha256(convert_to(lower(btrim((c_f.\"LinkedRecordID\")::text, E'' \\t\\r\\n\\f\\v\\u00a0'')), ''UTF8'')), ''hex'') END))) AND rag.\"PropagatesToLinked\" = TRUE AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW())))) OR (te.\"HasContainmentClosure\" = TRUE AND c_f.\"LinkedRecordUUID\" IS NOT NULL AND EXISTS (SELECT 1 FROM \"__mj\".\"RecordHierarchyClosure\" AS rhc_p INNER JOIN \"__mj\".\"RecordAccessGrant\" AS rag ON rag.\"EntityID\" = rhc_p.\"EntityID\" AND rag.\"RecordUUID\" = rhc_p.\"AncestorUUID\" WHERE c_f.\"AnchorType\" IS NOT NULL AND c_f.\"LinkedEntityID\" IS NOT NULL AND rhc_p.\"EntityID\" = te.\"ID\" AND rhc_p.\"InheritanceScope\" = ''Containment'' AND rhc_p.\"DescendantUUID\" = c_f.\"LinkedRecordUUID\" AND rhc_p.\"Depth\" > 0 AND rag.\"PropagatesToLinked\" = TRUE AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW()))))))) OR (te.\"RecordAccessModel\" = ''Catalog'' AND EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS ep INNER JOIN \"__mj\".\"UserRole\" AS ur ON ur.\"RoleID\" = ep.\"RoleID\" WHERE c_f.\"AnchorType\" IS NOT NULL AND c_f.\"LinkedEntityID\" IS NOT NULL AND ep.\"EntityID\" = te.\"ID\" AND ur.\"UserID\" = ''{{UserID}}'' AND ep.\"CanRead\" = TRUE AND (ep.\"Type\" IS NULL OR ep.\"Type\" <> ''Deny'')) AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS epd INNER JOIN \"__mj\".\"UserRole\" AS urd ON urd.\"RoleID\" = epd.\"RoleID\" WHERE c_f.\"AnchorType\" IS NOT NULL AND c_f.\"LinkedEntityID\" IS NOT NULL AND epd.\"EntityID\" = te.\"ID\" AND urd.\"UserID\" = ''{{UserID}}'' AND epd.\"CanRead\" = TRUE AND epd.\"Type\" = ''Deny''))))) OR ((c_f.\"AnchorType\" IS NULL OR c_f.\"LinkedEntityID\" IS NULL OR c_f.\"LinkedRecordID\" IS NULL) AND (c_f.\"TypeID\" IS NULL OR c_f.\"TypeID\" <> ''09E7A069-DB29-4329-BB29-4DF8CB998D94'') AND c_f.\"ParentID\" IS NULL AND c_f.\"ProjectID\" IS NOT NULL AND (LOWER(c_f.\"AdditionalData\") LIKE ''%\"inheritfolderaccess\":true%'' OR LOWER(c_f.\"AdditionalData\") LIKE ''%\"inheritfolderaccess\": true%'' OR LOWER(c_f.\"AdditionalData\") LIKE ''%\"inheritfolderaccess\":\"true\"%'' OR LOWER(c_f.\"AdditionalData\") LIKE ''%\"inheritfolderaccess\": \"true\"%'' OR LOWER(c_f.\"AdditionalData\") LIKE ''%\"inheritfolderaccess\":1%'' OR LOWER(c_f.\"AdditionalData\") LIKE ''%\"inheritfolderaccess\": 1%'') AND EXISTS (SELECT 1 FROM \"__mj\".\"RecordAccessGrant\" AS rag_f WHERE c_f.\"ProjectID\" IS NOT NULL AND rag_f.\"EntityID\" = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND rag_f.\"RecordUUID\" = c_f.\"ProjectID\" AND rag_f.\"CanRead\" = TRUE AND (rag_f.\"ExpiresAt\" IS NULL OR rag_f.\"ExpiresAt\" > NOW()) AND ((rag_f.\"PrincipalType\" = ''Public'' OR (rag_f.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep_f WHERE uep_f.\"UserID\" = ''{{UserID}}'' AND uep_f.\"PrincipalType\" = rag_f.\"PrincipalType\" AND uep_f.\"PrincipalID\" = rag_f.\"PrincipalID\" AND uep_f.\"MaxVisibilityTier\" <= rag_f.\"MaxVisibilityTier\" AND (rag_f.\"InheritUpHierarchy\" = TRUE OR uep_f.\"ViaHierarchy\" = FALSE) AND (uep_f.\"ExpiresAt\" IS NULL OR uep_f.\"ExpiresAt\" > NOW()))))))) OR \"ID\" IN (SELECT ns_f.\"AudioFileID\" FROM \"__mj\".\"NotetakerSession\" AS ns_f WHERE ns_f.\"AudioFileID\" IS NOT NULL AND EXISTS (SELECT 1 FROM \"__mj\".\"RecordAccessGrant\" AS rag WHERE rag.\"EntityID\" = ''F89B45D0-ADF1-4168-B60F-D62D62B94822'' AND rag.\"RecordUUID\" = ns_f.\"ID\" AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW()))))) OR \"ID\" IN (SELECT aas_f.\"RecordingFileID\" FROM \"__mj\".\"AIAgentSession\" AS aas_f WHERE aas_f.\"RecordingFileID\" IS NOT NULL AND aas_f.\"UserID\" = ''{{UserID}}'' AND aas_f.\"UserID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR \"ID\" IN (SELECT arm_f.\"FileID\" FROM \"__mj\".\"AIAgentRunMedia\" AS arm_f INNER JOIN \"__mj\".\"AIAgentRun\" AS ar_f ON ar_f.\"ID\" = arm_f.\"AgentRunID\" WHERE arm_f.\"FileID\" IS NOT NULL AND ar_f.\"UserID\" = ''{{UserID}}'' AND ar_f.\"UserID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR \"ID\" IN (SELECT prm_f.\"FileID\" FROM \"__mj\".\"AIPromptRunMedia\" AS prm_f INNER JOIN \"__mj\".\"AIAgentRunStep\" AS ars_f ON ars_f.\"TargetLogID\" = prm_f.\"PromptRunID\" AND ars_f.\"StepType\" = ''Prompt'' INNER JOIN \"__mj\".\"AIAgentRun\" AS ar_pf ON ar_pf.\"ID\" = ars_f.\"AgentRunID\" WHERE prm_f.\"FileID\" IS NOT NULL AND ar_pf.\"UserID\" = ''{{UserID}}'' AND ar_pf.\"UserID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR \"ID\" IN (SELECT mrs_h.\"FileID\" FROM \"__mj\".\"MeetingRecordingSegment\" AS mrs_h INNER JOIN \"__mj\".\"Meeting\" AS m_mrs ON m_mrs.\"ID\" = mrs_h.\"MeetingID\" WHERE mrs_h.\"FileID\" IS NOT NULL AND m_mrs.\"HostUserID\" = ''{{UserID}}'' AND m_mrs.\"HostUserID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR \"ID\" IN (SELECT mrs_p.\"FileID\" FROM \"__mj\".\"MeetingRecordingSegment\" AS mrs_p INNER JOIN \"__mj\".\"MeetingParticipant\" AS mp_mrs ON mp_mrs.\"MeetingID\" = mrs_p.\"MeetingID\" AND mp_mrs.\"BannedAt\" IS NULL WHERE mrs_p.\"FileID\" IS NOT NULL AND mp_mrs.\"UserID\" = ''{{UserID}}'' AND mp_mrs.\"UserID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR \"ID\" IN (SELECT bka_f.\"FileID\" FROM \"__mj\".\"BrandKitAsset\" AS bka_f WHERE bka_f.\"FileID\" IS NOT NULL AND EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS ep_c INNER JOIN \"__mj\".\"UserRole\" AS ur_c ON ur_c.\"RoleID\" = ep_c.\"RoleID\" WHERE ep_c.\"EntityID\" = ''712D12AA-7673-4221-A3FB-2BB7E4E50677'' AND ur_c.\"UserID\" = ''{{UserID}}'' AND ep_c.\"CanRead\" = TRUE AND (ep_c.\"Type\" IS NULL OR ep_c.\"Type\" <> ''Deny'')) AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS epd_c INNER JOIN \"__mj\".\"UserRole\" AS urd_c ON urd_c.\"RoleID\" = epd_c.\"RoleID\" WHERE epd_c.\"EntityID\" = ''712D12AA-7673-4221-A3FB-2BB7E4E50677'' AND urd_c.\"UserID\" = ''{{UserID}}'' AND epd_c.\"CanRead\" = TRUE AND epd_c.\"Type\" = ''Deny'')) OR \"ID\" IN (SELECT ci_f.\"FileID\" FROM \"__mj\".\"ContentItem\" AS ci_f WHERE ci_f.\"FileID\" IS NOT NULL AND EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS ep_c INNER JOIN \"__mj\".\"UserRole\" AS ur_c ON ur_c.\"RoleID\" = ep_c.\"RoleID\" WHERE ep_c.\"EntityID\" = ''B693AD50-0E66-EF11-A752-C0A5E8ACCB22'' AND ur_c.\"UserID\" = ''{{UserID}}'' AND ep_c.\"CanRead\" = TRUE AND (ep_c.\"Type\" IS NULL OR ep_c.\"Type\" <> ''Deny'')) AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS epd_c INNER JOIN \"__mj\".\"UserRole\" AS urd_c ON urd_c.\"RoleID\" = epd_c.\"RoleID\" WHERE epd_c.\"EntityID\" = ''B693AD50-0E66-EF11-A752-C0A5E8ACCB22'' AND urd_c.\"UserID\" = ''{{UserID}}'' AND epd_c.\"CanRead\" = TRUE AND epd_c.\"Type\" = ''Deny'')) OR \"ID\" IN (SELECT db_f.\"FileID\" FROM \"__mj\".\"DiagnosticBundle\" AS db_f WHERE db_f.\"FileID\" IS NOT NULL AND EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS ep_c INNER JOIN \"__mj\".\"UserRole\" AS ur_c ON ur_c.\"RoleID\" = ep_c.\"RoleID\" WHERE ep_c.\"EntityID\" = ''A385086E-1147-4042-AE36-D808CE850EF9'' AND ur_c.\"UserID\" = ''{{UserID}}'' AND ep_c.\"CanRead\" = TRUE AND (ep_c.\"Type\" IS NULL OR ep_c.\"Type\" <> ''Deny'')) AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS epd_c INNER JOIN \"__mj\".\"UserRole\" AS urd_c ON urd_c.\"RoleID\" = epd_c.\"RoleID\" WHERE epd_c.\"EntityID\" = ''A385086E-1147-4042-AE36-D808CE850EF9'' AND urd_c.\"UserID\" = ''{{UserID}}'' AND epd_c.\"CanRead\" = TRUE AND epd_c.\"Type\" = ''Deny'')) OR \"ID\" IN (SELECT mlm_f.\"ArtifactFileID\" FROM \"__mj\".\"MLModel\" AS mlm_f WHERE mlm_f.\"ArtifactFileID\" IS NOT NULL AND EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS ep_c INNER JOIN \"__mj\".\"UserRole\" AS ur_c ON ur_c.\"RoleID\" = ep_c.\"RoleID\" WHERE ep_c.\"EntityID\" = ''A3997636-011D-46E0-BC01-8B1E61E1087B'' AND ur_c.\"UserID\" = ''{{UserID}}'' AND ep_c.\"CanRead\" = TRUE AND (ep_c.\"Type\" IS NULL OR ep_c.\"Type\" <> ''Deny'')) AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS epd_c INNER JOIN \"__mj\".\"UserRole\" AS urd_c ON urd_c.\"RoleID\" = epd_c.\"RoleID\" WHERE epd_c.\"EntityID\" = ''A3997636-011D-46E0-BC01-8B1E61E1087B'' AND urd_c.\"UserID\" = ''{{UserID}}'' AND epd_c.\"CanRead\" = TRUE AND epd_c.\"Type\" = ''Deny'')) OR EXISTS (SELECT 1 FROM \"__mj\".\"MLTrainingSnapshot\" AS mts_f WHERE (mts_f.\"MatrixFileID\" = \"File\".\"ID\" OR mts_f.\"ProvenanceFileID\" = \"File\".\"ID\" OR mts_f.\"RowManifestFileID\" = \"File\".\"ID\") AND EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS ep_c INNER JOIN \"__mj\".\"UserRole\" AS ur_c ON ur_c.\"RoleID\" = ep_c.\"RoleID\" WHERE ep_c.\"EntityID\" = ''F36CDE0E-DBCD-4527-9AF6-66D8C710C8E6'' AND ur_c.\"UserID\" = ''{{UserID}}'' AND ep_c.\"CanRead\" = TRUE AND (ep_c.\"Type\" IS NULL OR ep_c.\"Type\" <> ''Deny'')) AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS epd_c INNER JOIN \"__mj\".\"UserRole\" AS urd_c ON urd_c.\"RoleID\" = epd_c.\"RoleID\" WHERE epd_c.\"EntityID\" = ''F36CDE0E-DBCD-4527-9AF6-66D8C710C8E6'' AND urd_c.\"UserID\" = ''{{UserID}}'' AND epd_c.\"CanRead\" = TRUE AND epd_c.\"Type\" = ''Deny'')))"},"_meta":{"translatedBy":"generator","sourceDialect":"sqlserver","verified":true,"templateHash":"49f1a1387e17345dae65224b8c85f615f50d8f7270f318252211bc0a4aa2f5b6","templateMarker":"-- @mj-rls-template-hash: 49f1a1387e17345dae65224b8c85f615f50d8f7270f318252211bc0a4aa2f5b6","templateSpec":{"AnchorEntityID":"29248F34-2837-EF11-86D4-6045BDEE16E6","AnchorTableName":"File","AnchorPrimaryKeyColumn":"ID","DirectOwnerField":null,"DirectNonAnchoredGuardColumn":null,"VisibilityField":null,"InternalVisibilityValues":[],"LinkTableSchema":"__mj","LinkTableName":"FileEntityRecordLink","LinkFKColumn":"FileID","IsSelfAnchoredLink":false,"SelfAnchorConditionColumn":null,"TargetEntityIDColumn":"EntityID","TargetRecordIDColumn":"RecordID","TargetRecordUUIDColumn":"RecordUUID","UseContainmentOnAnchor":false,"CoreSchema":"__mj","LegacyRowFilterTargets":[{"EntityID":"A9F4E293-3D67-480A-99AB-9AC4ADFC232B","SchemaName":"__mj","BaseTable":"AIAgentSuggestion","PrimaryKeyColumn":"ID","CheckEntityPermissions":true,"RoleFilters":[{"FilterID":"B88C6E58-3CFE-4B89-B994-89C2F7E0474F","SqlServerReadFilterSQL":"([lt_0_0].[UserID] = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM [__mj].[User] [u] LEFT JOIN [__mj].[UserRole] [ur] ON [ur].[UserID] = [u].[ID] LEFT JOIN [__mj].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [u].[ID] = ''{{UserID}}'' AND (LTRIM(RTRIM([u].[Type])) = ''Owner'' OR [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration''))))","PostgresReadFilterSQL":"(lt_0_0.\"UserID\" = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM \"__mj\".\"User\" u LEFT JOIN \"__mj\".\"UserRole\" ur ON ur.\"UserID\" = u.\"ID\" LEFT JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE u.\"ID\" = ''{{UserID}}'' AND (BTRIM(u.\"Type\") = ''Owner'' OR r.\"Name\" IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration''))))"}]},{"EntityID":"CDB135CC-6D3C-480B-90AE-25B7805F82C1","SchemaName":"__mj","BaseTable":"AIAgent","PrimaryKeyColumn":"ID","CheckEntityPermissions":true,"RoleFilters":[{"FilterID":"6FCE5955-49D9-4AD8-98E1-595EFEC85133","SqlServerReadFilterSQL":"([lt_1_0].[OwnerUserID] = ''{{UserID}}'' OR ([lt_1_0].[BaseAgentID] IS NULL AND [lt_1_0].[ID] NOT IN (SELECT [ap].[AgentID] FROM [__mj].[AIAgentPermission] [ap] WHERE [ap].[AgentID] IS NOT NULL)) OR [lt_1_0].[ID] IN (SELECT [ap].[AgentID] FROM [__mj].[AIAgentPermission] [ap] WHERE [ap].[AgentID] IS NOT NULL AND ([ap].[CanView] = 1 OR [ap].[CanRun] = 1 OR [ap].[CanEdit] = 1 OR [ap].[CanDelete] = 1 OR [ap].[CanInstantiate] = 1) AND ([ap].[UserID] = ''{{UserID}}'' OR [ap].[RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))) OR EXISTS (SELECT 1 FROM [__mj].[User] [u] LEFT JOIN [__mj].[UserRole] [ur] ON [ur].[UserID] = [u].[ID] LEFT JOIN [__mj].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [u].[ID] = ''{{UserID}}'' AND (LTRIM(RTRIM([u].[Type])) = ''Owner'' OR [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'', ''Agent Administrator''))))","PostgresReadFilterSQL":"(lt_1_0.\"OwnerUserID\" = ''{{UserID}}'' OR (lt_1_0.\"BaseAgentID\" IS NULL AND lt_1_0.\"ID\" NOT IN (SELECT ap.\"AgentID\" FROM \"__mj\".\"AIAgentPermission\" ap WHERE ap.\"AgentID\" IS NOT NULL)) OR lt_1_0.\"ID\" IN (SELECT ap.\"AgentID\" FROM \"__mj\".\"AIAgentPermission\" ap WHERE ap.\"AgentID\" IS NOT NULL AND (ap.\"CanView\" = TRUE OR ap.\"CanRun\" = TRUE OR ap.\"CanEdit\" = TRUE OR ap.\"CanDelete\" = TRUE OR ap.\"CanInstantiate\" = TRUE) AND (ap.\"UserID\" = ''{{UserID}}'' OR ap.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"User\" u LEFT JOIN \"__mj\".\"UserRole\" ur ON ur.\"UserID\" = u.\"ID\" LEFT JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE u.\"ID\" = ''{{UserID}}'' AND (BTRIM(u.\"Type\") = ''Owner'' OR r.\"Name\" IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'', ''Agent Administrator''))))"},{"FilterID":"D3A9E2C4-5F6B-4C7D-AE8F-9A0B1C2D3E4F","SqlServerReadFilterSQL":"[lt_1_1].[ID] IN (SELECT [cwi].[PinnedAgentID] FROM [__mj].[ConversationWidgetInstance] [cwi] WHERE [cwi].[Status] = N''Active'' AND [cwi].[PinnedAgentID] IS NOT NULL)","PostgresReadFilterSQL":"lt_1_1.\"ID\" IN (SELECT cwi.\"PinnedAgentID\" FROM \"__mj\".\"ConversationWidgetInstance\" cwi WHERE cwi.\"Status\" = ''Active'' AND cwi.\"PinnedAgentID\" IS NOT NULL)"}]},{"EntityID":"7C1C98D0-3978-4CE8-8E3F-C90301E59767","SchemaName":"__mj","BaseTable":"AIPromptRun","PrimaryKeyColumn":"ID","CheckEntityPermissions":true,"RoleFilters":[{"FilterID":"E1AF0003-0000-4000-B000-000000000003","SqlServerReadFilterSQL":"[lt_2_0].[ID] IN (SELECT [ars].[TargetLogID] FROM [__mj].[AIAgentRunStep] [ars] INNER JOIN [__mj].[AIAgentRun] [ar] ON [ar].[ID] = [ars].[AgentRunID] WHERE [ars].[StepType] = N''Prompt'' AND [ars].[TargetLogID] IS NOT NULL AND [ar].[UserID] = ''{{UserID}}'')","PostgresReadFilterSQL":"lt_2_0.\"ID\" IN (SELECT ars.\"TargetLogID\" FROM \"__mj\".\"AIAgentRunStep\" ars INNER JOIN \"__mj\".\"AIAgentRun\" ar ON ar.\"ID\" = ars.\"AgentRunID\" WHERE ars.\"StepType\" = ''Prompt'' AND ars.\"TargetLogID\" IS NOT NULL AND ar.\"UserID\" = ''{{UserID}}'')"}]},{"EntityID":"6D3D08A7-12F2-42EA-BD15-128FBE4A4259","SchemaName":"__mj","BaseTable":"ApplicationRole","PrimaryKeyColumn":"ID","CheckEntityPermissions":true,"RoleFilters":[{"FilterID":"C04BCFB7-B880-44A6-9D6E-1633A4D03469","SqlServerReadFilterSQL":"[lt_3_0].[RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}'')","PostgresReadFilterSQL":"lt_3_0.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}'')"}]},{"EntityID":"3BED585D-B150-4899-AB06-8A19624EA9BE","SchemaName":"__mj","BaseTable":"FeatureValue","PrimaryKeyColumn":"ID","CheckEntityPermissions":true,"RoleFilters":[{"FilterID":"A7AAF229-B929-4A1E-9EA1-2123A0642CEA","SqlServerReadFilterSQL":"[lt_4_0].[Source] <> ''Model'' OR [lt_4_0].[MLModelScoringBindingID] IN (SELECT b.ID FROM __mj.MLModelScoringBinding b JOIN __mj.vwUserHeldAuthorizations a ON a.AuthorizationID = b.ViewAuthorizationID WHERE a.UserID = ''{{UserID}}'')","PostgresReadFilterSQL":"lt_4_0.\"Source\" <> ''Model'' OR lt_4_0.\"MLModelScoringBindingID\" IN (SELECT b.\"ID\" FROM \"__mj\".\"MLModelScoringBinding\" b JOIN \"__mj\".\"vwUserHeldAuthorizations\" a ON a.\"AuthorizationID\" = b.\"ViewAuthorizationID\" WHERE a.\"UserID\" = ''{{UserID}}'')"}]},{"EntityID":"1A487757-9198-4346-85CE-8A5374E82FE9","SchemaName":"__mj","BaseTable":"Graph","PrimaryKeyColumn":"ID","CheckEntityPermissions":true,"RoleFilters":[{"FilterID":"462D8750-FF1F-4FEC-BF4B-074F1B451481","SqlServerReadFilterSQL":"(([lt_5_0].[ID] NOT IN (SELECT [d].[GraphID] FROM [__mj].[GraphPermission] [d] WHERE [d].[UserID] = ''{{UserID}}'' AND [d].[PermissionLevel] = ''None'') AND ([lt_5_0].[ID] IN (SELECT [gp].[GraphID] FROM [__mj].[GraphPermission] [gp] WHERE [gp].[PermissionLevel] IN (''Read'', ''Use'', ''Approve'') AND ([gp].[UserID] = ''{{UserID}}'' OR [gp].[RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT [ur].[UserID] FROM [__mj].[UserRole] [ur] INNER JOIN [__mj].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [ur].[UserID] = ''{{UserID}}'' AND [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'')))) OR ''{{UserID}}'' IN (SELECT [u].[ID] FROM [__mj].[User] [u] WHERE [u].[ID] = ''{{UserID}}'' AND LTRIM(RTRIM([u].[Type])) = ''Owner''))","PostgresReadFilterSQL":"((lt_5_0.\"ID\" NOT IN (SELECT d.\"GraphID\" FROM \"__mj\".\"GraphPermission\" d WHERE d.\"UserID\" = ''{{UserID}}'' AND d.\"PermissionLevel\" = ''None'') AND (lt_5_0.\"ID\" IN (SELECT gp.\"GraphID\" FROM \"__mj\".\"GraphPermission\" gp WHERE gp.\"PermissionLevel\" IN (''Read'', ''Use'', ''Approve'') AND (gp.\"UserID\" = ''{{UserID}}'' OR gp.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT ur.\"UserID\" FROM \"__mj\".\"UserRole\" ur INNER JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE ur.\"UserID\" = ''{{UserID}}'' AND LOWER(BTRIM(r.\"Name\")) IN (''system administrator'', ''administrator'', ''admin'', ''administration'')))) OR ''{{UserID}}'' IN (SELECT u.\"ID\" FROM \"__mj\".\"User\" u WHERE u.\"ID\" = ''{{UserID}}'' AND LOWER(BTRIM(u.\"Type\")) = ''owner''))"}]},{"EntityID":"7FAA091D-C1A3-48A7-82D2-3D17729470F9","SchemaName":"__mj","BaseTable":"RubricEvaluation","PrimaryKeyColumn":"ID","CheckEntityPermissions":true,"RoleFilters":[{"FilterID":"4D421671-D531-4208-8068-2FC92685305A","SqlServerReadFilterSQL":"([lt_6_0].[EvaluatorUserID] = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM [__mj].[AuthorizationRole] AS [ar] INNER JOIN [__mj].[UserRole] AS [ur] ON [ur].[RoleID] = [ar].[RoleID] INNER JOIN [__mj].[Authorization] AS [auth] ON [auth].[ID] = [ar].[AuthorizationID] WHERE [ur].[UserID] = ''{{UserID}}'' AND [auth].[Name] = N''Administer Rubric Evaluations'' AND [auth].[IsActive] = 1 AND [ar].[Type] = N''Allow'' AND NOT EXISTS (SELECT 1 FROM [__mj].[AuthorizationRole] AS [denied] INNER JOIN [__mj].[UserRole] AS [deniedUserRole] ON [deniedUserRole].[RoleID] = [denied].[RoleID] WHERE [deniedUserRole].[UserID] = ''{{UserID}}'' AND [denied].[AuthorizationID] = [auth].[ID] AND [denied].[Type] = N''Deny'')))","PostgresReadFilterSQL":"(lt_6_0.\"EvaluatorUserID\" = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM \"__mj\".\"AuthorizationRole\" ar INNER JOIN \"__mj\".\"UserRole\" ur ON ur.\"RoleID\" = ar.\"RoleID\" INNER JOIN \"__mj\".\"Authorization\" auth ON auth.\"ID\" = ar.\"AuthorizationID\" WHERE ur.\"UserID\" = ''{{UserID}}'' AND auth.\"Name\" = ''Administer Rubric Evaluations'' AND auth.\"IsActive\" = TRUE AND ar.\"Type\" = ''Allow'' AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"AuthorizationRole\" denied INNER JOIN \"__mj\".\"UserRole\" deniedUserRole ON deniedUserRole.\"RoleID\" = denied.\"RoleID\" WHERE deniedUserRole.\"UserID\" = ''{{UserID}}'' AND denied.\"AuthorizationID\" = auth.\"ID\" AND denied.\"Type\" = ''Deny'')))"}]}],"ExtraAccessBranches":[{"Kind":"NestedAttachmentTarget","OuterMatchColumn":"ID","TargetSchema":"__mj","TargetTable":"Artifact","TargetAlias":"a_f","TargetPKColumn":"ID","ViaSingleJoin":{"SchemaName":"__mj","TableName":"ArtifactVersion","Alias":"av_f","OuterFKColumn":"FileID","TargetFKColumn":"ArtifactID"},"TargetSpec":{"AnchorEntityID":"F48D2341-8667-40BB-BCA8-87D7F80E16CD","AnchorTableName":"Artifact","AnchorPrimaryKeyColumn":"ID","DirectOwnerField":"UserID","DirectNonAnchoredGuardColumn":null,"DirectNonAnchoredGuardColumns":["DelegateEntityID","DelegateRecordID"],"VisibilityField":null,"InternalVisibilityValues":[],"LinkTableSchema":"__mj","LinkTableName":"Artifact","LinkFKColumn":null,"IsSelfAnchoredLink":true,"SelfAnchorConditionColumn":null,"TargetEntityIDColumn":"DelegateEntityID","TargetRecordIDColumn":"DelegateRecordID","TargetRecordUUIDColumn":"DelegateRecordUUID","UseContainmentOnAnchor":true,"CoreSchema":"__mj","LegacyRowFilterTargets":[],"CollectionMembershipSpec":{"CollectionEntityID":"FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E","JunctionSchema":"__mj","JunctionTable":"CollectionArtifact","JunctionCollectionIDColumn":"CollectionID","JunctionVersionIDColumn":null,"VersionSchema":null,"VersionTable":null,"VersionTargetIDColumn":null,"JunctionDirectTargetIDColumn":"ArtifactID","IncludeContainmentAncestors":true,"GuardColumnsAnyNull":["DelegateEntityID","DelegateRecordID"],"DeferDelegate":{"DelegateEntityIDColumn":"DelegateEntityID","DelegateRecordUUIDColumn":"DelegateRecordUUID","DelegateEntityID":"E50C590A-4FA8-4697-9C21-BD6C3A37F7DC","PostgresDelegateEntityID":"F89B45D0-ADF1-4168-B60F-D62D62B94822","TargetSchema":"__mj","TargetTable":"NotetakerSession","TargetPKColumn":"ID","VisibilityField":"VisibilityScope","DeferValues":["Shared"]}},"ExcludeTargetEntityIDs":["58C8C895-E3AA-48C2-BA68-808337235873","1615C276-3021-4A0B-B2E8-0121273577E8","D4B4E749-81D8-4341-AE73-19B866CC20E6","12248F34-2837-EF11-86D4-6045BDEE16E6","355ECE47-BC5B-45D7-8B52-967446517137","C43A32A6-3400-4A03-A0E3-8817D24C341D","16AB21D1-8047-41B9-8AEA-CD253DED9743","4EDC5656-949F-4FA4-B909-DFC61AD4E1C3","DE8EE300-B423-4B86-9E92-B06CAF7F0C3E","D2021771-50D7-4E0F-A2A8-27AC37E01B34","F3C49FE2-B5D9-40D4-8562-6596261772A0","99273DAD-560E-4ABC-8332-C97AB58B7463","890BDDC2-36D4-4330-9D37-655655E3491E","0BD74CB0-4984-4684-8D14-C396CB04C76D","1AE6BA62-CE7F-457C-8FA3-E5D12EF86761","AEB408D2-162A-49AE-9DC2-DBE9A21A3C01","5D4BC8D7-AB3F-444E-B85A-FC89297887B2","19846E1A-FD8E-405F-A0FA-42A7AA44758D","C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111","55E5A944-6ECD-491D-A4E9-99E1453FEBDB","2B248F34-2837-EF11-86D4-6045BDEE16E6","E70CB104-6DDB-4590-938B-988D5ECCBA80","FE2D86F3-5F03-4CF7-80EE-8C3F6F938886","2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D","03BDCB52-1A3A-408A-8079-879493A8598A","7CACEB65-9239-4708-9304-95CFA929FB16","122ED707-2BC0-42E8-B25F-6BDDE7164962","47805F46-7EC5-47B6-84E0-1696F4F3F0A6","BB2D871A-6A6B-4A45-A591-459F25CE1D78","B6C212B2-332C-4D3A-8341-7D0BFB100B3E","3F0D6CE5-AC53-4BBA-874A-3161B480CD97","9E7091CE-D7D8-45A3-A9F4-25EF63E914A4","603A95CB-2FF5-4179-BB54-5FCBC966882E","669F9AC2-2A15-4EE0-8012-3709CD861B7C","7532F81D-FD61-4A7B-9039-FCC6900287A7","F48D2341-8667-40BB-BCA8-87D7F80E16CD"],"OuterTableAlias":"a_f"}},{"Kind":"NestedAttachmentTarget","OuterMatchColumn":"ID","TargetSchema":"__mj","TargetTable":"Conversation","TargetAlias":"c_f","TargetPKColumn":"ID","SoftDeleteColumn":"__mj_DeletedAt","DirectMatchColumns":["RecordingFileID"],"ViaTwoHopJoin":{"LeafSchema":"__mj","LeafTable":"ConversationDetailAttachment","LeafAlias":"cda_f","LeafOuterFKColumn":"FileID","LeafParentFKColumn":"ConversationDetailID","ParentSchema":"__mj","ParentTable":"ConversationDetail","ParentAlias":"cd_f","ParentPKColumn":"ID","ParentTargetFKColumn":"ConversationID"},"TargetSpec":{"AnchorEntityID":"13248F34-2837-EF11-86D4-6045BDEE16E6","AnchorTableName":"Conversation","AnchorPrimaryKeyColumn":"ID","DirectOwnerField":"UserID","DirectNonAnchoredGuardColumn":null,"DirectNonAnchoredGuardColumns":["AnchorType","LinkedEntityID","LinkedRecordID"],"VisibilityField":null,"InternalVisibilityValues":[],"LinkTableSchema":"__mj","LinkTableName":"Conversation","LinkFKColumn":null,"IsSelfAnchoredLink":true,"SelfAnchorConditionColumn":"AnchorType","TargetEntityIDColumn":"LinkedEntityID","TargetRecordIDColumn":"LinkedRecordID","TargetRecordUUIDColumn":"LinkedRecordUUID","UseContainmentOnAnchor":false,"CoreSchema":"__mj","LegacyRowFilterTargets":[],"FolderInheritSpec":{"FolderEntityID":"B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A","FolderIDColumn":"ProjectID","ParentExclusionColumn":"ParentID","OptInJsonColumn":"AdditionalData","OptInTrueSpellings":["\"inheritfolderaccess\":true","\"inheritfolderaccess\": true","\"inheritfolderaccess\":\"true\"","\"inheritfolderaccess\": \"true\"","\"inheritfolderaccess\":1","\"inheritfolderaccess\": 1"],"ExcludeTypeColumn":"TypeID","ExcludeTypeValue":"09E7A069-DB29-4329-BB29-4DF8CB998D94","ExcludeAnchoredColumns":["AnchorType","LinkedEntityID","LinkedRecordID"]},"ExcludeTargetEntityIDs":["58C8C895-E3AA-48C2-BA68-808337235873","1615C276-3021-4A0B-B2E8-0121273577E8","D4B4E749-81D8-4341-AE73-19B866CC20E6","12248F34-2837-EF11-86D4-6045BDEE16E6","355ECE47-BC5B-45D7-8B52-967446517137","C43A32A6-3400-4A03-A0E3-8817D24C341D","16AB21D1-8047-41B9-8AEA-CD253DED9743","4EDC5656-949F-4FA4-B909-DFC61AD4E1C3","DE8EE300-B423-4B86-9E92-B06CAF7F0C3E","D2021771-50D7-4E0F-A2A8-27AC37E01B34","F3C49FE2-B5D9-40D4-8562-6596261772A0","99273DAD-560E-4ABC-8332-C97AB58B7463","890BDDC2-36D4-4330-9D37-655655E3491E","0BD74CB0-4984-4684-8D14-C396CB04C76D","1AE6BA62-CE7F-457C-8FA3-E5D12EF86761","AEB408D2-162A-49AE-9DC2-DBE9A21A3C01","5D4BC8D7-AB3F-444E-B85A-FC89297887B2","19846E1A-FD8E-405F-A0FA-42A7AA44758D","C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111","55E5A944-6ECD-491D-A4E9-99E1453FEBDB","2B248F34-2837-EF11-86D4-6045BDEE16E6","E70CB104-6DDB-4590-938B-988D5ECCBA80","FE2D86F3-5F03-4CF7-80EE-8C3F6F938886","2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D","03BDCB52-1A3A-408A-8079-879493A8598A","7CACEB65-9239-4708-9304-95CFA929FB16","122ED707-2BC0-42E8-B25F-6BDDE7164962","47805F46-7EC5-47B6-84E0-1696F4F3F0A6","BB2D871A-6A6B-4A45-A591-459F25CE1D78","B6C212B2-332C-4D3A-8341-7D0BFB100B3E","3F0D6CE5-AC53-4BBA-874A-3161B480CD97","9E7091CE-D7D8-45A3-A9F4-25EF63E914A4","603A95CB-2FF5-4179-BB54-5FCBC966882E","669F9AC2-2A15-4EE0-8012-3709CD861B7C","7532F81D-FD61-4A7B-9039-FCC6900287A7","13248F34-2837-EF11-86D4-6045BDEE16E6","B46E1990-487D-45D6-B91E-A77D58ED0229","02E26617-130C-4A5A-B4D2-76F06F01C6A1"],"OuterTableAlias":"c_f"}},{"Kind":"RecordGrantTarget","OuterMatchColumn":"ID","TargetSchema":"__mj","TargetTable":"NotetakerSession","TargetAlias":"ns_f","TargetPKColumn":"ID","TargetFKColumn":"AudioFileID","TargetEntityID":"E50C590A-4FA8-4697-9C21-BD6C3A37F7DC","PostgresTargetEntityID":"F89B45D0-ADF1-4168-B60F-D62D62B94822","CoreSchema":"__mj"},{"Kind":"OwnerChain","OuterMatchColumn":"ID","Hops":[{"SchemaName":"__mj","TableName":"AIAgentSession","Alias":"aas_f","MatchLeftColumn":"RecordingFileID"}],"OwnerColumn":"UserID"},{"Kind":"OwnerChain","OuterMatchColumn":"ID","Hops":[{"SchemaName":"__mj","TableName":"AIAgentRunMedia","Alias":"arm_f","MatchLeftColumn":"FileID","NextJoinColumn":"AgentRunID"},{"SchemaName":"__mj","TableName":"AIAgentRun","Alias":"ar_f","MatchLeftColumn":"ID"}],"OwnerColumn":"UserID"},{"Kind":"OwnerChain","OuterMatchColumn":"ID","Hops":[{"SchemaName":"__mj","TableName":"AIPromptRunMedia","Alias":"prm_f","MatchLeftColumn":"FileID","NextJoinColumn":"PromptRunID"},{"SchemaName":"__mj","TableName":"AIAgentRunStep","Alias":"ars_f","MatchLeftColumn":"TargetLogID","NextJoinColumn":"AgentRunID","FilterEqualsColumn":"StepType","FilterEqualsValue":"Prompt"},{"SchemaName":"__mj","TableName":"AIAgentRun","Alias":"ar_pf","MatchLeftColumn":"ID"}],"OwnerColumn":"UserID"},{"Kind":"OwnerChain","OuterMatchColumn":"ID","Hops":[{"SchemaName":"__mj","TableName":"MeetingRecordingSegment","Alias":"mrs_h","MatchLeftColumn":"FileID","NextJoinColumn":"MeetingID"},{"SchemaName":"__mj","TableName":"Meeting","Alias":"m_mrs","MatchLeftColumn":"ID"}],"OwnerColumn":"HostUserID"},{"Kind":"OwnerChain","OuterMatchColumn":"ID","Hops":[{"SchemaName":"__mj","TableName":"MeetingRecordingSegment","Alias":"mrs_p","MatchLeftColumn":"FileID","NextJoinColumn":"MeetingID"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Alias":"mp_mrs","MatchLeftColumn":"MeetingID","FilterIsNullColumn":"BannedAt"}],"OwnerColumn":"UserID"},{"Kind":"CatalogReadCheck","OuterMatchColumn":"ID","TableSchema":"__mj","TableName":"BrandKitAsset","TableAlias":"bka_f","TableFKColumn":"FileID","CatalogEntityID":"712D12AA-7673-4221-A3FB-2BB7E4E50677","CoreSchema":"__mj"},{"Kind":"CatalogReadCheck","OuterMatchColumn":"ID","TableSchema":"__mj","TableName":"ContentItem","TableAlias":"ci_f","TableFKColumn":"FileID","CatalogEntityID":"B693AD50-0E66-EF11-A752-C0A5E8ACCB22","CoreSchema":"__mj"},{"Kind":"CatalogReadCheck","OuterMatchColumn":"ID","TableSchema":"__mj","TableName":"DiagnosticBundle","TableAlias":"db_f","TableFKColumn":"FileID","CatalogEntityID":"A385086E-1147-4042-AE36-D808CE850EF9","CoreSchema":"__mj"},{"Kind":"CatalogReadCheck","OuterMatchColumn":"ID","TableSchema":"__mj","TableName":"MLModel","TableAlias":"mlm_f","TableFKColumn":"ArtifactFileID","CatalogEntityID":"A3997636-011D-46E0-BC01-8B1E61E1087B","CoreSchema":"__mj"},{"Kind":"CatalogReadCheck","OuterMatchColumn":"ID","TableSchema":"__mj","TableName":"MLTrainingSnapshot","TableAlias":"mts_f","TableFKColumns":["MatrixFileID","ProvenanceFileID","RowManifestFileID"],"CatalogEntityID":"F36CDE0E-DBCD-4527-9AF6-66D8C710C8E6","CoreSchema":"__mj"}],"ExcludeTargetEntityIDs":["29248F34-2837-EF11-86D4-6045BDEE16E6","58C8C895-E3AA-48C2-BA68-808337235873","1615C276-3021-4A0B-B2E8-0121273577E8","D4B4E749-81D8-4341-AE73-19B866CC20E6","12248F34-2837-EF11-86D4-6045BDEE16E6","355ECE47-BC5B-45D7-8B52-967446517137","C43A32A6-3400-4A03-A0E3-8817D24C341D","16AB21D1-8047-41B9-8AEA-CD253DED9743","4EDC5656-949F-4FA4-B909-DFC61AD4E1C3","DE8EE300-B423-4B86-9E92-B06CAF7F0C3E","D2021771-50D7-4E0F-A2A8-27AC37E01B34","F3C49FE2-B5D9-40D4-8562-6596261772A0","99273DAD-560E-4ABC-8332-C97AB58B7463","890BDDC2-36D4-4330-9D37-655655E3491E","0BD74CB0-4984-4684-8D14-C396CB04C76D","1AE6BA62-CE7F-457C-8FA3-E5D12EF86761","AEB408D2-162A-49AE-9DC2-DBE9A21A3C01","5D4BC8D7-AB3F-444E-B85A-FC89297887B2","19846E1A-FD8E-405F-A0FA-42A7AA44758D","C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111","55E5A944-6ECD-491D-A4E9-99E1453FEBDB","2B248F34-2837-EF11-86D4-6045BDEE16E6","E70CB104-6DDB-4590-938B-988D5ECCBA80","FE2D86F3-5F03-4CF7-80EE-8C3F6F938886","2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D","03BDCB52-1A3A-408A-8079-879493A8598A","7CACEB65-9239-4708-9304-95CFA929FB16","122ED707-2BC0-42E8-B25F-6BDDE7164962","47805F46-7EC5-47B6-84E0-1696F4F3F0A6","BB2D871A-6A6B-4A45-A591-459F25CE1D78","B6C212B2-332C-4D3A-8341-7D0BFB100B3E","3F0D6CE5-AC53-4BBA-874A-3161B480CD97","9E7091CE-D7D8-45A3-A9F4-25EF63E914A4","603A95CB-2FF5-4179-BB54-5FCBC966882E","669F9AC2-2A15-4EE0-8012-3709CD861B7C","7532F81D-FD61-4A7B-9039-FCC6900287A7"]}}}',
    "__mj_UpdatedAt" = NOW()
WHERE "ID" = '4A10F2E1-6C11-4A10-9F11-111111110009';

UPDATE __mj."EntityPermission" ep
SET "CanRead" = TRUE,
    "CanCreate" = FALSE,
    "CanUpdate" = FALSE,
    "CanDelete" = FALSE,
    "ReadRLSFilterID" = 'A6311887-5E0A-4B84-878B-7BCB40F6D2CC',
    "CreateRLSFilterID" = NULL,
    "UpdateRLSFilterID" = NULL,
    "DeleteRLSFilterID" = NULL
FROM __mj."Entity" e, __mj."Role" r
WHERE ep."EntityID" = e."ID"
  AND ep."RoleID" = r."ID"
  AND e."Name" = 'MJ: Meeting Recording Segments'
  AND LOWER(ep."Type") = LOWER('Allow')
  AND LOWER(r."Name") IN (LOWER('UI'), LOWER('Developer'), LOWER('Integration'));

CREATE INDEX IF NOT EXISTS "IDX_RLS_MeetingRecordingSegment_MeetingID"
  ON __mj."MeetingRecordingSegment" ("MeetingID");

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Recording Segments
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
          AND t.relname = 'MeetingRecordingSegment'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'MeetingID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_recording_segment_meeting_id"
            ON "__mj"."MeetingRecordingSegment" ("MeetingID");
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
          AND t.relname = 'MeetingRecordingSegment'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'FileID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_recording_segment_file_id"
            ON "__mj"."MeetingRecordingSegment" ("FileID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Recording Segments
-- Item: vwMeetingRecordingSegments
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Meeting Recording Segments
-----               SCHEMA:      __mj
-----               BASE TABLE:  MeetingRecordingSegment
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwMeetingRecordingSegments"
AS
SELECT
    m.*,
    MJMeeting_MeetingID."Title" AS "Meeting",
    MJFile_FileID."Name" AS "File"
FROM
    "__mj"."MeetingRecordingSegment" AS m
LEFT OUTER JOIN
    "__mj"."Meeting" AS MJMeeting_MeetingID
  ON
    "m"."MeetingID" = MJMeeting_MeetingID."ID"
LEFT OUTER JOIN
    "__mj"."File" AS MJFile_FileID
  ON
    "m"."FileID" = MJFile_FileID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwMeetingRecordingSegments'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwMeetingRecordingSegments', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwMeetingRecordingSegments'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwMeetingRecordingSegments');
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
        AND tc.relname = 'vwMeetingRecordingSegments'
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
                           AND tc.relname = 'vwMeetingRecordingSegments'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwMeetingRecordingSegments" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwMeetingRecordingSegments', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwMeetingRecordingSegments'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwMeetingRecordingSegments');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwMeetingRecordingSegments" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMeetingRecordingSegments" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMeetingRecordingSegments" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMeetingRecordingSegments" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMeetingRecordingSegments" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMeetingRecordingSegments" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMeetingRecordingSegments" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."MeetingRecordingSegment" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwMeetingRecordingSegments'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MeetingRecordingSegment" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MeetingRecordingSegment" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MeetingRecordingSegment" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Recording Segments
-- Item: spCreateMeetingRecordingSegment
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR MeetingRecordingSegment
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateMeetingRecordingSegment'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateMeetingRecordingSegment"(
    p_id UUID DEFAULT NULL,
    p_meetingid UUID DEFAULT NULL,
    p_fileid_clear boolean DEFAULT false,
    p_fileid UUID DEFAULT NULL,
    p_egressid varchar(200) DEFAULT NULL,
    p_segmentindex int DEFAULT NULL,
    p_recordingmode varchar(20) DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_startedat TIMESTAMPTZ DEFAULT NULL,
    p_endedat_clear boolean DEFAULT false,
    p_endedat TIMESTAMPTZ DEFAULT NULL,
    p_durationseconds_clear boolean DEFAULT false,
    p_durationseconds int DEFAULT NULL,
    p_filesizebytes_clear boolean DEFAULT false,
    p_filesizebytes bigint DEFAULT NULL,
    p_mimetype_clear boolean DEFAULT false,
    p_mimetype varchar(100) DEFAULT NULL,
    p_errormessage_clear boolean DEFAULT false,
    p_errormessage TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwMeetingRecordingSegments" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."MeetingRecordingSegment"
        (
            "ID",
            "MeetingID",
                "FileID",
                "EgressID",
                "SegmentIndex",
                "RecordingMode",
                "Status",
                "StartedAt",
                "EndedAt",
                "DurationSeconds",
                "FileSizeBytes",
                "MimeType",
                "ErrorMessage"
        )
    VALUES
        (
            v_new_id,
            p_meetingid,
                CASE WHEN p_fileid_clear = true THEN NULL ELSE COALESCE(p_fileid, NULL) END,
                p_egressid,
                p_segmentindex,
                COALESCE(p_recordingmode, 'Composite'),
                COALESCE(p_status, 'Recording'),
                COALESCE(p_startedat, NOW()),
                CASE WHEN p_endedat_clear = true THEN NULL ELSE COALESCE(p_endedat, NULL) END,
                CASE WHEN p_durationseconds_clear = true THEN NULL ELSE COALESCE(p_durationseconds, NULL) END,
                CASE WHEN p_filesizebytes_clear = true THEN NULL ELSE COALESCE(p_filesizebytes, NULL) END,
                CASE WHEN p_mimetype_clear = true THEN NULL ELSE COALESCE(p_mimetype, NULL) END,
                CASE WHEN p_errormessage_clear = true THEN NULL ELSE COALESCE(p_errormessage, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwMeetingRecordingSegments"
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
          AND p.proname = 'spCreateMeetingRecordingSegment'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."MeetingRecordingSegment" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."MeetingRecordingSegment" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."MeetingRecordingSegment" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."MeetingRecordingSegment" FROM "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Recording Segments
-- Item: spUpdateMeetingRecordingSegment
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR MeetingRecordingSegment
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateMeetingRecordingSegment'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateMeetingRecordingSegment"(
    p_id UUID,
    p_meetingid UUID DEFAULT NULL,
    p_fileid_clear boolean DEFAULT false,
    p_fileid UUID DEFAULT NULL,
    p_egressid varchar(200) DEFAULT NULL,
    p_segmentindex int DEFAULT NULL,
    p_recordingmode varchar(20) DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_startedat TIMESTAMPTZ DEFAULT NULL,
    p_endedat_clear boolean DEFAULT false,
    p_endedat TIMESTAMPTZ DEFAULT NULL,
    p_durationseconds_clear boolean DEFAULT false,
    p_durationseconds int DEFAULT NULL,
    p_filesizebytes_clear boolean DEFAULT false,
    p_filesizebytes bigint DEFAULT NULL,
    p_mimetype_clear boolean DEFAULT false,
    p_mimetype varchar(100) DEFAULT NULL,
    p_errormessage_clear boolean DEFAULT false,
    p_errormessage TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwMeetingRecordingSegments" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."MeetingRecordingSegment"
    SET
        "MeetingID" = COALESCE(p_meetingid, "MeetingID"),
        "FileID" = CASE WHEN p_fileid_clear = true THEN NULL ELSE COALESCE(p_fileid, "FileID") END,
        "EgressID" = COALESCE(p_egressid, "EgressID"),
        "SegmentIndex" = COALESCE(p_segmentindex, "SegmentIndex"),
        "RecordingMode" = COALESCE(p_recordingmode, "RecordingMode"),
        "Status" = COALESCE(p_status, "Status"),
        "StartedAt" = COALESCE(p_startedat, "StartedAt"),
        "EndedAt" = CASE WHEN p_endedat_clear = true THEN NULL ELSE COALESCE(p_endedat, "EndedAt") END,
        "DurationSeconds" = CASE WHEN p_durationseconds_clear = true THEN NULL ELSE COALESCE(p_durationseconds, "DurationSeconds") END,
        "FileSizeBytes" = CASE WHEN p_filesizebytes_clear = true THEN NULL ELSE COALESCE(p_filesizebytes, "FileSizeBytes") END,
        "MimeType" = CASE WHEN p_mimetype_clear = true THEN NULL ELSE COALESCE(p_mimetype, "MimeType") END,
        "ErrorMessage" = CASE WHEN p_errormessage_clear = true THEN NULL ELSE COALESCE(p_errormessage, "ErrorMessage") END,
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
    SELECT * FROM "__mj"."vwMeetingRecordingSegments"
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
          AND p.proname = 'spUpdateMeetingRecordingSegment'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."MeetingRecordingSegment" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."MeetingRecordingSegment" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."MeetingRecordingSegment" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."MeetingRecordingSegment" FROM "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the MeetingRecordingSegment table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_meeting_recording_segment"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_meeting_recording_segment" ON "__mj"."MeetingRecordingSegment";

CREATE TRIGGER "trg_update_meeting_recording_segment"
BEFORE UPDATE ON "__mj"."MeetingRecordingSegment"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_meeting_recording_segment"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Recording Segments
-- Item: spDeleteMeetingRecordingSegment
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR MeetingRecordingSegment
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteMeetingRecordingSegment'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteMeetingRecordingSegment"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."MeetingRecordingSegment"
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
          AND p.proname = 'spDeleteMeetingRecordingSegment'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."MeetingRecordingSegment" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."MeetingRecordingSegment" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."MeetingRecordingSegment" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."MeetingRecordingSegment" FROM "cdp_Integration"';
    END IF;
END $$;

-- =============================================================================
-- Native PostgreSQL RLS enforcement for MJ: Meeting Recording Segments (__mj.MeetingRecordingSegment) [ops: Read, Create, Update, Delete]
-- @mj-rls-rule-hash: f04c678842801b76c381449549941692af83826dde011dafa5179183f7277469
-- =============================================================================
ALTER TABLE "__mj"."MeetingRecordingSegment" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "__mj"."MeetingRecordingSegment" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_rls_meetingrecordingsegment_select" ON "__mj"."MeetingRecordingSegment";

CREATE POLICY "pol_rls_meetingrecordingsegment_select" ON "__mj"."MeetingRecordingSegment"
FOR SELECT
USING (
    COALESCE((
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER'))
        OR (
            NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL
            AND (
                (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[])
                OR (
                    (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['deafccec-6a37-ef11-86d4-000d3a4e707e', 'dfafccec-6a37-ef11-86d4-000d3a4e707e', 'e0afccec-6a37-ef11-86d4-000d3a4e707e']::text[])
                    AND (
                        "MeetingID" IN (
                            SELECT m."ID" FROM "__mj"."Meeting" m
                            WHERE m."HostUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)
                        )
                        OR "MeetingID" IN (
                            SELECT mp."MeetingID" FROM "__mj"."MeetingParticipant" mp
                            WHERE mp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)
                              AND mp."BannedAt" IS NULL
                        )
                    )
                )
            )
        )
    ), FALSE)
);

DO $mj_rls_comment$
DECLARE
    v_expr_md5 TEXT;
BEGIN
    SELECT md5(
        COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
        COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
        p.polcmd::text || E'\x1f' ||
        p.polpermissive::text || E'\x1f' ||
        ''
    )
    INTO v_expr_md5
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '__mj' AND c.relname = 'MeetingRecordingSegment' AND p.polname = 'pol_rls_meetingrecordingsegment_select';
    EXECUTE format(
        'COMMENT ON POLICY %I ON %I.%I IS %L',
        'pol_rls_meetingrecordingsegment_select', '__mj', 'MeetingRecordingSegment',
        '@mj-rls-rule-hash: f04c678842801b76c381449549941692af83826dde011dafa5179183f7277469 | @mj-rls-expr-md5: ' || COALESCE(v_expr_md5, '') || ' | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Recording Segments - Readable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Recording Segments - Readable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Recording Segments - Readable Rows]'
    );
END $mj_rls_comment$;

DROP POLICY IF EXISTS "pol_rls_meetingrecordingsegment_insert" ON "__mj"."MeetingRecordingSegment";

CREATE POLICY "pol_rls_meetingrecordingsegment_insert" ON "__mj"."MeetingRecordingSegment"
FOR INSERT
WITH CHECK (
    COALESCE((
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER'))
        OR (
            NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL
            AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[])
        )
    ), FALSE)
);

DO $mj_rls_comment$
DECLARE
    v_expr_md5 TEXT;
BEGIN
    SELECT md5(
        COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
        COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
        p.polcmd::text || E'\x1f' ||
        p.polpermissive::text || E'\x1f' ||
        ''
    )
    INTO v_expr_md5
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '__mj' AND c.relname = 'MeetingRecordingSegment' AND p.polname = 'pol_rls_meetingrecordingsegment_insert';
    EXECUTE format(
        'COMMENT ON POLICY %I ON %I.%I IS %L',
        'pol_rls_meetingrecordingsegment_insert', '__mj', 'MeetingRecordingSegment',
        '@mj-rls-rule-hash: f04c678842801b76c381449549941692af83826dde011dafa5179183f7277469 | @mj-rls-expr-md5: ' || COALESCE(v_expr_md5, '') || ' | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1]'
    );
END $mj_rls_comment$;

DROP POLICY IF EXISTS "pol_rls_meetingrecordingsegment_update" ON "__mj"."MeetingRecordingSegment";

CREATE POLICY "pol_rls_meetingrecordingsegment_update" ON "__mj"."MeetingRecordingSegment"
FOR UPDATE
USING (
    COALESCE((
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER'))
        OR (
            NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL
            AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[])
        )
    ), FALSE)
)
WITH CHECK (
    COALESCE((
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER'))
        OR (
            NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL
            AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[])
        )
    ), FALSE)
);

DO $mj_rls_comment$
DECLARE
    v_expr_md5 TEXT;
BEGIN
    SELECT md5(
        COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
        COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
        p.polcmd::text || E'\x1f' ||
        p.polpermissive::text || E'\x1f' ||
        ''
    )
    INTO v_expr_md5
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '__mj' AND c.relname = 'MeetingRecordingSegment' AND p.polname = 'pol_rls_meetingrecordingsegment_update';
    EXECUTE format(
        'COMMENT ON POLICY %I ON %I.%I IS %L',
        'pol_rls_meetingrecordingsegment_update', '__mj', 'MeetingRecordingSegment',
        '@mj-rls-rule-hash: f04c678842801b76c381449549941692af83826dde011dafa5179183f7277469 | @mj-rls-expr-md5: ' || COALESCE(v_expr_md5, '') || ' | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1]'
    );
END $mj_rls_comment$;

DROP POLICY IF EXISTS "pol_rls_meetingrecordingsegment_delete" ON "__mj"."MeetingRecordingSegment";

CREATE POLICY "pol_rls_meetingrecordingsegment_delete" ON "__mj"."MeetingRecordingSegment"
FOR DELETE
USING (
    COALESCE((
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER'))
        OR (
            NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL
            AND (string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[])
        )
    ), FALSE)
);

DO $mj_rls_comment$
DECLARE
    v_expr_md5 TEXT;
BEGIN
    SELECT md5(
        COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
        COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
        p.polcmd::text || E'\x1f' ||
        p.polpermissive::text || E'\x1f' ||
        ''
    )
    INTO v_expr_md5
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '__mj' AND c.relname = 'MeetingRecordingSegment' AND p.polname = 'pol_rls_meetingrecordingsegment_delete';
    EXECUTE format(
        'COMMENT ON POLICY %I ON %I.%I IS %L',
        'pol_rls_meetingrecordingsegment_delete', '__mj', 'MeetingRecordingSegment',
        '@mj-rls-rule-hash: f04c678842801b76c381449549941692af83826dde011dafa5179183f7277469 | @mj-rls-expr-md5: ' || COALESCE(v_expr_md5, '') || ' | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1]'
    );
END $mj_rls_comment$;
