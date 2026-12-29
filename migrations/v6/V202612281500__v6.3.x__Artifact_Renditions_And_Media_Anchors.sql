-- =============================================================================
-- MemberJunction Media Artifact Suite — Artifact Renditions & Media Anchors
-- Target file: migrations/v6/V202612281500__v6.3.x__Artifact_Renditions_And_Media_Anchors.sql
-- Paired PG:   migrations-pg/v6/V202612281500__v6.3.x__Artifact_Renditions_And_Media_Anchors.pg.sql
--              (generated deterministically via `mj migrate convert --split --bake-codegen`)
--
-- Scope:
--   1. Creates [${flyway:defaultSchema}].[ArtifactRendition] (Entity: MJ: Artifact Renditions)
--      with direct MJ Storage pointer ([FileID] -> [File](ID), strictly zero base64 blobs
--      in SQL), optional published output artifact version pointer ([OutputArtifactVersionID]),
--      idempotent unique key UQ_ArtifactRendition_SourceVersion_Recipe_Digest on
--      (SourceArtifactVersionID, RecipeKey, InputDigest), restricted-data provenance flags,
--      and status index.
--      (__mj_CreatedAt / __mj_UpdatedAt and single-column FK indexes are owned by CodeGen.)
--   2. Extends [${flyway:defaultSchema}].[Conversation].[AnchorType] CHECK constraint
--      [CK_Conversation_AnchorType] to include 'ImageRegion' and 'TimelineRange', and
--      updates MS_Description on Conversation.AnchorType and Conversation.AnchorKey.
-- =============================================================================

