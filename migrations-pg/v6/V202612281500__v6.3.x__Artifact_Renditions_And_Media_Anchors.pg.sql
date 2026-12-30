-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612281500__v6.3.x__Artifact_Renditions_And_Media_Anchors.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

/* ============================================================================= */
/* MemberJunction Media Artifact Suite — Artifact Renditions & Media Anchors */
/* Target file: migrations/v6/V202612281500__v6.3.x__Artifact_Renditions_And_Media_Anchors.sql */
/* Paired PG:   migrations-pg/v6/V202612281500__v6.3.x__Artifact_Renditions_And_Media_Anchors.pg.sql */
/*              (generated deterministically via `mj migrate convert --split --bake-codegen`) */
/* Scope: */
/*   1. Creates [__mj].[ArtifactRendition] (Entity: MJ: Artifact Renditions) */
/*      with direct MJ Storage pointer ([FileID] -> [File](ID), strictly zero base64 blobs */
/*      in SQL), optional published output artifact version pointer ([OutputArtifactVersionID]), */
/*      idempotent unique key UQ_ArtifactRendition_SourceVersion_Recipe_Digest on */
/*      (SourceArtifactVersionID, RecipeKey, InputDigest), restricted-data provenance flags, */
/*      and status index. */
/*      (__mj_CreatedAt / __mj_UpdatedAt and single-column FK indexes are owned by CodeGen.) */
/*   2. Extends [__mj].[Conversation].[AnchorType] CHECK constraint */
/*      [CK_Conversation_AnchorType] to include 'ImageRegion' and 'TimelineRange', and */
/*      updates MS_Description on Conversation.AnchorType and Conversation.AnchorKey. */
/* ============================================================================= */
CREATE TABLE __mj."ArtifactRendition" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "SourceArtifactVersionID" UUID NOT NULL,
  "RecipeKey" VARCHAR(128) NOT NULL,
  "InputDigest" VARCHAR(64) NOT NULL,
  "FileID" UUID NULL,
  "OutputArtifactVersionID" UUID NULL,
  "Status" VARCHAR(32) NOT NULL DEFAULT (
    'Queued'
  ),
  "MediaKind" VARCHAR(20) NOT NULL DEFAULT (
    'Other'
  ),
  "Format" VARCHAR(32) NULL,
  "Width" INT NULL,
  "Height" INT NULL,
  "DurationSeconds" DECIMAL(10, 3) NULL,
  "SizeBytes" BIGINT NULL,
  "RequestedByUserID" UUID NOT NULL,
  "EstimatedCost" DECIMAL(18, 6) NULL,
  "ActualCost" DECIMAL(18, 6) NULL,
  "ContainsRestrictedData" BOOLEAN NOT NULL DEFAULT FALSE,
  "DataPolicyJSON" TEXT NULL,
  "EvidenceJSON" TEXT NULL,
  "ErrorMessage" TEXT NULL,
  "StartedAt" TIMESTAMPTZ NULL,
  "CompletedAt" TIMESTAMPTZ NULL,
  CONSTRAINT "PK_ArtifactRendition" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_ArtifactRendition_SourceVersion_Recipe_Digest" UNIQUE NULLS NOT DISTINCT (
    "SourceArtifactVersionID",
    "RecipeKey",
    "InputDigest"
  ),
  CONSTRAINT "FK_ArtifactRendition_SourceArtifactVersion" FOREIGN KEY ("SourceArtifactVersionID") REFERENCES __mj."ArtifactVersion" (
    "ID"
  ),
  CONSTRAINT "FK_ArtifactRendition_File" FOREIGN KEY ("FileID") REFERENCES __mj."File" (
    "ID"
  ),
  CONSTRAINT "FK_ArtifactRendition_OutputArtifactVersion" FOREIGN KEY ("OutputArtifactVersionID") REFERENCES __mj."ArtifactVersion" (
    "ID"
  ),
  CONSTRAINT "FK_ArtifactRendition_RequestedByUser" FOREIGN KEY ("RequestedByUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "CK_ArtifactRendition_Status" CHECK ("Status" IN (
    'Queued',
    'Preparing',
    'Rendering',
    'Reviewing',
    'Ready',
    'Published',
    'Failed',
    'Cancelled',
    'Superseded'
  )),
  CONSTRAINT "CK_ArtifactRendition_MediaKind" CHECK ("MediaKind" IN ('Image', 'Video', 'Audio', 'Document', 'Other'))
);

CREATE INDEX "IX_ArtifactRendition_Status" ON __mj."ArtifactRendition"("Status");

DO $$
DECLARE
  v_rel regclass := to_regclass('__mj."Conversation"');
  v_con name;
BEGIN
  SELECT conname INTO v_con
  FROM pg_catalog.pg_constraint
  WHERE conrelid = v_rel
    AND conname IN ('CK_Conversation_AnchorType', 'ck_conversation_anchortype')
  ORDER BY CASE WHEN conname = 'CK_Conversation_AnchorType' THEN 0 ELSE 1 END
  LIMIT 1;
  IF v_con IS NULL THEN
    RAISE EXCEPTION 'constraint "%" (or "%") of relation % does not exist', 'CK_Conversation_AnchorType', 'ck_conversation_anchortype', COALESCE(v_rel::text, '__mj."Conversation"');
  END IF;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', v_rel, v_con);
END $$;

ALTER TABLE __mj."Conversation"
  ADD CONSTRAINT "CK_Conversation_AnchorType" CHECK ("AnchorType" IN (
    'Contribution',
    'DocBlock',
    'Field',
    'Group',
    'ImageRegion',
    'Record',
    'Section',
    'SheetRange',
    'SlideRegion',
    'TimelineRange'
  ));

COMMENT ON TABLE __mj."ArtifactRendition" IS 'Tracks rendered or exported binary renditions derived from an ArtifactVersion (images, videos, audio briefings, documents, or other outputs). Stores direct MJ Storage file pointers via FileID (never inline base64 blobs) and optional published child ArtifactVersion links, keyed idempotently by (SourceArtifactVersionID, RecipeKey, InputDigest).';

COMMENT ON COLUMN __mj."ArtifactRendition"."SourceArtifactVersionID" IS 'Foreign key to the source ArtifactVersion from which this rendition was produced.';

COMMENT ON COLUMN __mj."ArtifactRendition"."RecipeKey" IS 'Stable rendition recipe identifier describing the output preset or target (for example image-16x9-png, video-16x9-final, or audio-mp3-briefing).';

COMMENT ON COLUMN __mj."ArtifactRendition"."InputDigest" IS 'SHA-256 hex digest of the resolved rendition inputs (spec, brand kit version, frozen data snapshot digest, speech stems, and renderer or model version) used for idempotent caching and deduplication.';

COMMENT ON COLUMN __mj."ArtifactRendition"."FileID" IS 'Optional foreign key to MJ: Files pointing directly to the rendered binary asset stored in MJ Storage. Sidecar files (poster PNG, captions VTT, waveform peaks JSON, masks) attach via MJ: File Entity Record Links.';

COMMENT ON COLUMN __mj."ArtifactRendition"."OutputArtifactVersionID" IS 'Optional foreign key to the published child ArtifactVersion (ContentMode = File) created when this rendition is promoted to a first-class Image, Video, Audio, or Document artifact.';

