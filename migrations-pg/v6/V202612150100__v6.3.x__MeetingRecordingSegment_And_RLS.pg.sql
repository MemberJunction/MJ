-- @mj-pg-provenance: split-bake v1 source=V202612150100__v6.3.x__MeetingRecordingSegment_And_RLS.sql source-sha256=ed4bdcbda68eeacc76e9141127f5a5d950e8570487b3fe613e9fb66243b8ebe6 mode=needs-hand-rebaked
-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612150100__v6.3.x__MeetingRecordingSegment_And_RLS.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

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

/* SQL text to sync entity unique keys (3 added, 0 updated, 0 removed) */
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
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
VALUES
  (
    'a7c9eb5f-af9b-42c6-a3bc-8d3681f4e993',
    '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887',
    'UQ_EntityIndexField_EntityIndexID_EntityFieldID',
    'EntityIndexID,EntityFieldID',
    '([EntityFieldID] IS NOT NULL)'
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

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Metadata Overrides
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
          AND t.relname = 'MetadataOverride'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ParentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_metadata_override_parent_id"
            ON "__mj"."MetadataOverride" ("ParentID");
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
          AND t.relname = 'MetadataOverride'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ApplicationID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_metadata_override_application_id"
            ON "__mj"."MetadataOverride" ("ApplicationID");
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
          AND t.relname = 'MetadataOverride'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_metadata_override_entity_id"
            ON "__mj"."MetadataOverride" ("EntityID");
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
          AND t.relname = 'MetadataOverride'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RecordID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_metadata_override_record_id"
            ON "__mj"."MetadataOverride" ("RecordID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Metadata Overrides
-- Item: vwMetadataOverrides
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Metadata Overrides
-----               SCHEMA:      __mj
-----               BASE TABLE:  MetadataOverride
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwMetadataOverrides"
AS
SELECT
    m.*,
    MJApplication_ApplicationID."Name" AS "Application",
    MJEntity_EntityID."Name" AS "Entity",
    MJUser___mj_CreatedByUserID."Name" AS "__mj_CreatedByUser",
    MJUser___mj_UpdatedByUserID."Name" AS "__mj_UpdatedByUser"
FROM
    "__mj"."MetadataOverride" AS m
LEFT OUTER JOIN
    "__mj"."Application" AS MJApplication_ApplicationID
  ON
    "m"."ApplicationID" = MJApplication_ApplicationID."ID"
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_EntityID
  ON
    "m"."EntityID" = MJEntity_EntityID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser___mj_CreatedByUserID
  ON
    "m"."__mj_CreatedByUserID" = MJUser___mj_CreatedByUserID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser___mj_UpdatedByUserID
  ON
    "m"."__mj_UpdatedByUserID" = MJUser___mj_UpdatedByUserID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwMetadataOverrides'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwMetadataOverrides', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwMetadataOverrides'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwMetadataOverrides');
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
        AND tc.relname = 'vwMetadataOverrides'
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
                           AND tc.relname = 'vwMetadataOverrides'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwMetadataOverrides" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwMetadataOverrides', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwMetadataOverrides'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwMetadataOverrides');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwMetadataOverrides" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwMetadataOverrides" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMetadataOverrides" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMetadataOverrides" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMetadataOverrides" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMetadataOverrides" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."MetadataOverride" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE SELECT ON TABLE "__mj"."MetadataOverride" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwMetadataOverrides'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MetadataOverride" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MetadataOverride" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Metadata Overrides
-- Item: spCreateMetadataOverride
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR MetadataOverride
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateMetadataOverride'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateMetadataOverride"(
    p_id UUID DEFAULT NULL,
    p_parentid_clear boolean DEFAULT false,
    p_parentid UUID DEFAULT NULL,
    p_applicationid_clear boolean DEFAULT false,
    p_applicationid UUID DEFAULT NULL,
    p_entityid_clear boolean DEFAULT false,
    p_entityid UUID DEFAULT NULL,
    p_entityname varchar(255) DEFAULT NULL,
    p_recordid varchar(450) DEFAULT NULL,
    p_fieldname varchar(255) DEFAULT NULL,
    p_overridevalue_clear boolean DEFAULT false,
    p_overridevalue TEXT DEFAULT NULL,
    p_storedcorevalue_clear boolean DEFAULT false,
    p_storedcorevalue TEXT DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_validationerrormessage_clear boolean DEFAULT false,
    p_validationerrormessage TEXT DEFAULT NULL,
    p_reason_clear boolean DEFAULT false,
    p_reason varchar(1000) DEFAULT NULL,
    p_lastappliedat_clear boolean DEFAULT false,
    p_lastappliedat TIMESTAMPTZ DEFAULT NULL,
    p_lastcorechangedetectedat_clear boolean DEFAULT false,
    p_lastcorechangedetectedat TIMESTAMPTZ DEFAULT NULL,
    p_lastcorechangenotifiedat_clear boolean DEFAULT false,
    p_lastcorechangenotifiedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwMetadataOverrides" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."MetadataOverride"
        (
            "ID",
            "ParentID",
                "ApplicationID",
                "EntityID",
                "EntityName",
                "RecordID",
                "FieldName",
                "OverrideValue",
                "StoredCoreValue",
                "Status",
                "ValidationErrorMessage",
                "Reason",
                "LastAppliedAt",
                "LastCoreChangeDetectedAt",
                "LastCoreChangeNotifiedAt",
                "__mj_CreatedByUserID",
                "__mj_UpdatedByUserID"
        )
    VALUES
        (
            v_new_id,
            CASE WHEN p_parentid_clear = true THEN NULL ELSE COALESCE(p_parentid, NULL) END,
                CASE WHEN p_applicationid_clear = true THEN NULL ELSE COALESCE(p_applicationid, NULL) END,
                CASE WHEN p_entityid_clear = true THEN NULL ELSE COALESCE(p_entityid, NULL) END,
                p_entityname,
                p_recordid,
                p_fieldname,
                CASE WHEN p_overridevalue_clear = true THEN NULL ELSE COALESCE(p_overridevalue, NULL) END,
                CASE WHEN p_storedcorevalue_clear = true THEN NULL ELSE COALESCE(p_storedcorevalue, NULL) END,
                COALESCE(p_status, 'Active'),
                CASE WHEN p_validationerrormessage_clear = true THEN NULL ELSE COALESCE(p_validationerrormessage, NULL) END,
                CASE WHEN p_reason_clear = true THEN NULL ELSE COALESCE(p_reason, NULL) END,
                CASE WHEN p_lastappliedat_clear = true THEN NULL ELSE COALESCE(p_lastappliedat, NULL) END,
                CASE WHEN p_lastcorechangedetectedat_clear = true THEN NULL ELSE COALESCE(p_lastcorechangedetectedat, NULL) END,
                CASE WHEN p_lastcorechangenotifiedat_clear = true THEN NULL ELSE COALESCE(p_lastcorechangenotifiedat, NULL) END,
                (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN current_setting('mj.user_id', true)::UUID ELSE NULL END),
                (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN current_setting('mj.user_id', true)::UUID ELSE NULL END)
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwMetadataOverrides"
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
          AND p.proname = 'spCreateMetadataOverride'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."MetadataOverride" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."MetadataOverride" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."MetadataOverride" FROM "cdp_Developer"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateMetadataOverride" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."MetadataOverride" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MetadataOverride" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Metadata Overrides
-- Item: spUpdateMetadataOverride
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR MetadataOverride
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateMetadataOverride'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateMetadataOverride"(
    p_id UUID,
    p_parentid_clear boolean DEFAULT false,
    p_parentid UUID DEFAULT NULL,
    p_applicationid_clear boolean DEFAULT false,
    p_applicationid UUID DEFAULT NULL,
    p_entityid_clear boolean DEFAULT false,
    p_entityid UUID DEFAULT NULL,
    p_entityname varchar(255) DEFAULT NULL,
    p_recordid varchar(450) DEFAULT NULL,
    p_fieldname varchar(255) DEFAULT NULL,
    p_overridevalue_clear boolean DEFAULT false,
    p_overridevalue TEXT DEFAULT NULL,
    p_storedcorevalue_clear boolean DEFAULT false,
    p_storedcorevalue TEXT DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_validationerrormessage_clear boolean DEFAULT false,
    p_validationerrormessage TEXT DEFAULT NULL,
    p_reason_clear boolean DEFAULT false,
    p_reason varchar(1000) DEFAULT NULL,
    p_lastappliedat_clear boolean DEFAULT false,
    p_lastappliedat TIMESTAMPTZ DEFAULT NULL,
    p_lastcorechangedetectedat_clear boolean DEFAULT false,
    p_lastcorechangedetectedat TIMESTAMPTZ DEFAULT NULL,
    p_lastcorechangenotifiedat_clear boolean DEFAULT false,
    p_lastcorechangenotifiedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwMetadataOverrides" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."MetadataOverride"
    SET
        "ParentID" = CASE WHEN p_parentid_clear = true THEN NULL ELSE COALESCE(p_parentid, "ParentID") END,
        "ApplicationID" = CASE WHEN p_applicationid_clear = true THEN NULL ELSE COALESCE(p_applicationid, "ApplicationID") END,
        "EntityID" = CASE WHEN p_entityid_clear = true THEN NULL ELSE COALESCE(p_entityid, "EntityID") END,
        "EntityName" = COALESCE(p_entityname, "EntityName"),
        "RecordID" = COALESCE(p_recordid, "RecordID"),
        "FieldName" = COALESCE(p_fieldname, "FieldName"),
        "OverrideValue" = CASE WHEN p_overridevalue_clear = true THEN NULL ELSE COALESCE(p_overridevalue, "OverrideValue") END,
        "StoredCoreValue" = CASE WHEN p_storedcorevalue_clear = true THEN NULL ELSE COALESCE(p_storedcorevalue, "StoredCoreValue") END,
        "Status" = COALESCE(p_status, "Status"),
        "ValidationErrorMessage" = CASE WHEN p_validationerrormessage_clear = true THEN NULL ELSE COALESCE(p_validationerrormessage, "ValidationErrorMessage") END,
        "Reason" = CASE WHEN p_reason_clear = true THEN NULL ELSE COALESCE(p_reason, "Reason") END,
        "LastAppliedAt" = CASE WHEN p_lastappliedat_clear = true THEN NULL ELSE COALESCE(p_lastappliedat, "LastAppliedAt") END,
        "LastCoreChangeDetectedAt" = CASE WHEN p_lastcorechangedetectedat_clear = true THEN NULL ELSE COALESCE(p_lastcorechangedetectedat, "LastCoreChangeDetectedAt") END,
        "LastCoreChangeNotifiedAt" = CASE WHEN p_lastcorechangenotifiedat_clear = true THEN NULL ELSE COALESCE(p_lastcorechangenotifiedat, "LastCoreChangeNotifiedAt") END,
        "__mj_UpdatedAt" = NOW(),
        "__mj_UpdatedByUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN current_setting('mj.user_id', true)::UUID ELSE NULL END)
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwMetadataOverrides"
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
          AND p.proname = 'spUpdateMetadataOverride'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."MetadataOverride" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."MetadataOverride" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."MetadataOverride" FROM "cdp_Developer"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMetadataOverride" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."MetadataOverride" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "ParentID", "ApplicationID", "EntityID", "EntityName", "RecordID", "FieldName", "OverrideValue", "StoredCoreValue", "Status", "ValidationErrorMessage", "Reason", "LastAppliedAt", "LastCoreChangeDetectedAt", "LastCoreChangeNotifiedAt") ON TABLE "__mj"."MetadataOverride" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt / __mj_UpdatedByUserID field(s) for the MetadataOverride table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_metadata_override"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    NEW."__mj_UpdatedByUserID" := (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN current_setting('mj.user_id', true)::UUID ELSE NULL END);
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_metadata_override" ON "__mj"."MetadataOverride";

CREATE TRIGGER "trg_update_metadata_override"
BEFORE UPDATE ON "__mj"."MetadataOverride"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_metadata_override"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Metadata Overrides
-- Item: spDeleteMetadataOverride
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR MetadataOverride
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteMetadataOverride'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteMetadataOverride"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."MetadataOverride"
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
          AND p.proname = 'spDeleteMetadataOverride'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."MetadataOverride" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."MetadataOverride" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."MetadataOverride" FROM "cdp_Developer"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteMetadataOverride" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."MetadataOverride" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MetadataOverride" TO "cdp_Integration"';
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