CREATE TABLE [${flyway:defaultSchema}].[ArtifactRendition] (
    [ID]                      UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_ArtifactRendition_ID] DEFAULT (NEWSEQUENTIALID()),
    [SourceArtifactVersionID] UNIQUEIDENTIFIER NOT NULL,
    [RecipeKey]               NVARCHAR(128) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [InputDigest]             NVARCHAR(64) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [FileID]                  UNIQUEIDENTIFIER NULL,
    [OutputArtifactVersionID] UNIQUEIDENTIFIER NULL,
    [Status]                  NVARCHAR(32) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_ArtifactRendition_Status] DEFAULT (N'Queued'),
    [MediaKind]               NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_ArtifactRendition_MediaKind] DEFAULT (N'Other'),
    [Format]                  NVARCHAR(32) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Width]                   INT NULL,
    [Height]                  INT NULL,
    [DurationSeconds]         DECIMAL(10, 3) NULL,
    [SizeBytes]               BIGINT NULL,
    [RequestedByUserID]       UNIQUEIDENTIFIER NOT NULL,
    [EstimatedCost]           DECIMAL(18, 6) NULL,
    [ActualCost]              DECIMAL(18, 6) NULL,
    [ContainsRestrictedData]  BIT NOT NULL
        CONSTRAINT [DF_ArtifactRendition_ContainsRestrictedData] DEFAULT (0),
    [DataPolicyJSON]          NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [EvidenceJSON]            NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ErrorMessage]            NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [StartedAt]               DATETIMEOFFSET NULL,
    [CompletedAt]             DATETIMEOFFSET NULL,
    CONSTRAINT [PK_ArtifactRendition] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_ArtifactRendition_SourceVersion_Recipe_Digest]
        UNIQUE ([SourceArtifactVersionID], [RecipeKey], [InputDigest]),
    CONSTRAINT [FK_ArtifactRendition_SourceArtifactVersion]
        FOREIGN KEY ([SourceArtifactVersionID]) REFERENCES [${flyway:defaultSchema}].[ArtifactVersion]([ID]),
    CONSTRAINT [FK_ArtifactRendition_File]
        FOREIGN KEY ([FileID]) REFERENCES [${flyway:defaultSchema}].[File]([ID]),
    CONSTRAINT [FK_ArtifactRendition_OutputArtifactVersion]
        FOREIGN KEY ([OutputArtifactVersionID]) REFERENCES [${flyway:defaultSchema}].[ArtifactVersion]([ID]),
    CONSTRAINT [FK_ArtifactRendition_RequestedByUser]
        FOREIGN KEY ([RequestedByUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [CK_ArtifactRendition_Status]
        CHECK ([Status] IN (N'Queued', N'Preparing', N'Rendering', N'Reviewing', N'Ready', N'Published', N'Failed', N'Cancelled', N'Superseded')),
    CONSTRAINT [CK_ArtifactRendition_MediaKind]
        CHECK ([MediaKind] IN (N'Image', N'Video', N'Audio', N'Document', N'Other'))
);
GO

CREATE NONCLUSTERED INDEX [IX_ArtifactRendition_Status]
ON [${flyway:defaultSchema}].[ArtifactRendition] ([Status]);
GO

ALTER TABLE [${flyway:defaultSchema}].[Conversation]
DROP CONSTRAINT [CK_Conversation_AnchorType];
GO

ALTER TABLE [${flyway:defaultSchema}].[Conversation]
ADD CONSTRAINT [CK_Conversation_AnchorType]
    CHECK ([AnchorType] IN ('Contribution', 'DocBlock', 'Field', 'Group', 'ImageRegion', 'Record', 'Section', 'SheetRange', 'SlideRegion', 'TimelineRange'));
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Tracks rendered or exported binary renditions derived from an ArtifactVersion (images, videos, audio briefings, documents, or other outputs). Stores direct MJ Storage file pointers via FileID (never inline base64 blobs) and optional published child ArtifactVersion links, keyed idempotently by (SourceArtifactVersionID, RecipeKey, InputDigest).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Foreign key to the source ArtifactVersion from which this rendition was produced.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'SourceArtifactVersionID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Stable rendition recipe identifier describing the output preset or target (for example image-16x9-png, video-16x9-final, or audio-mp3-briefing).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'RecipeKey';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'SHA-256 hex digest of the resolved rendition inputs (spec, brand kit version, frozen data snapshot digest, speech stems, and renderer or model version) used for idempotent caching and deduplication.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'InputDigest';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional foreign key to MJ: Files pointing directly to the rendered binary asset stored in MJ Storage. Sidecar files (poster PNG, captions VTT, waveform peaks JSON, masks) attach via MJ: File Entity Record Links.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'FileID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional foreign key to the published child ArtifactVersion (ContentMode = File) created when this rendition is promoted to a first-class Image, Video, Audio, or Document artifact.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'OutputArtifactVersionID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Lifecycle status of the rendition job: Queued, Preparing, Rendering, Reviewing, Ready, Published, Failed, Cancelled, or Superseded.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'Status';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'High-level media category of the rendered output: Image, Video, Audio, Document, or Other.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'MediaKind';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'File format or container extension of the rendered output (for example png, webp, svg, mp4, webm, mp3, or wav).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'Format';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Output frame or image width in pixels, when applicable.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'Width';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Output frame or image height in pixels, when applicable.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'Height';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Playback duration in seconds (millisecond precision) for video or audio renditions.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'DurationSeconds';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Rendered binary file size in bytes.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'SizeBytes';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Foreign key to MJ: Users identifying the user who requested this rendition.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'RequestedByUserID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Estimated monetary cost in USD calculated prior to rendering or generation.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'EstimatedCost';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Actual accrued monetary cost in USD recorded upon completion of rendering or generation.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'ActualCost';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Indicates whether the rendered output incorporates restricted FLS or RLS protected data. When 1, widening sharing grants on the owning or published artifact requires entitlement verification under DataPolicyJSON.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'ContainsRestrictedData';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional JSON payload capturing restricted-data entitlement metadata, source entities/fields, allowed publisher or role policies, and audience governance rules for this rendition.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'DataPolicyJSON';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional JSON payload storing render provenance, prompt run IDs, model/codec metadata, quality review scores, and sidecar manifests.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'EvidenceJSON';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Diagnostic error message recorded when the rendition fails or is aborted.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'ErrorMessage';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'UTC timestamp when rendition execution began.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'StartedAt';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'UTC timestamp when rendition execution reached a terminal state (Ready, Published, Failed, Cancelled, or Superseded).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ArtifactRendition',
    @level2type = N'COLUMN', @level2name = N'CompletedAt';
GO

EXEC sp_updateextendedproperty
    @name = N'MS_Description',
    @value = N'Fine-grained anchor discriminator when this conversation acts as an inline comment thread on a linked record or artifact. NULL for standard chat conversations. Allowed values: Record (whole-record comment), Field (anchored to an EntityField), Section (anchored to a CollapsiblePanel section), Group (anchored to a left-nav rail group/tab), Contribution (anchored to a related-entity grid or form contribution), DocBlock (anchored to a document block in MJ Docs), SlideRegion (anchored to a slide or element in MJ Slides), SheetRange (anchored to a cell range in MJ Sheets), ImageRegion (anchored to a normalized region or pin on an Image Production variant), TimelineRange (anchored to a timecode interval on a Video or Audio Production). Requires LinkedEntityID and LinkedRecordID when non-null.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'Conversation',
    @level2type = N'COLUMN', @level2name = N'AnchorType';
GO

EXEC sp_updateextendedproperty
    @name = N'MS_Description',
    @value = N'Identifier of the specific element within the linked record to which this conversation is anchored. For AnchorType = ''Field'', stores EntityField.Name (for example ''AnnualRevenue''). For ''Section'', stores the CollapsiblePanel SectionKey. For ''Group'', stores the form nav GroupKey. For ''Contribution'', stores the contribution or related-grid key. For ''DocBlock'', ''SlideRegion'', ''SheetRange'', ''ImageRegion'', or ''TimelineRange'', stores the block ID, slide/region key, A1 cell range, normalized image region key, or timeline range key. NULL when AnchorType is NULL or ''Record''.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'Conversation',
    @level2type = N'COLUMN', @level2name = N'AnchorKey';
GO



























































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

      INSERT INTO [${flyway:defaultSchema}].[Entity] (
         [ID],
         [Name],
         [DisplayName],
         [Description],
         [NameSuffix],
         [BaseTable],
         [BaseView],
         [SchemaName],
         [IncludeInAPI],
         [AllowUserSearchAPI],
         [AllowCaching],
         [TrackRecordChanges],
         [AuditRecordAccess],
         [AuditViewRuns],
         [AllowAllRowsAPI],
         [AllowCreateAPI],
         [AllowUpdateAPI],
         [AllowDeleteAPI],
         [UserViewMaxRows]
         , [__mj_CreatedAt]
         , [__mj_UpdatedAt]
      )
      VALUES (
         '81e9ff8b-4569-43c5-adc9-55c24988feb5',
         'MJ: Artifact Renditions',
         'Artifact Renditions',
         'Tracks rendered or exported binary renditions derived from an ArtifactVersion (images, videos, audio briefings, documents, or other outputs). Stores direct MJ Storage file pointers via FileID (never inline base64 blobs) and optional published child ArtifactVersion links, keyed idempotently by (SourceArtifactVersionID, RecipeKey, InputDigest).',
         NULL,
         'ArtifactRendition',
         'vwArtifactRenditions',
         '${flyway:defaultSchema}',
         1,
         1,
         1,
         1,
         0,
         0,
         0,
         1,
         1,
         1,
         1000
         , GETUTCDATE()
         , GETUTCDATE()
      );

/* SQL generated to add entity MJ: Artifact Renditions to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '81e9ff8b-4569-43c5-adc9-55c24988feb5', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Artifact Renditions for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('81e9ff8b-4569-43c5-adc9-55c24988feb5' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('81e9ff8b-4569-43c5-adc9-55c24988feb5' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Artifact Renditions for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('81e9ff8b-4569-43c5-adc9-55c24988feb5' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('81e9ff8b-4569-43c5-adc9-55c24988feb5' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Artifact Renditions for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('81e9ff8b-4569-43c5-adc9-55c24988feb5' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('81e9ff8b-4569-43c5-adc9-55c24988feb5' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ArtifactRendition */
ALTER TABLE [${flyway:defaultSchema}].[ArtifactRendition] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ArtifactRendition */
UPDATE [${flyway:defaultSchema}].[ArtifactRendition] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ArtifactRendition */
ALTER TABLE [${flyway:defaultSchema}].[ArtifactRendition] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ArtifactRendition */
ALTER TABLE [${flyway:defaultSchema}].[ArtifactRendition] ADD CONSTRAINT [DF___mj_ArtifactRendition___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ArtifactRendition */
ALTER TABLE [${flyway:defaultSchema}].[ArtifactRendition] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ArtifactRendition */
UPDATE [${flyway:defaultSchema}].[ArtifactRendition] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ArtifactRendition */
ALTER TABLE [${flyway:defaultSchema}].[ArtifactRendition] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ArtifactRendition */
ALTER TABLE [${flyway:defaultSchema}].[ArtifactRendition] ADD CONSTRAINT [DF___mj_ArtifactRendition___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to insert 24 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3dce0415-7265-4dcb-afd0-4b4ec827dc88' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'ID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '3dce0415-7265-4dcb-afd0-4b4ec827dc88',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'ID',
            'ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            'newsequentialid()',
            0,
            0,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            1,
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0d9240d9-3e73-400f-bf77-7adf30ecb493' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'SourceArtifactVersionID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '0d9240d9-3e73-400f-bf77-7adf30ecb493',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'SourceArtifactVersionID',
            'Source Artifact Version ID',
            'Foreign key to the source ArtifactVersion from which this rendition was produced.',
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6ba6e2ca-6fe0-4f5e-a7a2-af8540a2a09f' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'RecipeKey')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '6ba6e2ca-6fe0-4f5e-a7a2-af8540a2a09f',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'RecipeKey',
            'Recipe Key',
            'Stable rendition recipe identifier describing the output preset or target (for example image-16x9-png, video-16x9-final, or audio-mp3-briefing).',
            'nvarchar',
            256,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '83b2da88-b571-49fa-9894-226e803e24db' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'InputDigest')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '83b2da88-b571-49fa-9894-226e803e24db',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'InputDigest',
            'Input Digest',
            'SHA-256 hex digest of the resolved rendition inputs (spec, brand kit version, frozen data snapshot digest, speech stems, and renderer or model version) used for idempotent caching and deduplication.',
            'nvarchar',
            128,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '865db95b-9f0e-4ff4-9d8f-e6e952a08d6c' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'FileID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '865db95b-9f0e-4ff4-9d8f-e6e952a08d6c',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'FileID',
            'File ID',
            'Optional foreign key to MJ: Files pointing directly to the rendered binary asset stored in MJ Storage. Sidecar files (poster PNG, captions VTT, waveform peaks JSON, masks) attach via MJ: File Entity Record Links.',
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            '29248F34-2837-EF11-86D4-6045BDEE16E6',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0db7ea5b-803b-438b-9937-8d65e33f8f40' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'OutputArtifactVersionID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '0db7ea5b-803b-438b-9937-8d65e33f8f40',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'OutputArtifactVersionID',
            'Output Artifact Version ID',
            'Optional foreign key to the published child ArtifactVersion (ContentMode = File) created when this rendition is promoted to a first-class Image, Video, Audio, or Document artifact.',
            'uniqueidentifier',
            16,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'cab932ed-ca06-4469-a40f-26ba6f4ac9a5' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'Status')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'cab932ed-ca06-4469-a40f-26ba6f4ac9a5',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'Status',
            'Status',
            'Lifecycle status of the rendition job: Queued, Preparing, Rendering, Reviewing, Ready, Published, Failed, Cancelled, or Superseded.',
            'nvarchar',
            64,
            0,
            0,
            0,
            'Queued',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '15e856dd-0c91-4dcc-9d42-860aef66064c' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'MediaKind')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '15e856dd-0c91-4dcc-9d42-860aef66064c',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'MediaKind',
            'Media Kind',
            'High-level media category of the rendered output: Image, Video, Audio, Document, or Other.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Other',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fdaeee23-7e86-493a-9e86-6c3cb6f678ce' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'Format')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'fdaeee23-7e86-493a-9e86-6c3cb6f678ce',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'Format',
            'Format',
            'File format or container extension of the rendered output (for example png, webp, svg, mp4, webm, mp3, or wav).',
            'nvarchar',
            64,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '11b4aa4f-15b7-4eb4-9577-ec643314ec97' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'Width')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '11b4aa4f-15b7-4eb4-9577-ec643314ec97',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'Width',
            'Width',
            'Output frame or image width in pixels, when applicable.',
            'int',
            4,
            10,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f84300f6-3447-4ae8-9965-e94e784d0ed9' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'Height')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'f84300f6-3447-4ae8-9965-e94e784d0ed9',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'Height',
            'Height',
            'Output frame or image height in pixels, when applicable.',
            'int',
            4,
            10,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0f7d48fd-a1d6-4569-9d15-816822ed606c' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'DurationSeconds')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '0f7d48fd-a1d6-4569-9d15-816822ed606c',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'DurationSeconds',
            'Duration Seconds',
            'Playback duration in seconds (millisecond precision) for video or audio renditions.',
            'decimal',
            9,
            10,
            3,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a78ec5df-ec89-48ab-b83f-981cc1c4425b' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'SizeBytes')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'a78ec5df-ec89-48ab-b83f-981cc1c4425b',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'SizeBytes',
            'Size Bytes',
            'Rendered binary file size in bytes.',
            'bigint',
            8,
            19,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '68dbe634-bed3-4cfa-b1f6-a4e52427661b' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'RequestedByUserID')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '68dbe634-bed3-4cfa-b1f6-a4e52427661b',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'RequestedByUserID',
            'Requested By User ID',
            'Foreign key to MJ: Users identifying the user who requested this rendition.',
            'uniqueidentifier',
            16,
            0,
            0,
            0,
            NULL,
            0,
            1,
            0,
            0,
            'E1238F34-2837-EF11-86D4-6045BDEE16E6',
            'ID',
            0,
            0,
            1,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '79ab4107-8a1a-4b5b-88ef-2c45b8b973a6' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'EstimatedCost')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '79ab4107-8a1a-4b5b-88ef-2c45b8b973a6',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'EstimatedCost',
            'Estimated Cost',
            'Estimated monetary cost in USD calculated prior to rendering or generation.',
            'decimal',
            9,
            18,
            6,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd457abb8-0a06-4e52-9b72-e93fbbfed0c2' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'ActualCost')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'd457abb8-0a06-4e52-9b72-e93fbbfed0c2',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'ActualCost',
            'Actual Cost',
            'Actual accrued monetary cost in USD recorded upon completion of rendering or generation.',
            'decimal',
            9,
            18,
            6,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd195f883-ec3e-4663-a773-7a53255d9f67' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'ContainsRestrictedData')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'd195f883-ec3e-4663-a773-7a53255d9f67',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'ContainsRestrictedData',
            'Contains Restricted Data',
            'Indicates whether the rendered output incorporates restricted FLS or RLS protected data. When 1, widening sharing grants on the owning or published artifact requires entitlement verification under DataPolicyJSON.',
            'bit',
            1,
            1,
            0,
            0,
            '(0)',
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c4d54315-345b-4078-ac3b-fd429586f58a' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'DataPolicyJSON')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'c4d54315-345b-4078-ac3b-fd429586f58a',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'DataPolicyJSON',
            'Data Policy JSON',
            'Optional JSON payload capturing restricted-data entitlement metadata, source entities/fields, allowed publisher or role policies, and audience governance rules for this rendition.',
            'nvarchar',
            -1,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6468c18c-2714-4981-bd80-2877c8b746ef' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'EvidenceJSON')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '6468c18c-2714-4981-bd80-2877c8b746ef',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'EvidenceJSON',
            'Evidence JSON',
            'Optional JSON payload storing render provenance, prompt run IDs, model/codec metadata, quality review scores, and sidecar manifests.',
            'nvarchar',
            -1,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3a649ee9-d076-4d15-a3bf-fd15b595176d' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'ErrorMessage')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '3a649ee9-d076-4d15-a3bf-fd15b595176d',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'ErrorMessage',
            'Error Message',
            'Diagnostic error message recorded when the rendition fails or is aborted.',
            'nvarchar',
            -1,
            0,
            0,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e180392b-229b-4a81-ae6c-2eb56e7e1d76' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'StartedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'e180392b-229b-4a81-ae6c-2eb56e7e1d76',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'StartedAt',
            'Started At',
            'UTC timestamp when rendition execution began.',
            'datetimeoffset',
            10,
            34,
            7,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '178c7104-6981-48da-a403-b45f5d13457b' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'CompletedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '178c7104-6981-48da-a403-b45f5d13457b',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'CompletedAt',
            'Completed At',
            'UTC timestamp when rendition execution reached a terminal state (Ready, Published, Failed, Cancelled, or Superseded).',
            'datetimeoffset',
            10,
            34,
            7,
            1,
            NULL,
            0,
            1,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '87f4ec63-2aa2-4e0c-9488-2872d02b2ae4' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = '__mj_CreatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '87f4ec63-2aa2-4e0c-9488-2872d02b2ae4',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            '__mj_CreatedAt',
            'Created At',
            NULL,
            'datetimeoffset',
            10,
            34,
            7,
            0,
            'getutcdate()',
            0,
            0,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8bea3738-fbd1-4db6-84d2-9333129e19b8' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = '__mj_UpdatedAt')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '8bea3738-fbd1-4db6-84d2-9333129e19b8',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            '__mj_UpdatedAt',
            'Updated At',
            NULL,
            'datetimeoffset',
            10,
            34,
            7,
            0,
            'getutcdate()',
            0,
            0,
            0,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;