COMMENT ON COLUMN __mj."ArtifactRendition"."Status" IS 'Lifecycle status of the rendition job: Queued, Preparing, Rendering, Reviewing, Ready, Published, Failed, Cancelled, or Superseded.';

COMMENT ON COLUMN __mj."ArtifactRendition"."MediaKind" IS 'High-level media category of the rendered output: Image, Video, Audio, Document, or Other.';

COMMENT ON COLUMN __mj."ArtifactRendition"."Format" IS 'File format or container extension of the rendered output (for example png, webp, svg, mp4, webm, mp3, or wav).';

COMMENT ON COLUMN __mj."ArtifactRendition"."Width" IS 'Output frame or image width in pixels, when applicable.';

COMMENT ON COLUMN __mj."ArtifactRendition"."Height" IS 'Output frame or image height in pixels, when applicable.';

COMMENT ON COLUMN __mj."ArtifactRendition"."DurationSeconds" IS 'Playback duration in seconds (millisecond precision) for video or audio renditions.';

COMMENT ON COLUMN __mj."ArtifactRendition"."SizeBytes" IS 'Rendered binary file size in bytes.';

COMMENT ON COLUMN __mj."ArtifactRendition"."RequestedByUserID" IS 'Foreign key to MJ: Users identifying the user who requested this rendition.';

COMMENT ON COLUMN __mj."ArtifactRendition"."EstimatedCost" IS 'Estimated monetary cost in USD calculated prior to rendering or generation.';

COMMENT ON COLUMN __mj."ArtifactRendition"."ActualCost" IS 'Actual accrued monetary cost in USD recorded upon completion of rendering or generation.';

COMMENT ON COLUMN __mj."ArtifactRendition"."ContainsRestrictedData" IS 'Indicates whether the rendered output incorporates restricted FLS or RLS protected data. When 1, widening sharing grants on the owning or published artifact requires entitlement verification under DataPolicyJSON.';

COMMENT ON COLUMN __mj."ArtifactRendition"."DataPolicyJSON" IS 'Optional JSON payload capturing restricted-data entitlement metadata, source entities/fields, allowed publisher or role policies, and audience governance rules for this rendition.';

COMMENT ON COLUMN __mj."ArtifactRendition"."EvidenceJSON" IS 'Optional JSON payload storing render provenance, prompt run IDs, model/codec metadata, quality review scores, and sidecar manifests.';

COMMENT ON COLUMN __mj."ArtifactRendition"."ErrorMessage" IS 'Diagnostic error message recorded when the rendition fails or is aborted.';

COMMENT ON COLUMN __mj."ArtifactRendition"."StartedAt" IS 'UTC timestamp when rendition execution began.';

COMMENT ON COLUMN __mj."ArtifactRendition"."CompletedAt" IS 'UTC timestamp when rendition execution reached a terminal state (Ready, Published, Failed, Cancelled, or Superseded).';

COMMENT ON COLUMN __mj."Conversation"."AnchorType" IS 'Fine-grained anchor discriminator when this conversation acts as an inline comment thread on a linked record or artifact. NULL for standard chat conversations. Allowed values: Record (whole-record comment), Field (anchored to an EntityField), Section (anchored to a CollapsiblePanel section), Group (anchored to a left-nav rail group/tab), Contribution (anchored to a related-entity grid or form contribution), DocBlock (anchored to a document block in MJ Docs), SlideRegion (anchored to a slide or element in MJ Slides), SheetRange (anchored to a cell range in MJ Sheets), ImageRegion (anchored to a normalized region or pin on an Image Production variant), TimelineRange (anchored to a timecode interval on a Video or Audio Production). Requires LinkedEntityID and LinkedRecordID when non-null.';

COMMENT ON COLUMN __mj."Conversation"."AnchorKey" IS 'Identifier of the specific element within the linked record to which this conversation is anchored. For AnchorType = ''Field'', stores EntityField.Name (for example ''AnnualRevenue''). For ''Section'', stores the CollapsiblePanel SectionKey. For ''Group'', stores the form nav GroupKey. For ''Contribution'', stores the contribution or related-grid key. For ''DocBlock'', ''SlideRegion'', ''SheetRange'', ''ImageRegion'', or ''TimelineRange'', stores the block ID, slide/region key, A1 cell range, normalized image region key, or timeline range key. NULL when AnchorType is NULL or ''Record''.';

/* =====================================================================================
 * GENERATED CODE — DO NOT EDIT BELOW THIS LINE
 * =====================================================================================
 * Everything below was emitted by MemberJunction CodeGen for the schema changes above
 * (MJ: Artifact Renditions new entity + Conversation.AnchorType CHECK constraint sync):
 *   - Entity, ApplicationEntity, and default EntityPermission inserts
 *   - Special __mj_CreatedAt / __mj_UpdatedAt column DDL
 *   - EntityField inserts (24 base + 4 virtual fields, apply-time MAX(Sequence)+1)
 *   - EntityUniqueKey, EntityIndex, EntityIndexField, and EntityRelationship inserts
 *   - EntityFieldValue & ValueListType sync for ArtifactRendition.Status,
 *     ArtifactRendition.MediaKind, and Conversation.AnchorType
 *   - Auto-FK indexes, vwArtifactRenditions base view, spCreate / spUpdate / spDelete
 *     CRUD stored procedures, trgUpdateArtifactRendition trigger, and role grants
 *
 * Unrelated unchanged-entity regenerations emitted by CodeGen from baseline state were
 * excluded per migrations/CLAUDE.md.
 *
 * Do NOT edit below by hand. If the hand-written DDL above changes, re-run CodeGen
 * and replace this entire generated section.
 * ===================================================================================== */