/* SQL text to sync entity unique keys (1 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('138ef3ba-4364-4c4d-814f-dfe69a68b275', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', 'UQ_ArtifactRendition_SourceVersion_Recipe_Digest', 'SourceArtifactVersionID,RecipeKey,InputDigest', NULL);

/* SQL text to sync entity indexes for MJ: Artifact Renditions */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ea2c3b1e-d850-4b40-a849-3705ffd91ea4', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', 'IX_ArtifactRendition_Status', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND existing.[Name] = 'IX_ArtifactRendition_Status');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4bbf0350-033f-420d-ae63-985788651ccb', ei.[ID], 'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND ei.[Name] = 'IX_ArtifactRendition_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '38d9bdc9-6b7d-4a62-9df0-cfc3deec9eeb', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', 'PK_ArtifactRendition', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND existing.[Name] = 'PK_ArtifactRendition');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4a81c239-6ecb-45c1-add7-f9f72e81e7a2', ei.[ID], '3DCE0415-7265-4DCB-AFD0-4B4EC827DC88', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND ei.[Name] = 'PK_ArtifactRendition' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '9b2bfff7-1e15-49ae-93de-ce084e776871', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', 'UQ_ArtifactRendition_SourceVersion_Recipe_Digest', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND existing.[Name] = 'UQ_ArtifactRendition_SourceVersion_Recipe_Digest');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6377e3a6-2148-4c63-99a7-16b0ec687067', ei.[ID], '0D9240D9-3E73-400F-BF77-7ADF30ECB493', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND ei.[Name] = 'UQ_ArtifactRendition_SourceVersion_Recipe_Digest' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c6aabb75-4d7c-4477-a419-78e8cc54fd04', ei.[ID], '6BA6E2CA-6FE0-4F5E-A7A2-AF8540A2A09F', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND ei.[Name] = 'UQ_ArtifactRendition_SourceVersion_Recipe_Digest' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '20ddc0d5-5e24-4a2e-99f9-33a6390a1ed7', ei.[ID], '83B2DA88-B571-49FA-9894-226E803E24DB', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND ei.[Name] = 'UQ_ArtifactRendition_SourceVersion_Recipe_Digest' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);

/* SQL text to sync 9 entity field value row(s) for entity field ID CAB932ED-CA06-4469-A40F-26BA6F4AC9A5 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('9f6c55a5-3128-49b8-880d-8eea0cd4969c', 'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5', 1, 'Cancelled', 'Cancelled', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('42319988-ca5c-43e4-b2f6-007eda87e406', 'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5', 2, 'Failed', 'Failed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c557517b-6428-4d67-ad20-7696e543134e', 'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5', 3, 'Preparing', 'Preparing', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('0db63b33-6870-4b33-90c8-cba8ec3321a7', 'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5', 4, 'Published', 'Published', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('0478ba46-c585-424e-b841-45820c0e4306', 'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5', 5, 'Queued', 'Queued', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('7836b9f1-f047-4066-a7b7-45868ea4af21', 'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5', 6, 'Ready', 'Ready', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('bc4d3e05-a051-47c0-bfe4-48853b3a36dc', 'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5', 7, 'Rendering', 'Rendering', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c0de46d8-4f2c-4f7f-b9fe-9e42bfb97289', 'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5', 8, 'Reviewing', 'Reviewing', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c3c52085-16aa-4813-9930-c0ad89bbf7bb', 'CAB932ED-CA06-4469-A40F-26BA6F4AC9A5', 9, 'Superseded', 'Superseded', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID CAB932ED-CA06-4469-A40F-26BA6F4AC9A5 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='CAB932ED-CA06-4469-A40F-26BA6F4AC9A5';

/* SQL text to sync 5 entity field value row(s) for entity field ID 15E856DD-0C91-4DCC-9D42-860AEF66064C */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('f6e1887a-ed23-4230-94dd-abc4ab94e07d', '15E856DD-0C91-4DCC-9D42-860AEF66064C', 1, 'Audio', 'Audio', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('fbfdc9ac-d28d-4bf3-9f20-60e945424120', '15E856DD-0C91-4DCC-9D42-860AEF66064C', 2, 'Document', 'Document', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('6ef6dfe4-8d44-4c91-b1c2-c9a1cad0b823', '15E856DD-0C91-4DCC-9D42-860AEF66064C', 3, 'Image', 'Image', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('577a4339-e191-4437-9271-bc56a7035b59', '15E856DD-0C91-4DCC-9D42-860AEF66064C', 4, 'Other', 'Other', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('71f1cc53-890f-45ae-ad1c-caa94d7d0a46', '15E856DD-0C91-4DCC-9D42-860AEF66064C', 5, 'Video', 'Video', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 15E856DD-0C91-4DCC-9D42-860AEF66064C */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='15E856DD-0C91-4DCC-9D42-860AEF66064C';

/* SQL text to sync 6 entity field value row(s) for entity field ID 8E462B25-1DAD-4D39-A450-7CCEA688C75D */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('f8d3a008-6d26-44d0-93af-aa86969fa6b4', '8E462B25-1DAD-4D39-A450-7CCEA688C75D', 5, 'ImageRegion', 'ImageRegion', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('1d2d27d2-345f-4faf-9fb1-dc92ff65346c', '8E462B25-1DAD-4D39-A450-7CCEA688C75D', 10, 'TimelineRange', 'TimelineRange', 'Check', GETUTCDATE(), GETUTCDATE());
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=6 WHERE ID='10633D0E-6302-47F1-BB50-298AE350B26E';
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=7 WHERE ID='20CB1383-ABB3-4FF5-9E4E-82B1CBB66CE6';
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=8 WHERE ID='AA0C2A31-A84A-48AD-8410-23A3D41E412B';
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=9 WHERE ID='30EFD252-ABED-4A46-B4B3-793EF857CFF0';


/* Create Entity Relationship: MJ: Users -> MJ: Artifact Renditions (One To Many via RequestedByUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'd250f97d-d5e9-4f8d-b36b-545b91f37c3c' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND [RelatedEntityJoinField] = 'RequestedByUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('d250f97d-d5e9-4f8d-b36b-545b91f37c3c', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', 'RequestedByUserID', 'One To Many', 1, 1, 191, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Files -> MJ: Artifact Renditions (One To Many via FileID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '968c16cc-18d5-4185-aa5c-8947aff654cd' OR ([EntityID] = '29248F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND [RelatedEntityJoinField] = 'FileID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('968c16cc-18d5-4185-aa5c-8947aff654cd', '29248F34-2837-EF11-86D4-6045BDEE16E6', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', 'FileID', 'One To Many', 1, 1, 19, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Artifact Versions -> MJ: Artifact Renditions (One To Many via SourceArtifactVersionID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'd028616a-69f1-4804-a6d1-44e4834c8cad' OR ([EntityID] = 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01' AND [RelatedEntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND [RelatedEntityJoinField] = 'SourceArtifactVersionID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('d028616a-69f1-4804-a6d1-44e4834c8cad', 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', 'SourceArtifactVersionID', 'One To Many', 1, 1, 9, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Artifact Versions -> MJ: Artifact Renditions (One To Many via OutputArtifactVersionID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '1edfa133-2c05-4828-89ca-a4500d9898b6' OR ([EntityID] = 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01' AND [RelatedEntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND [RelatedEntityJoinField] = 'OutputArtifactVersionID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('1edfa133-2c05-4828-89ca-a4500d9898b6', 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', 'OutputArtifactVersionID', 'One To Many', 1, 1, 10, GETUTCDATE(), GETUTCDATE())
   END;


/* Index for Foreign Keys for ArtifactRendition */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Artifact Renditions
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key SourceArtifactVersionID in table ArtifactRendition
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ArtifactRendition_SourceArtifactVersionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ArtifactRendition]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ArtifactRendition]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SourceArtifactVersionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ArtifactRendition_SourceArtifactVersionID ON [${flyway:defaultSchema}].[ArtifactRendition] ([SourceArtifactVersionID]);

-- Index for foreign key FileID in table ArtifactRendition
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ArtifactRendition_FileID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ArtifactRendition]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ArtifactRendition]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'FileID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ArtifactRendition_FileID ON [${flyway:defaultSchema}].[ArtifactRendition] ([FileID]);

-- Index for foreign key OutputArtifactVersionID in table ArtifactRendition
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ArtifactRendition_OutputArtifactVersionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ArtifactRendition]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ArtifactRendition]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'OutputArtifactVersionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ArtifactRendition_OutputArtifactVersionID ON [${flyway:defaultSchema}].[ArtifactRendition] ([OutputArtifactVersionID]);