/* SQL generated to create new entity MJ: Artifact Renditions */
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
    '81e9ff8b-4569-43c5-adc9-55c24988feb5',
    'MJ: Artifact Renditions',
    'Artifact Renditions',
    'Tracks rendered or exported binary renditions derived from an ArtifactVersion (images, videos, audio briefings, documents, or other outputs). Stores direct MJ Storage file pointers via FileID (never inline base64 blobs) and optional published child ArtifactVersion links, keyed idempotently by (SourceArtifactVersionID, RecipeKey, InputDigest).',
    NULL,
    'ArtifactRendition',
    'vwArtifactRenditions',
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
/* SQL generated to add entity MJ: Artifact Renditions to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '81e9ff8b-4569-43c5-adc9-55c24988feb5',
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
/* SQL generated to add permission for entity MJ: Artifact Renditions for role UI */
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
  CAST('81e9ff8b-4569-43c5-adc9-55c24988feb5' AS UUID),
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
      "EntityID" = CAST('81e9ff8b-4569-43c5-adc9-55c24988feb5' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Artifact Renditions for role Developer */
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
  CAST('81e9ff8b-4569-43c5-adc9-55c24988feb5' AS UUID),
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
      "EntityID" = CAST('81e9ff8b-4569-43c5-adc9-55c24988feb5' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Artifact Renditions for role Integration */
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
  CAST('81e9ff8b-4569-43c5-adc9-55c24988feb5' AS UUID),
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
      "EntityID" = CAST('81e9ff8b-4569-43c5-adc9-55c24988feb5' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
ALTER TABLE __mj."ArtifactRendition"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.ArtifactRendition */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.ArtifactRendition */
UPDATE __mj."ArtifactRendition" SET "__mj_CreatedAt" = NOW()
WHERE
  "__mj_CreatedAt" IS NULL;

DO $$
DECLARE r RECORD;
  dep RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw, dv.oid AS vw_oid, dv.reltype AS vw_reltype
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'ArtifactRendition' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
  LOOP
    FOR dep IN
      SELECT DISTINCT pn.nspname AS psch, p.proname AS pname
      FROM pg_depend pd
      JOIN pg_proc p ON p.oid = pd.objid AND pd.classid = 'pg_proc'::regclass
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE pd.refobjid IN (r.vw_reltype, r.vw_oid)
    LOOP
      RAISE WARNING 'Dropping view %.% CASCADE also drops dependent routine %.%', r.sch, r.vw, dep.psch, dep.pname;
    END LOOP;
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."ArtifactRendition" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."ArtifactRendition" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."ArtifactRendition"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.ArtifactRendition */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.ArtifactRendition */
UPDATE __mj."ArtifactRendition" SET "__mj_UpdatedAt" = NOW()
WHERE
  "__mj_UpdatedAt" IS NULL;

DO $$
DECLARE r RECORD;
  dep RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw, dv.oid AS vw_oid, dv.reltype AS vw_reltype
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'ArtifactRendition' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
  LOOP
    FOR dep IN
      SELECT DISTINCT pn.nspname AS psch, p.proname AS pname
      FROM pg_depend pd
      JOIN pg_proc p ON p.oid = pd.objid AND pd.classid = 'pg_proc'::regclass
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE pd.refobjid IN (r.vw_reltype, r.vw_oid)
    LOOP
      RAISE WARNING 'Dropping view %.% CASCADE also drops dependent routine %.%', r.sch, r.vw, dep.psch, dep.pname;
    END LOOP;
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."ArtifactRendition" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."ArtifactRendition" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3dce0415-7265-4dcb-afd0-4b4ec827dc88' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3dce0415-7265-4dcb-afd0-4b4ec827dc88', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0d9240d9-3e73-400f-bf77-7adf30ecb493' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'SourceArtifactVersionID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0d9240d9-3e73-400f-bf77-7adf30ecb493', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'SourceArtifactVersionID', 'Source Artifact Version ID', 'Foreign key to the source ArtifactVersion from which this rendition was produced.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6ba6e2ca-6fe0-4f5e-a7a2-af8540a2a09f' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'RecipeKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6ba6e2ca-6fe0-4f5e-a7a2-af8540a2a09f', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'RecipeKey', 'Recipe Key', 'Stable rendition recipe identifier describing the output preset or target (for example image-16x9-png, video-16x9-final, or audio-mp3-briefing).', 'nvarchar', 256, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '83b2da88-b571-49fa-9894-226e803e24db' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'InputDigest')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('83b2da88-b571-49fa-9894-226e803e24db', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'InputDigest', 'Input Digest', 'SHA-256 hex digest of the resolved rendition inputs (spec, brand kit version, frozen data snapshot digest, speech stems, and renderer or model version) used for idempotent caching and deduplication.', 'nvarchar', 128, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '865db95b-9f0e-4ff4-9d8f-e6e952a08d6c' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'FileID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('865db95b-9f0e-4ff4-9d8f-e6e952a08d6c', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'FileID', 'File ID', 'Optional foreign key to MJ: Files pointing directly to the rendered binary asset stored in MJ Storage. Sidecar files (poster PNG, captions VTT, waveform peaks JSON, masks) attach via MJ: File Entity Record Links.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '29248F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0db7ea5b-803b-438b-9937-8d65e33f8f40' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'OutputArtifactVersionID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0db7ea5b-803b-438b-9937-8d65e33f8f40', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'OutputArtifactVersionID', 'Output Artifact Version ID', 'Optional foreign key to the published child ArtifactVersion (ContentMode = File) created when this rendition is promoted to a first-class Image, Video, Audio, or Document artifact.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cab932ed-ca06-4469-a40f-26ba6f4ac9a5' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cab932ed-ca06-4469-a40f-26ba6f4ac9a5', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'Status', 'Status', 'Lifecycle status of the rendition job: Queued, Preparing, Rendering, Reviewing, Ready, Published, Failed, Cancelled, or Superseded.', 'nvarchar', 64, 0, 0, FALSE, 'Queued', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '15e856dd-0c91-4dcc-9d42-860aef66064c' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'MediaKind')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('15e856dd-0c91-4dcc-9d42-860aef66064c', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'MediaKind', 'Media Kind', 'High-level media category of the rendered output: Image, Video, Audio, Document, or Other.', 'nvarchar', 40, 0, 0, FALSE, 'Other', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fdaeee23-7e86-493a-9e86-6c3cb6f678ce' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'Format')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fdaeee23-7e86-493a-9e86-6c3cb6f678ce', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'Format', 'Format', 'File format or container extension of the rendered output (for example png, webp, svg, mp4, webm, mp3, or wav).', 'nvarchar', 64, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '11b4aa4f-15b7-4eb4-9577-ec643314ec97' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'Width')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('11b4aa4f-15b7-4eb4-9577-ec643314ec97', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'Width', 'Width', 'Output frame or image width in pixels, when applicable.', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f84300f6-3447-4ae8-9965-e94e784d0ed9' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'Height')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f84300f6-3447-4ae8-9965-e94e784d0ed9', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'Height', 'Height', 'Output frame or image height in pixels, when applicable.', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0f7d48fd-a1d6-4569-9d15-816822ed606c' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'DurationSeconds')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0f7d48fd-a1d6-4569-9d15-816822ed606c', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'DurationSeconds', 'Duration Seconds', 'Playback duration in seconds (millisecond precision) for video or audio renditions.', 'decimal', 9, 10, 3, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a78ec5df-ec89-48ab-b83f-981cc1c4425b' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'SizeBytes')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a78ec5df-ec89-48ab-b83f-981cc1c4425b', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'SizeBytes', 'Size Bytes', 'Rendered binary file size in bytes.', 'bigint', 8, 19, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '68dbe634-bed3-4cfa-b1f6-a4e52427661b' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'RequestedByUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('68dbe634-bed3-4cfa-b1f6-a4e52427661b', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'RequestedByUserID', 'Requested By User ID', 'Foreign key to MJ: Users identifying the user who requested this rendition.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '79ab4107-8a1a-4b5b-88ef-2c45b8b973a6' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'EstimatedCost')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('79ab4107-8a1a-4b5b-88ef-2c45b8b973a6', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'EstimatedCost', 'Estimated Cost', 'Estimated monetary cost in USD calculated prior to rendering or generation.', 'decimal', 9, 18, 6, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd457abb8-0a06-4e52-9b72-e93fbbfed0c2' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'ActualCost')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d457abb8-0a06-4e52-9b72-e93fbbfed0c2', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'ActualCost', 'Actual Cost', 'Actual accrued monetary cost in USD recorded upon completion of rendering or generation.', 'decimal', 9, 18, 6, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd195f883-ec3e-4663-a773-7a53255d9f67' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'ContainsRestrictedData')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d195f883-ec3e-4663-a773-7a53255d9f67', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'ContainsRestrictedData', 'Contains Restricted Data', 'Indicates whether the rendered output incorporates restricted FLS or RLS protected data. When 1, widening sharing grants on the owning or published artifact requires entitlement verification under DataPolicyJSON.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c4d54315-345b-4078-ac3b-fd429586f58a' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'DataPolicyJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c4d54315-345b-4078-ac3b-fd429586f58a', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'DataPolicyJSON', 'Data Policy JSON', 'Optional JSON payload capturing restricted-data entitlement metadata, source entities/fields, allowed publisher or role policies, and audience governance rules for this rendition.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6468c18c-2714-4981-bd80-2877c8b746ef' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'EvidenceJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6468c18c-2714-4981-bd80-2877c8b746ef', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'EvidenceJSON', 'Evidence JSON', 'Optional JSON payload storing render provenance, prompt run IDs, model/codec metadata, quality review scores, and sidecar manifests.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3a649ee9-d076-4d15-a3bf-fd15b595176d' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'ErrorMessage')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3a649ee9-d076-4d15-a3bf-fd15b595176d', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'ErrorMessage', 'Error Message', 'Diagnostic error message recorded when the rendition fails or is aborted.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e180392b-229b-4a81-ae6c-2eb56e7e1d76' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'StartedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e180392b-229b-4a81-ae6c-2eb56e7e1d76', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'StartedAt', 'Started At', 'UTC timestamp when rendition execution began.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '178c7104-6981-48da-a403-b45f5d13457b' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'CompletedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('178c7104-6981-48da-a403-b45f5d13457b', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'CompletedAt', 'Completed At', 'UTC timestamp when rendition execution reached a terminal state (Ready, Published, Failed, Cancelled, or Superseded).', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '87f4ec63-2aa2-4e0c-9488-2872d02b2ae4' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('87f4ec63-2aa2-4e0c-9488-2872d02b2ae4', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8bea3738-fbd1-4db6-84d2-9333129e19b8' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8bea3738-fbd1-4db6-84d2-9333129e19b8', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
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
VALUES
  (
    '138ef3ba-4364-4c4d-814f-dfe69a68b275',
    '81E9FF8B-4569-43C5-ADC9-55C24988FEB5',
    'UQ_ArtifactRendition_SourceVersion_Recipe_Digest',
    'SourceArtifactVersionID,RecipeKey,InputDigest',
    NULL
  );
/* SQL text to sync entity indexes for MJ: Artifact Renditions */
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
  'ea2c3b1e-d850-4b40-a849-3705ffd91ea4',
  '81E9FF8B-4569-43C5-ADC9-55C24988FEB5',
  'IX_ArtifactRendition_Status',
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
      "existing"."EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'
      AND "existing"."Name" = 'IX_ArtifactRendition_Status'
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
  '4bbf0350-033f-420d-ae63-985788651ccb',
  "ei"."ID",
  'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'
  AND "ei"."Name" = 'IX_ArtifactRendition_Status'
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
  '38d9bdc9-6b7d-4a62-9df0-cfc3deec9eeb',
  '81E9FF8B-4569-43C5-ADC9-55C24988FEB5',
  'PK_ArtifactRendition',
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
      "existing"."EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'
      AND "existing"."Name" = 'PK_ArtifactRendition'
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
  '4a81c239-6ecb-45c1-add7-f9f72e81e7a2',
  "ei"."ID",
  '3DCE0415-7265-4DCB-AFD0-4B4EC827DC88',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'
  AND "ei"."Name" = 'PK_ArtifactRendition'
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
  '9b2bfff7-1e15-49ae-93de-ce084e776871',
  '81E9FF8B-4569-43C5-ADC9-55C24988FEB5',
  'UQ_ArtifactRendition_SourceVersion_Recipe_Digest',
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
      "existing"."EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'
      AND "existing"."Name" = 'UQ_ArtifactRendition_SourceVersion_Recipe_Digest'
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
  '6377e3a6-2148-4c63-99a7-16b0ec687067',
  "ei"."ID",
  '0D9240D9-3E73-400F-BF77-7ADF30ECB493',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'
  AND "ei"."Name" = 'UQ_ArtifactRendition_SourceVersion_Recipe_Digest'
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
  'c6aabb75-4d7c-4477-a419-78e8cc54fd04',
  "ei"."ID",
  '6BA6E2CA-6FE0-4F5E-A7A2-AF8540A2A09F',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'
  AND "ei"."Name" = 'UQ_ArtifactRendition_SourceVersion_Recipe_Digest'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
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
  '20ddc0d5-5e24-4a2e-99f9-33a6390a1ed7',
  "ei"."ID",
  '83B2DA88-B571-49FA-9894-226E803E24DB',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'
  AND "ei"."Name" = 'UQ_ArtifactRendition_SourceVersion_Recipe_Digest'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
  );
/* SQL text to sync 9 entity field value row(s) for entity field ID CAB932ED-CA06-4469-A40F-26BA6F4AC9A5 */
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
    '9f6c55a5-3128-49b8-880d-8eea0cd4969c',
    'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5',
    1,
    'Cancelled',
    'Cancelled',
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
    '42319988-ca5c-43e4-b2f6-007eda87e406',
    'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5',
    2,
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
    'c557517b-6428-4d67-ad20-7696e543134e',
    'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5',
    3,
    'Preparing',
    'Preparing',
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
    '0db63b33-6870-4b33-90c8-cba8ec3321a7',
    'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5',
    4,
    'Published',
    'Published',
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
    '0478ba46-c585-424e-b841-45820c0e4306',
    'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5',
    5,
    'Queued',
    'Queued',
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
    '7836b9f1-f047-4066-a7b7-45868ea4af21',
    'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5',
    6,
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
    'bc4d3e05-a051-47c0-bfe4-48853b3a36dc',
    'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5',
    7,
    'Rendering',
    'Rendering',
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
    'c0de46d8-4f2c-4f7f-b9fe-9e42bfb97289',
    'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5',
    8,
    'Reviewing',
    'Reviewing',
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
    'c3c52085-16aa-4813-9930-c0ad89bbf7bb',
    'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5',
    9,
    'Superseded',
    'Superseded',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID CAB932ED-CA06-4469-A40F-26BA6F4AC9A5 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5';
/* SQL text to sync 5 entity field value row(s) for entity field ID 15E856DD-0C91-4DCC-9D42-860AEF66064C */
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
    'f6e1887a-ed23-4230-94dd-abc4ab94e07d',
    '15E856DD-0C91-4DCC-9D42-860AEF66064C',
    1,
    'Audio',
    'Audio',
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
    'fbfdc9ac-d28d-4bf3-9f20-60e945424120',
    '15E856DD-0C91-4DCC-9D42-860AEF66064C',
    2,
    'Document',
    'Document',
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
    '6ef6dfe4-8d44-4c91-b1c2-c9a1cad0b823',
    '15E856DD-0C91-4DCC-9D42-860AEF66064C',
    3,
    'Image',
    'Image',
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
    '577a4339-e191-4437-9271-bc56a7035b59',
    '15E856DD-0C91-4DCC-9D42-860AEF66064C',
    4,
    'Other',
    'Other',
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
    '71f1cc53-890f-45ae-ad1c-caa94d7d0a46',
    '15E856DD-0C91-4DCC-9D42-860AEF66064C',
    5,
    'Video',
    'Video',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 15E856DD-0C91-4DCC-9D42-860AEF66064C */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '15E856DD-0C91-4DCC-9D42-860AEF66064C';
/* SQL text to sync 6 entity field value row(s) for entity field ID 8E462B25-1DAD-4D39-A450-7CCEA688C75D */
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
    'f8d3a008-6d26-44d0-93af-aa86969fa6b4',
    '8E462B25-1DAD-4D39-A450-7CCEA688C75D',
    5,
    'ImageRegion',
    'ImageRegion',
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
    '1d2d27d2-345f-4faf-9fb1-dc92ff65346c',
    '8E462B25-1DAD-4D39-A450-7CCEA688C75D',
    10,
    'TimelineRange',
    'TimelineRange',
    'Check',
    NOW(),
    NOW()
  );
UPDATE __mj."EntityFieldValue" SET "Sequence" = 6
WHERE
  "ID" = '10633D0E-6302-47F1-BB50-298AE350B26E';
UPDATE __mj."EntityFieldValue" SET "Sequence" = 7
WHERE
  "ID" = '20CB1383-ABB3-4FF5-9E4E-82B1CBB66CE6';
UPDATE __mj."EntityFieldValue" SET "Sequence" = 8
WHERE
  "ID" = 'AA0C2A31-A84A-48AD-8410-23A3D41E412B';
UPDATE __mj."EntityFieldValue" SET "Sequence" = 9
WHERE
  "ID" = '30EFD252-ABED-4A46-B4B3-793EF857CFF0';
/* Create Entity Relationship: MJ: Users -> MJ: Artifact Renditions (One To Many via RequestedByUserID) */;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'd250f97d-d5e9-4f8d-b36b-545b91f37c3c' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "RelatedEntityJoinField" = 'RequestedByUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d250f97d-d5e9-4f8d-b36b-545b91f37c3c', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', 'RequestedByUserID', 'One To Many', TRUE, TRUE, 191, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '968c16cc-18d5-4185-aa5c-8947aff654cd' OR ("EntityID" = '29248F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "RelatedEntityJoinField" = 'FileID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('968c16cc-18d5-4185-aa5c-8947aff654cd', '29248F34-2837-EF11-86D4-6045BDEE16E6', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', 'FileID', 'One To Many', TRUE, TRUE, 19, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'd028616a-69f1-4804-a6d1-44e4834c8cad' OR ("EntityID" = 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01' AND "RelatedEntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "RelatedEntityJoinField" = 'SourceArtifactVersionID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d028616a-69f1-4804-a6d1-44e4834c8cad', 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', 'SourceArtifactVersionID', 'One To Many', TRUE, TRUE, 9, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '1edfa133-2c05-4828-89ca-a4500d9898b6' OR ("EntityID" = 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01' AND "RelatedEntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "RelatedEntityJoinField" = 'OutputArtifactVersionID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1edfa133-2c05-4828-89ca-a4500d9898b6', 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', 'OutputArtifactVersionID', 'One To Many', TRUE, TRUE, 10, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8d314f38-892e-4dde-818a-4aea117fa608' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'SourceArtifactVersion')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8d314f38-892e-4dde-818a-4aea117fa608', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'SourceArtifactVersion', 'Source Artifact Version', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '27c2df46-2a54-4d14-97c2-30f0e39a9b60' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'File')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('27c2df46-2a54-4d14-97c2-30f0e39a9b60', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'File', 'File', NULL, 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e9b6b06b-44d4-4c6b-bbb4-4f39c99a943c' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'OutputArtifactVersion')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e9b6b06b-44d4-4c6b-bbb4-4f39c99a943c', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'OutputArtifactVersion', 'Output Artifact Version', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c010f9dc-0222-4118-9869-61489231f352' OR ("EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND "Name" = 'RequestedByUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c010f9dc-0222-4118-9869-61489231f352', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' /* Entity: MJ: Artifact Renditions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'), 'RequestedByUser', 'Requested By User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Artifact Renditions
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
          AND t.relname = 'ArtifactRendition'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'SourceArtifactVersionID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_artifact_rendition_source_artifact_version_id"
            ON "__mj"."ArtifactRendition" ("SourceArtifactVersionID");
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
          AND t.relname = 'ArtifactRendition'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'FileID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_artifact_rendition_file_id"
            ON "__mj"."ArtifactRendition" ("FileID");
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
          AND t.relname = 'ArtifactRendition'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OutputArtifactVersionID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_artifact_rendition_output_artifact_version_id"
            ON "__mj"."ArtifactRendition" ("OutputArtifactVersionID");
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
          AND t.relname = 'ArtifactRendition'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RequestedByUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_artifact_rendition_requested_by_user_id"
            ON "__mj"."ArtifactRendition" ("RequestedByUserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Artifact Renditions
-- Item: vwArtifactRenditions
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Artifact Renditions
-----               SCHEMA:      __mj
-----               BASE TABLE:  ArtifactRendition
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwArtifactRenditions"
AS
SELECT
    a.*,
    MJArtifactVersion_SourceArtifactVersionID."Name" AS "SourceArtifactVersion",
    MJFile_FileID."Name" AS "File",
    MJArtifactVersion_OutputArtifactVersionID."Name" AS "OutputArtifactVersion",
    MJUser_RequestedByUserID."Name" AS "RequestedByUser"
FROM
    "__mj"."ArtifactRendition" AS a
LEFT OUTER JOIN
    "__mj"."ArtifactVersion" AS MJArtifactVersion_SourceArtifactVersionID
  ON
    "a"."SourceArtifactVersionID" = MJArtifactVersion_SourceArtifactVersionID."ID"
LEFT OUTER JOIN
    "__mj"."File" AS MJFile_FileID
  ON
    "a"."FileID" = MJFile_FileID."ID"
LEFT OUTER JOIN
    "__mj"."ArtifactVersion" AS MJArtifactVersion_OutputArtifactVersionID
  ON
    "a"."OutputArtifactVersionID" = MJArtifactVersion_OutputArtifactVersionID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_RequestedByUserID
  ON
    "a"."RequestedByUserID" = MJUser_RequestedByUserID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_target_owner_oid OID;
  v_target_owner_name TEXT;
  v_needs_rls_opts BOOLEAN := FALSE;
  v_current_user_oid OID;
  v_revoke_grantee OID;
  v_unrestorable_owners TEXT;
  v_grant_stmt TEXT;
  rec RECORD;
BEGIN
  SELECT c.reloptions, c.relowner, pg_catalog.pg_get_userbyid(c.relowner)
    INTO v_target_reloptions, v_target_owner_oid, v_target_owner_name
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwArtifactRenditions'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwArtifactRenditions', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwArtifactRenditions'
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
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%| PassThrough (%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwArtifactRenditions');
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
  DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
  CREATE TEMP TABLE _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    relispop    BOOLEAN,
    owner_oid   OID,
    owner_name  TEXT,
    definition  TEXT,
    grants_sql  TEXT[],
    reloptions  TEXT[],
    depth       INT
  ) ON COMMIT DROP;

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
        AND tc.relname = 'vwArtifactRenditions'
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
  DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
  CREATE TEMP TABLE _vw_regen_fn_deps (
    schema_name   TEXT,
    fn_name       TEXT,
    fn_oid        OID,
    identity_args TEXT,
    prokind       CHAR(1),
    owner_oid     OID,
    owner_name    TEXT,
    definition    TEXT,
    grants_sql    TEXT[]
  ) ON COMMIT DROP;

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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      dc.relispopulated,
      dc.relowner,
      pg_catalog.pg_get_userbyid(dc.relowner),
      rtrim(btrim(pg_catalog.pg_get_viewdef(dc.oid), E' \t\r\n'), ';'),
      COALESCE((
        SELECT array_agg(
          'GRANT ' || g.privilege_type || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
          ORDER BY g.grantee, g.privilege_type
        )
        FROM pg_catalog.aclexplode(coalesce(dc.relacl, pg_catalog.acldefault('r', dc.relowner))) g
        WHERE g.grantee <> dc.relowner
      ), ARRAY[]::TEXT[]),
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
  -- Capture effective target ACL via coalesce(pp.proacl, acldefault('f', pp.proowner))
  -- so both explicit ACLs and proacl IS NULL get an exact target, and after recreate we
  -- revoke all non-owner grantees added by ALTER DEFAULT PRIVILEGES before replaying.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, identity_args, prokind, owner_oid, owner_name, definition, grants_sql)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_catalog.pg_get_function_identity_arguments(pp.oid),
      pp.prokind,
      pp.proowner,
      pg_catalog.pg_get_userbyid(pp.proowner),
      pg_catalog.pg_get_functiondef(pp.oid),
      COALESCE((
        SELECT array_agg(
          'GRANT ' || g.privilege_type || ' ON ' ||
          (CASE WHEN pp.prokind = 'p' THEN 'PROCEDURE ' ELSE 'FUNCTION ' END) ||
          quote_ident(pn.nspname) || '.' || quote_ident(pp.proname) ||
          '(' || pg_catalog.pg_get_function_identity_arguments(pp.oid) || ')' ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
          ORDER BY g.grantee, g.privilege_type
        )
        FROM pg_catalog.aclexplode(coalesce(pp.proacl, pg_catalog.acldefault('f', pp.proowner))) g
        WHERE g.grantee <> pp.proowner
          AND g.privilege_type IN ('EXECUTE')
      ), ARRAY[]::TEXT[])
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
                           AND tc.relname = 'vwArtifactRenditions'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  -- Pre-flight ownership check: refuse 42P16 CASCADE before dropping anything if the
  -- target view or any captured dependent view or routine is owned by a role whose
  -- privileges current_user does not inherit (USAGE), so OWNER TO and subsequent
  -- reloptions/REVOKE/GRANT statements succeed cleanly.
  SELECT r.oid INTO v_current_user_oid
  FROM pg_catalog.pg_roles r
  WHERE r.rolname = current_user;

  SELECT string_agg(label, ', ' ORDER BY label)
    INTO v_unrestorable_owners
  FROM (
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwArtifactRenditions', v_target_owner_name) AS label
    WHERE v_target_owner_oid IS NOT NULL
      AND v_target_owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'USAGE')
    UNION ALL
    SELECT format('view %I.%I (owner %I)', v.schema_name, v.view_name, v.owner_name) AS label
    FROM _vw_regen_deps v
    WHERE v.owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, v.owner_oid, 'USAGE')
    UNION ALL
    SELECT format('%s %I.%I(%s) (owner %I)', CASE WHEN f.prokind = 'p' THEN 'procedure' ELSE 'function' END, f.schema_name, f.fn_name, f.identity_args, f.owner_name) AS label
    FROM _vw_regen_fn_deps f
    WHERE f.owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, f.owner_oid, 'USAGE')
  ) u;

  IF v_unrestorable_owners IS NOT NULL THEN
    DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
    DROP TABLE IF EXISTS pg_temp._vw_regen_dep_oids;
    DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
    RAISE EXCEPTION 'vw_regen(%.%): refusing 42P16 CASCADE because current_user (%) cannot restore ownership for: %',
      '__mj', 'vwArtifactRenditions', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwArtifactRenditions" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwArtifactRenditions', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwArtifactRenditions', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwArtifactRenditions'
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
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%| PassThrough (%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwArtifactRenditions');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: CREATE VIEW, reloptions, and each REVOKE/GRANT run in SEPARATE
  -- inner BEGIN blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit
  -- savepoint and rolls back EVERY statement in the block on any exception.
  -- Ownership restoration runs unwrapped so failed ownership handover rolls
  -- back loudly. Exact ACL replay revokes all non-owner grantees added by
  -- default privileges (including PUBLIC) before replaying captured grants.
  FOR rec IN SELECT schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        -- When the matview belongs to another role, create it WITH NO DATA first,
        -- restore ownership, then REFRESH MATERIALIZED VIEW so PostgreSQL executes
        -- the matview query under the restored owner rather than current_user.
        EXECUTE format(
          'CREATE MATERIALIZED VIEW %I.%I AS %s%s',
          rec.schema_name,
          rec.view_name,
          rec.definition,
          CASE WHEN rec.relispop AND rec.owner_oid = v_current_user_oid THEN '' ELSE ' WITH NO DATA' END
        );
      ELSE
        EXECUTE format('CREATE VIEW %I.%I AS %s', rec.schema_name, rec.view_name, rec.definition);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.owner_oid <> v_current_user_oid AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      EXECUTE format(
        'ALTER %s %I.%I OWNER TO %I',
        CASE WHEN rec.relkind = 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END,
        rec.schema_name,
        rec.view_name,
        rec.owner_name
      );
      IF rec.relkind = 'm' AND rec.relispop THEN
        BEGIN
          EXECUTE format('REFRESH MATERIALIZED VIEW %I.%I', rec.schema_name, rec.view_name);
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort refresh skipped dependent matview %.%: %', rec.schema_name, rec.view_name, SQLERRM;
        END;
      END IF;
    END IF;

    IF rec.relkind = 'v' AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      BEGIN
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%!_Unfiltered' ESCAPE '!' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort reloptions restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;

    FOR v_revoke_grantee IN
      SELECT DISTINCT g.grantee
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
      WHERE n.nspname = rec.schema_name
        AND c.relname = rec.view_name
        AND g.grantee <> c.relowner
    LOOP
      BEGIN
        IF v_revoke_grantee = 0 THEN
          EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', rec.schema_name, rec.view_name);
        ELSE
          EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', rec.schema_name, rec.view_name, pg_catalog.pg_get_userbyid(v_revoke_grantee));
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort revoke skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END LOOP;

    IF rec.grants_sql IS NOT NULL AND array_length(rec.grants_sql, 1) > 0 AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      FOREACH v_grant_stmt IN ARRAY rec.grants_sql LOOP
        BEGIN
          EXECUTE v_grant_stmt;
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort grant restore skipped dependent %.% (%): %', rec.schema_name, rec.view_name, v_grant_stmt, SQLERRM;
        END;
      END LOOP;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  -- Ownership restoration runs without swallowing errors; exact ACL replay
  -- revokes all non-owner grantees added by default privileges (including PUBLIC)
  -- before replaying the captured target grants.
  FOR rec IN SELECT schema_name, fn_name, identity_args, prokind, owner_oid, owner_name, definition, grants_sql FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;

    IF rec.owner_oid <> v_current_user_oid AND EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc pp
      JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
      WHERE pn.nspname = rec.schema_name
        AND pp.proname = rec.fn_name
        AND pg_catalog.pg_get_function_identity_arguments(pp.oid) = rec.identity_args
    ) THEN
      EXECUTE format(
        'ALTER %s %I.%I(%s) OWNER TO %I',
        CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
        rec.schema_name,
        rec.fn_name,
        rec.identity_args,
        rec.owner_name
      );
    END IF;

    FOR v_revoke_grantee IN
      SELECT DISTINCT g.grantee
      FROM pg_catalog.pg_proc pp
      JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(pp.proacl, pg_catalog.acldefault('f', pp.proowner))) g
      WHERE pn.nspname = rec.schema_name
        AND pp.proname = rec.fn_name
        AND pg_catalog.pg_get_function_identity_arguments(pp.oid) = rec.identity_args
        AND g.grantee <> pp.proowner
    LOOP
      BEGIN
        IF v_revoke_grantee = 0 THEN
          EXECUTE format(
            'REVOKE ALL ON %s %I.%I(%s) FROM PUBLIC',
            CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
            rec.schema_name,
            rec.fn_name,
            rec.identity_args
          );
        ELSE
          EXECUTE format(
            'REVOKE ALL ON %s %I.%I(%s) FROM %I',
            CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
            rec.schema_name,
            rec.fn_name,
            rec.identity_args,
            pg_catalog.pg_get_userbyid(v_revoke_grantee)
          );
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort revoke skipped dependent function %.%(%): %', rec.schema_name, rec.fn_name, rec.identity_args, SQLERRM;
      END;
    END LOOP;

    IF rec.grants_sql IS NOT NULL AND array_length(rec.grants_sql, 1) > 0 THEN
      FOREACH v_grant_stmt IN ARRAY rec.grants_sql LOOP
        BEGIN
          EXECUTE v_grant_stmt;
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort grant restore skipped dependent function %.% (%): %', rec.schema_name, rec.fn_name, v_grant_stmt, SQLERRM;
        END;
      END LOOP;
    END IF;
  END LOOP;

  DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
  DROP TABLE IF EXISTS pg_temp._vw_regen_dep_oids;
  DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
END $vw_regen$;
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwArtifactRenditions" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwArtifactRenditions" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwArtifactRenditions" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwArtifactRenditions" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwArtifactRenditions" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwArtifactRenditions" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwArtifactRenditions" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."ArtifactRendition" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwArtifactRenditions'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."ArtifactRendition" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."ArtifactRendition" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."ArtifactRendition" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Artifact Renditions
-- Item: spCreateArtifactRendition
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR ArtifactRendition
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateArtifactRendition'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateArtifactRendition"(
    p_id UUID DEFAULT NULL,
    p_sourceartifactversionid UUID DEFAULT NULL,
    p_recipekey varchar(128) DEFAULT NULL,
    p_inputdigest varchar(64) DEFAULT NULL,
    p_fileid_clear boolean DEFAULT false,
    p_fileid UUID DEFAULT NULL,
    p_outputartifactversionid_clear boolean DEFAULT false,
    p_outputartifactversionid UUID DEFAULT NULL,
    p_status varchar(32) DEFAULT NULL,
    p_mediakind varchar(20) DEFAULT NULL,
    p_format_clear boolean DEFAULT false,
    p_format varchar(32) DEFAULT NULL,
    p_width_clear boolean DEFAULT false,
    p_width int DEFAULT NULL,
    p_height_clear boolean DEFAULT false,
    p_height int DEFAULT NULL,
    p_durationseconds_clear boolean DEFAULT false,
    p_durationseconds decimal(10, 3) DEFAULT NULL,
    p_sizebytes_clear boolean DEFAULT false,
    p_sizebytes bigint DEFAULT NULL,
    p_requestedbyuserid UUID DEFAULT NULL,
    p_estimatedcost_clear boolean DEFAULT false,
    p_estimatedcost decimal(18, 6) DEFAULT NULL,
    p_actualcost_clear boolean DEFAULT false,
    p_actualcost decimal(18, 6) DEFAULT NULL,
    p_containsrestricteddata BOOLEAN DEFAULT NULL,
    p_datapolicyjson_clear boolean DEFAULT false,
    p_datapolicyjson TEXT DEFAULT NULL,
    p_evidencejson_clear boolean DEFAULT false,
    p_evidencejson TEXT DEFAULT NULL,
    p_errormessage_clear boolean DEFAULT false,
    p_errormessage TEXT DEFAULT NULL,
    p_startedat_clear boolean DEFAULT false,
    p_startedat TIMESTAMPTZ DEFAULT NULL,
    p_completedat_clear boolean DEFAULT false,
    p_completedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwArtifactRenditions" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."ArtifactRendition"
        (
            "ID",
            "SourceArtifactVersionID",
                "RecipeKey",
                "InputDigest",
                "FileID",
                "OutputArtifactVersionID",
                "Status",
                "MediaKind",
                "Format",
                "Width",
                "Height",
                "DurationSeconds",
                "SizeBytes",
                "RequestedByUserID",
                "EstimatedCost",
                "ActualCost",
                "ContainsRestrictedData",
                "DataPolicyJSON",
                "EvidenceJSON",
                "ErrorMessage",
                "StartedAt",
                "CompletedAt"
        )
    VALUES
        (
            v_new_id,
            p_sourceartifactversionid,
                p_recipekey,
                p_inputdigest,
                CASE WHEN p_fileid_clear = true THEN NULL ELSE COALESCE(p_fileid, NULL) END,
                CASE WHEN p_outputartifactversionid_clear = true THEN NULL ELSE COALESCE(p_outputartifactversionid, NULL) END,
                COALESCE(p_status, 'Queued'),
                COALESCE(p_mediakind, 'Other'),
                CASE WHEN p_format_clear = true THEN NULL ELSE COALESCE(p_format, NULL) END,
                CASE WHEN p_width_clear = true THEN NULL ELSE COALESCE(p_width, NULL) END,
                CASE WHEN p_height_clear = true THEN NULL ELSE COALESCE(p_height, NULL) END,
                CASE WHEN p_durationseconds_clear = true THEN NULL ELSE COALESCE(p_durationseconds, NULL) END,
                CASE WHEN p_sizebytes_clear = true THEN NULL ELSE COALESCE(p_sizebytes, NULL) END,
                p_requestedbyuserid,
                CASE WHEN p_estimatedcost_clear = true THEN NULL ELSE COALESCE(p_estimatedcost, NULL) END,
                CASE WHEN p_actualcost_clear = true THEN NULL ELSE COALESCE(p_actualcost, NULL) END,
                COALESCE(p_containsrestricteddata, FALSE),
                CASE WHEN p_datapolicyjson_clear = true THEN NULL ELSE COALESCE(p_datapolicyjson, NULL) END,
                CASE WHEN p_evidencejson_clear = true THEN NULL ELSE COALESCE(p_evidencejson, NULL) END,
                CASE WHEN p_errormessage_clear = true THEN NULL ELSE COALESCE(p_errormessage, NULL) END,
                CASE WHEN p_startedat_clear = true THEN NULL ELSE COALESCE(p_startedat, NULL) END,
                CASE WHEN p_completedat_clear = true THEN NULL ELSE COALESCE(p_completedat, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwArtifactRenditions"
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
          AND p.proname = 'spCreateArtifactRendition'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."ArtifactRendition" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."ArtifactRendition" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateArtifactRendition" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."ArtifactRendition" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ArtifactRendition" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateArtifactRendition" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."ArtifactRendition" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ArtifactRendition" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Artifact Renditions
-- Item: spUpdateArtifactRendition
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR ArtifactRendition
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateArtifactRendition'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateArtifactRendition"(
    p_id UUID,
    p_sourceartifactversionid UUID DEFAULT NULL,
    p_recipekey varchar(128) DEFAULT NULL,
    p_inputdigest varchar(64) DEFAULT NULL,
    p_fileid_clear boolean DEFAULT false,
    p_fileid UUID DEFAULT NULL,
    p_outputartifactversionid_clear boolean DEFAULT false,
    p_outputartifactversionid UUID DEFAULT NULL,
    p_status varchar(32) DEFAULT NULL,
    p_mediakind varchar(20) DEFAULT NULL,
    p_format_clear boolean DEFAULT false,
    p_format varchar(32) DEFAULT NULL,
    p_width_clear boolean DEFAULT false,
    p_width int DEFAULT NULL,
    p_height_clear boolean DEFAULT false,
    p_height int DEFAULT NULL,
    p_durationseconds_clear boolean DEFAULT false,
    p_durationseconds decimal(10, 3) DEFAULT NULL,
    p_sizebytes_clear boolean DEFAULT false,
    p_sizebytes bigint DEFAULT NULL,
    p_requestedbyuserid UUID DEFAULT NULL,
    p_estimatedcost_clear boolean DEFAULT false,
    p_estimatedcost decimal(18, 6) DEFAULT NULL,
    p_actualcost_clear boolean DEFAULT false,
    p_actualcost decimal(18, 6) DEFAULT NULL,
    p_containsrestricteddata BOOLEAN DEFAULT NULL,
    p_datapolicyjson_clear boolean DEFAULT false,
    p_datapolicyjson TEXT DEFAULT NULL,
    p_evidencejson_clear boolean DEFAULT false,
    p_evidencejson TEXT DEFAULT NULL,
    p_errormessage_clear boolean DEFAULT false,
    p_errormessage TEXT DEFAULT NULL,
    p_startedat_clear boolean DEFAULT false,
    p_startedat TIMESTAMPTZ DEFAULT NULL,
    p_completedat_clear boolean DEFAULT false,
    p_completedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwArtifactRenditions" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."ArtifactRendition"
    SET
        "SourceArtifactVersionID" = COALESCE(p_sourceartifactversionid, "SourceArtifactVersionID"),
        "RecipeKey" = COALESCE(p_recipekey, "RecipeKey"),
        "InputDigest" = COALESCE(p_inputdigest, "InputDigest"),
        "FileID" = CASE WHEN p_fileid_clear = true THEN NULL ELSE COALESCE(p_fileid, "FileID") END,
        "OutputArtifactVersionID" = CASE WHEN p_outputartifactversionid_clear = true THEN NULL ELSE COALESCE(p_outputartifactversionid, "OutputArtifactVersionID") END,
        "Status" = COALESCE(p_status, "Status"),
        "MediaKind" = COALESCE(p_mediakind, "MediaKind"),
        "Format" = CASE WHEN p_format_clear = true THEN NULL ELSE COALESCE(p_format, "Format") END,
        "Width" = CASE WHEN p_width_clear = true THEN NULL ELSE COALESCE(p_width, "Width") END,
        "Height" = CASE WHEN p_height_clear = true THEN NULL ELSE COALESCE(p_height, "Height") END,
        "DurationSeconds" = CASE WHEN p_durationseconds_clear = true THEN NULL ELSE COALESCE(p_durationseconds, "DurationSeconds") END,
        "SizeBytes" = CASE WHEN p_sizebytes_clear = true THEN NULL ELSE COALESCE(p_sizebytes, "SizeBytes") END,
        "RequestedByUserID" = COALESCE(p_requestedbyuserid, "RequestedByUserID"),
        "EstimatedCost" = CASE WHEN p_estimatedcost_clear = true THEN NULL ELSE COALESCE(p_estimatedcost, "EstimatedCost") END,
        "ActualCost" = CASE WHEN p_actualcost_clear = true THEN NULL ELSE COALESCE(p_actualcost, "ActualCost") END,
        "ContainsRestrictedData" = COALESCE(p_containsrestricteddata, "ContainsRestrictedData"),
        "DataPolicyJSON" = CASE WHEN p_datapolicyjson_clear = true THEN NULL ELSE COALESCE(p_datapolicyjson, "DataPolicyJSON") END,
        "EvidenceJSON" = CASE WHEN p_evidencejson_clear = true THEN NULL ELSE COALESCE(p_evidencejson, "EvidenceJSON") END,
        "ErrorMessage" = CASE WHEN p_errormessage_clear = true THEN NULL ELSE COALESCE(p_errormessage, "ErrorMessage") END,
        "StartedAt" = CASE WHEN p_startedat_clear = true THEN NULL ELSE COALESCE(p_startedat, "StartedAt") END,
        "CompletedAt" = CASE WHEN p_completedat_clear = true THEN NULL ELSE COALESCE(p_completedat, "CompletedAt") END,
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
    SELECT * FROM "__mj"."vwArtifactRenditions"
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
          AND p.proname = 'spUpdateArtifactRendition'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."ArtifactRendition" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."ArtifactRendition" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateArtifactRendition" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."ArtifactRendition" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "SourceArtifactVersionID", "RecipeKey", "InputDigest", "FileID", "OutputArtifactVersionID", "Status", "MediaKind", "Format", "Width", "Height", "DurationSeconds", "SizeBytes", "RequestedByUserID", "EstimatedCost", "ActualCost", "ContainsRestrictedData", "DataPolicyJSON", "EvidenceJSON", "ErrorMessage", "StartedAt", "CompletedAt") ON TABLE "__mj"."ArtifactRendition" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateArtifactRendition" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."ArtifactRendition" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "SourceArtifactVersionID", "RecipeKey", "InputDigest", "FileID", "OutputArtifactVersionID", "Status", "MediaKind", "Format", "Width", "Height", "DurationSeconds", "SizeBytes", "RequestedByUserID", "EstimatedCost", "ActualCost", "ContainsRestrictedData", "DataPolicyJSON", "EvidenceJSON", "ErrorMessage", "StartedAt", "CompletedAt") ON TABLE "__mj"."ArtifactRendition" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the ArtifactRendition table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_artifact_rendition"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_artifact_rendition" ON "__mj"."ArtifactRendition";

CREATE TRIGGER "trg_update_artifact_rendition"
BEFORE UPDATE ON "__mj"."ArtifactRendition"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_artifact_rendition"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Artifact Renditions
-- Item: spDeleteArtifactRendition
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR ArtifactRendition
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteArtifactRendition'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteArtifactRendition"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."ArtifactRendition"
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
          AND p.proname = 'spDeleteArtifactRendition'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."ArtifactRendition" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."ArtifactRendition" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteArtifactRendition" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."ArtifactRendition" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ArtifactRendition" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteArtifactRendition" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."ArtifactRendition" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ArtifactRendition" TO "cdp_Integration"';
    END IF;
END $$;