-- Index for foreign key RequestedByUserID in table ArtifactRendition
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ArtifactRendition_RequestedByUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ArtifactRendition]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ArtifactRendition]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'RequestedByUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ArtifactRendition_RequestedByUserID ON [${flyway:defaultSchema}].[ArtifactRendition] ([RequestedByUserID]);

/* Base View SQL for MJ: Artifact Renditions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Artifact Renditions
-- Item: vwArtifactRenditions
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Artifact Renditions
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  ArtifactRendition
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwArtifactRenditions]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwArtifactRenditions];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwArtifactRenditions]
AS
SELECT
    a.*,
    MJArtifactVersion_SourceArtifactVersionID.[Name] AS [SourceArtifactVersion],
    MJFile_FileID.[Name] AS [File],
    MJArtifactVersion_OutputArtifactVersionID.[Name] AS [OutputArtifactVersion],
    MJUser_RequestedByUserID.[Name] AS [RequestedByUser]
FROM
    [${flyway:defaultSchema}].[ArtifactRendition] AS a
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ArtifactVersion] AS MJArtifactVersion_SourceArtifactVersionID
  ON
    [a].[SourceArtifactVersionID] = MJArtifactVersion_SourceArtifactVersionID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[File] AS MJFile_FileID
  ON
    [a].[FileID] = MJFile_FileID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ArtifactVersion] AS MJArtifactVersion_OutputArtifactVersionID
  ON
    [a].[OutputArtifactVersionID] = MJArtifactVersion_OutputArtifactVersionID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_RequestedByUserID
  ON
    [a].[RequestedByUserID] = MJUser_RequestedByUserID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwArtifactRenditions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Artifact Renditions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Artifact Renditions
-- Item: Permissions for vwArtifactRenditions
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwArtifactRenditions] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Artifact Renditions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Artifact Renditions
-- Item: spCreateArtifactRendition
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR ArtifactRendition
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateArtifactRendition]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateArtifactRendition];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateArtifactRendition]
    @ID uniqueidentifier = NULL,
    @SourceArtifactVersionID uniqueidentifier,
    @RecipeKey nvarchar(128),
    @InputDigest nvarchar(64),
    @FileID_Clear bit = 0,
    @FileID uniqueidentifier = NULL,
    @OutputArtifactVersionID_Clear bit = 0,
    @OutputArtifactVersionID uniqueidentifier = NULL,
    @Status nvarchar(32) = NULL,
    @MediaKind nvarchar(20) = NULL,
    @Format_Clear bit = 0,
    @Format nvarchar(32) = NULL,
    @Width_Clear bit = 0,
    @Width int = NULL,
    @Height_Clear bit = 0,
    @Height int = NULL,
    @DurationSeconds_Clear bit = 0,
    @DurationSeconds decimal(10, 3) = NULL,
    @SizeBytes_Clear bit = 0,
    @SizeBytes bigint = NULL,
    @RequestedByUserID uniqueidentifier,
    @EstimatedCost_Clear bit = 0,
    @EstimatedCost decimal(18, 6) = NULL,
    @ActualCost_Clear bit = 0,
    @ActualCost decimal(18, 6) = NULL,
    @ContainsRestrictedData bit = NULL,
    @DataPolicyJSON_Clear bit = 0,
    @DataPolicyJSON nvarchar(MAX) = NULL,
    @EvidenceJSON_Clear bit = 0,
    @EvidenceJSON nvarchar(MAX) = NULL,
    @ErrorMessage_Clear bit = 0,
    @ErrorMessage nvarchar(MAX) = NULL,
    @StartedAt_Clear bit = 0,
    @StartedAt datetimeoffset = NULL,
    @CompletedAt_Clear bit = 0,
    @CompletedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[ArtifactRendition]
            (
                [ID],
                [SourceArtifactVersionID],
                [RecipeKey],
                [InputDigest],
                [FileID],
                [OutputArtifactVersionID],
                [Status],
                [MediaKind],
                [Format],
                [Width],
                [Height],
                [DurationSeconds],
                [SizeBytes],
                [RequestedByUserID],
                [EstimatedCost],
                [ActualCost],
                [ContainsRestrictedData],
                [DataPolicyJSON],
                [EvidenceJSON],
                [ErrorMessage],
                [StartedAt],
                [CompletedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @SourceArtifactVersionID,
                @RecipeKey,
                @InputDigest,
                CASE WHEN @FileID_Clear = 1 THEN NULL ELSE ISNULL(@FileID, NULL) END,
                CASE WHEN @OutputArtifactVersionID_Clear = 1 THEN NULL ELSE ISNULL(@OutputArtifactVersionID, NULL) END,
                ISNULL(@Status, 'Queued'),
                ISNULL(@MediaKind, 'Other'),
                CASE WHEN @Format_Clear = 1 THEN NULL ELSE ISNULL(@Format, NULL) END,
                CASE WHEN @Width_Clear = 1 THEN NULL ELSE ISNULL(@Width, NULL) END,
                CASE WHEN @Height_Clear = 1 THEN NULL ELSE ISNULL(@Height, NULL) END,
                CASE WHEN @DurationSeconds_Clear = 1 THEN NULL ELSE ISNULL(@DurationSeconds, NULL) END,
                CASE WHEN @SizeBytes_Clear = 1 THEN NULL ELSE ISNULL(@SizeBytes, NULL) END,
                @RequestedByUserID,
                CASE WHEN @EstimatedCost_Clear = 1 THEN NULL ELSE ISNULL(@EstimatedCost, NULL) END,
                CASE WHEN @ActualCost_Clear = 1 THEN NULL ELSE ISNULL(@ActualCost, NULL) END,
                ISNULL(@ContainsRestrictedData, 0),
                CASE WHEN @DataPolicyJSON_Clear = 1 THEN NULL ELSE ISNULL(@DataPolicyJSON, NULL) END,
                CASE WHEN @EvidenceJSON_Clear = 1 THEN NULL ELSE ISNULL(@EvidenceJSON, NULL) END,
                CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, NULL) END,
                CASE WHEN @StartedAt_Clear = 1 THEN NULL ELSE ISNULL(@StartedAt, NULL) END,
                CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[ArtifactRendition]
            (
                [SourceArtifactVersionID],
                [RecipeKey],
                [InputDigest],
                [FileID],
                [OutputArtifactVersionID],
                [Status],
                [MediaKind],
                [Format],
                [Width],
                [Height],
                [DurationSeconds],
                [SizeBytes],
                [RequestedByUserID],
                [EstimatedCost],
                [ActualCost],
                [ContainsRestrictedData],
                [DataPolicyJSON],
                [EvidenceJSON],
                [ErrorMessage],
                [StartedAt],
                [CompletedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @SourceArtifactVersionID,
                @RecipeKey,
                @InputDigest,
                CASE WHEN @FileID_Clear = 1 THEN NULL ELSE ISNULL(@FileID, NULL) END,
                CASE WHEN @OutputArtifactVersionID_Clear = 1 THEN NULL ELSE ISNULL(@OutputArtifactVersionID, NULL) END,
                ISNULL(@Status, 'Queued'),
                ISNULL(@MediaKind, 'Other'),
                CASE WHEN @Format_Clear = 1 THEN NULL ELSE ISNULL(@Format, NULL) END,
                CASE WHEN @Width_Clear = 1 THEN NULL ELSE ISNULL(@Width, NULL) END,
                CASE WHEN @Height_Clear = 1 THEN NULL ELSE ISNULL(@Height, NULL) END,
                CASE WHEN @DurationSeconds_Clear = 1 THEN NULL ELSE ISNULL(@DurationSeconds, NULL) END,
                CASE WHEN @SizeBytes_Clear = 1 THEN NULL ELSE ISNULL(@SizeBytes, NULL) END,
                @RequestedByUserID,
                CASE WHEN @EstimatedCost_Clear = 1 THEN NULL ELSE ISNULL(@EstimatedCost, NULL) END,
                CASE WHEN @ActualCost_Clear = 1 THEN NULL ELSE ISNULL(@ActualCost, NULL) END,
                ISNULL(@ContainsRestrictedData, 0),
                CASE WHEN @DataPolicyJSON_Clear = 1 THEN NULL ELSE ISNULL(@DataPolicyJSON, NULL) END,
                CASE WHEN @EvidenceJSON_Clear = 1 THEN NULL ELSE ISNULL(@EvidenceJSON, NULL) END,
                CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, NULL) END,
                CASE WHEN @StartedAt_Clear = 1 THEN NULL ELSE ISNULL(@StartedAt, NULL) END,
                CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwArtifactRenditions] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifactRendition] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Artifact Renditions */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateArtifactRendition] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Artifact Renditions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Artifact Renditions
-- Item: spUpdateArtifactRendition
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR ArtifactRendition
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateArtifactRendition]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateArtifactRendition];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateArtifactRendition]
    @ID uniqueidentifier,
    @SourceArtifactVersionID uniqueidentifier = NULL,
    @RecipeKey nvarchar(128) = NULL,
    @InputDigest nvarchar(64) = NULL,
    @FileID_Clear bit = 0,
    @FileID uniqueidentifier = NULL,
    @OutputArtifactVersionID_Clear bit = 0,
    @OutputArtifactVersionID uniqueidentifier = NULL,
    @Status nvarchar(32) = NULL,
    @MediaKind nvarchar(20) = NULL,
    @Format_Clear bit = 0,
    @Format nvarchar(32) = NULL,
    @Width_Clear bit = 0,
    @Width int = NULL,
    @Height_Clear bit = 0,
    @Height int = NULL,
    @DurationSeconds_Clear bit = 0,
    @DurationSeconds decimal(10, 3) = NULL,
    @SizeBytes_Clear bit = 0,
    @SizeBytes bigint = NULL,
    @RequestedByUserID uniqueidentifier = NULL,
    @EstimatedCost_Clear bit = 0,
    @EstimatedCost decimal(18, 6) = NULL,
    @ActualCost_Clear bit = 0,
    @ActualCost decimal(18, 6) = NULL,
    @ContainsRestrictedData bit = NULL,
    @DataPolicyJSON_Clear bit = 0,
    @DataPolicyJSON nvarchar(MAX) = NULL,
    @EvidenceJSON_Clear bit = 0,
    @EvidenceJSON nvarchar(MAX) = NULL,
    @ErrorMessage_Clear bit = 0,
    @ErrorMessage nvarchar(MAX) = NULL,
    @StartedAt_Clear bit = 0,
    @StartedAt datetimeoffset = NULL,
    @CompletedAt_Clear bit = 0,
    @CompletedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[ArtifactRendition]
    SET
        [SourceArtifactVersionID] = ISNULL(@SourceArtifactVersionID, [SourceArtifactVersionID]),
        [RecipeKey] = ISNULL(@RecipeKey, [RecipeKey]),
        [InputDigest] = ISNULL(@InputDigest, [InputDigest]),
        [FileID] = CASE WHEN @FileID_Clear = 1 THEN NULL ELSE ISNULL(@FileID, [FileID]) END,
        [OutputArtifactVersionID] = CASE WHEN @OutputArtifactVersionID_Clear = 1 THEN NULL ELSE ISNULL(@OutputArtifactVersionID, [OutputArtifactVersionID]) END,
        [Status] = ISNULL(@Status, [Status]),
        [MediaKind] = ISNULL(@MediaKind, [MediaKind]),
        [Format] = CASE WHEN @Format_Clear = 1 THEN NULL ELSE ISNULL(@Format, [Format]) END,
        [Width] = CASE WHEN @Width_Clear = 1 THEN NULL ELSE ISNULL(@Width, [Width]) END,
        [Height] = CASE WHEN @Height_Clear = 1 THEN NULL ELSE ISNULL(@Height, [Height]) END,
        [DurationSeconds] = CASE WHEN @DurationSeconds_Clear = 1 THEN NULL ELSE ISNULL(@DurationSeconds, [DurationSeconds]) END,
        [SizeBytes] = CASE WHEN @SizeBytes_Clear = 1 THEN NULL ELSE ISNULL(@SizeBytes, [SizeBytes]) END,
        [RequestedByUserID] = ISNULL(@RequestedByUserID, [RequestedByUserID]),
        [EstimatedCost] = CASE WHEN @EstimatedCost_Clear = 1 THEN NULL ELSE ISNULL(@EstimatedCost, [EstimatedCost]) END,
        [ActualCost] = CASE WHEN @ActualCost_Clear = 1 THEN NULL ELSE ISNULL(@ActualCost, [ActualCost]) END,
        [ContainsRestrictedData] = ISNULL(@ContainsRestrictedData, [ContainsRestrictedData]),
        [DataPolicyJSON] = CASE WHEN @DataPolicyJSON_Clear = 1 THEN NULL ELSE ISNULL(@DataPolicyJSON, [DataPolicyJSON]) END,
        [EvidenceJSON] = CASE WHEN @EvidenceJSON_Clear = 1 THEN NULL ELSE ISNULL(@EvidenceJSON, [EvidenceJSON]) END,
        [ErrorMessage] = CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, [ErrorMessage]) END,
        [StartedAt] = CASE WHEN @StartedAt_Clear = 1 THEN NULL ELSE ISNULL(@StartedAt, [StartedAt]) END,
        [CompletedAt] = CASE WHEN @CompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@CompletedAt, [CompletedAt]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwArtifactRenditions] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwArtifactRenditions]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifactRendition] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the ArtifactRendition table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateArtifactRendition]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateArtifactRendition];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateArtifactRendition
ON [${flyway:defaultSchema}].[ArtifactRendition]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[ArtifactRendition]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[ArtifactRendition] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Artifact Renditions */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateArtifactRendition] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Artifact Renditions */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Artifact Renditions
-- Item: spDeleteArtifactRendition
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR ArtifactRendition
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteArtifactRendition]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteArtifactRendition];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteArtifactRendition]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[ArtifactRendition]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifactRendition] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Artifact Renditions */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteArtifactRendition] TO [cdp_Developer], [cdp_Integration];


/* SQL text to insert 4 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8d314f38-892e-4dde-818a-4aea117fa608' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'SourceArtifactVersion')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '8d314f38-892e-4dde-818a-4aea117fa608',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'SourceArtifactVersion',
            'Source Artifact Version',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '27c2df46-2a54-4d14-97c2-30f0e39a9b60' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'File')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            '27c2df46-2a54-4d14-97c2-30f0e39a9b60',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'File',
            'File',
            NULL,
            'nvarchar',
            1000,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e9b6b06b-44d4-4c6b-bbb4-4f39c99a943c' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'OutputArtifactVersion')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'e9b6b06b-44d4-4c6b-bbb4-4f39c99a943c',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'OutputArtifactVersion',
            'Output Artifact Version',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c010f9dc-0222-4118-9869-61489231f352' OR (EntityID = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND Name = 'RequestedByUser')) BEGIN
         INSERT INTO [${flyway:defaultSchema}].[EntityField]
         (
            [ID],
            [EntityID],
            [Sequence],
            [Name],
            [DisplayName],
            [Description],
            [Type],
            [Length],
            [Precision],
            [Scale],
            [AllowsNull],
            [DefaultValue],
            [AutoIncrement],
            [AllowUpdateAPI],
            [IsVirtual],
            [IsComputed],
            [RelatedEntityID],
            [RelatedEntityFieldName],
            [IsNameField],
            [IncludeInUserSearchAPI],
            [IncludeRelatedEntityNameFieldInBaseView],
            [DefaultInView],
            [IsPrimaryKey],
            [IsUnique],
            [RelatedEntityDisplayType],
            [__mj_CreatedAt],
            [__mj_UpdatedAt]
         )
         VALUES
         (
            'c010f9dc-0222-4118-9869-61489231f352',
            '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', -- Entity: MJ: Artifact Renditions
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5'),
            'RequestedByUser',
            'Requested By User',
            NULL,
            'nvarchar',
            200,
            0,
            0,
            1,
            NULL,
            0,
            0,
            1,
            0,
            NULL,
            NULL,
            0,
            0,
            0,
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;


/* SQL text to sync auto-FK entity indexes for MJ: Artifact Renditions */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'be8c6d98-dc8a-43b6-87f7-6cd5812f251c', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', 'IDX_AUTO_MJ_FKEY_ArtifactRendition_FileID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_ArtifactRendition_FileID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a0e9da74-0290-4086-8fe4-2dbb79a90499', ei.[ID], '865DB95B-9F0E-4FF4-9D8F-E6E952A08D6C', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_ArtifactRendition_FileID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '5c82986b-72d9-49c7-bde1-c2b6186d9b06', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', 'IDX_AUTO_MJ_FKEY_ArtifactRendition_OutputArtifactVersionID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_ArtifactRendition_OutputArtifactVersionID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '18c00aa2-3c62-4bff-9a5e-189b047295d9', ei.[ID], '0DB7EA5B-803B-438B-9937-8D65E33F8F40', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_ArtifactRendition_OutputArtifactVersionID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'b7fd0cdf-c620-4cce-a8e2-8b62aca925d1', '81E9FF8B-4569-43C5-ADC9-55C24988FEB5', 'IDX_AUTO_MJ_FKEY_ArtifactRendition_RequestedByUserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_ArtifactRendition_RequestedByUserID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b64976fd-21d7-4ce8-86d7-b654816d7b12', ei.[ID], '68DBE634-BED3-4CFA-B1F6-A4E52427661B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '81E9FF8B-4569-43C5-ADC9-55C24988FEB5' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_ArtifactRendition_RequestedByUserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
