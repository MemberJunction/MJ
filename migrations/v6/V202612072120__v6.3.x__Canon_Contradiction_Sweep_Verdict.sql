-- =============================================================================
-- Migration: Canon Contradiction Sweep Pair Verdicts (Slice 6 / Q5)
-- Version:   v6.3.x
-- Target:    MemberJunction Core (${flyway:defaultSchema})
-- Purpose:
--   Stores the latest contradiction-sweep judge verdict per (GraphID, ConceptAID,
--   ConceptBID) pair along with SHA-256 fingerprints of both concepts' judge-visible
--   fields so subsequent contradiction sweeps skip pairs whose concept content
--   has not changed since the prior verdict.
-- =============================================================================


-- =============================================================================
-- 1. GraphContradictionSweepVerdict
-- =============================================================================
CREATE TABLE [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] (
    [ID]                  UNIQUEIDENTIFIER NOT NULL CONSTRAINT [DF_GraphContradictionSweepVerdict_ID] DEFAULT (NEWSEQUENTIALID()),
    [GraphID]             UNIQUEIDENTIFIER NOT NULL,
    [ConceptAID]          UNIQUEIDENTIFIER NOT NULL,
    [ConceptBID]          UNIQUEIDENTIFIER NOT NULL,
    -- mj-standards-allow: collation (SHA-256 hex fingerprints require exact case-sensitive binary comparison matching JS string equality)
    [ConceptAFingerprint] VARCHAR(64)      COLLATE Latin1_General_100_BIN2 NOT NULL,
    -- mj-standards-allow: collation (SHA-256 hex fingerprints require exact case-sensitive binary comparison matching JS string equality)
    [ConceptBFingerprint] VARCHAR(64)      COLLATE Latin1_General_100_BIN2 NOT NULL,
    [Verdict]             NVARCHAR(20)     COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Confidence]          DECIMAL(5, 4)    NOT NULL,
    [AIConfigurationID]   UNIQUEIDENTIFIER NULL,
    [PromptRunID]         UNIQUEIDENTIFIER NULL,
    [LastEvaluatedAt]     DATETIMEOFFSET   NOT NULL CONSTRAINT [DF_GraphContradictionSweepVerdict_LastEvaluatedAt] DEFAULT (GETUTCDATE()),

    CONSTRAINT [PK_GraphContradictionSweepVerdict] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_GraphContradictionSweepVerdict_Graph] FOREIGN KEY ([GraphID])
        REFERENCES [${flyway:defaultSchema}].[Graph]([ID]) ON DELETE CASCADE,
    CONSTRAINT [FK_GraphContradictionSweepVerdict_ConceptA] FOREIGN KEY ([ConceptAID])
        REFERENCES [${flyway:defaultSchema}].[GraphConcept]([ID]),
    CONSTRAINT [FK_GraphContradictionSweepVerdict_ConceptB] FOREIGN KEY ([ConceptBID])
        REFERENCES [${flyway:defaultSchema}].[GraphConcept]([ID]),
    CONSTRAINT [FK_GraphContradictionSweepVerdict_AIConfiguration] FOREIGN KEY ([AIConfigurationID])
        REFERENCES [${flyway:defaultSchema}].[AIConfiguration]([ID]) ON DELETE SET NULL,
    CONSTRAINT [FK_GraphContradictionSweepVerdict_PromptRun] FOREIGN KEY ([PromptRunID])
        REFERENCES [${flyway:defaultSchema}].[AIPromptRun]([ID]) ON DELETE SET NULL,

    CONSTRAINT [UQ_GraphContradictionSweepVerdict_Pair] UNIQUE ([GraphID], [ConceptAID], [ConceptBID]),
    CONSTRAINT [CK_GraphContradictionSweepVerdict_DistinctConcepts]
        CHECK ([ConceptAID] <> [ConceptBID]),
    CONSTRAINT [CK_GraphContradictionSweepVerdict_Verdict]
        CHECK ([Verdict] IN (N'Contradicts', N'Consistent', N'Unrelated')),
    CONSTRAINT [CK_GraphContradictionSweepVerdict_Confidence]
        CHECK ([Confidence] >= 0 AND [Confidence] <= 1)
);
GO

REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] FROM PUBLIC;
REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
GO

CREATE NONCLUSTERED INDEX [IX_GraphContradictionSweepVerdict_Graph_LastEvaluated]
    ON [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] ([GraphID], [LastEvaluatedAt] DESC);
GO

EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Latest contradiction-sweep judge verdict per canonical concept pair within a graph (Q5 / Finding 1215): keyed by (GraphID, ConceptAID, ConceptBID) together with SHA-256 fingerprints of both concepts'' judge-visible fields so unchanged pairs are skipped with zero model calls on subsequent sweeps once covered.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'GraphContradictionSweepVerdict';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Primary key UUID of the contradiction sweep pair verdict record.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'GraphContradictionSweepVerdict',
    @level2type = N'COLUMN', @level2name = N'ID';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Semantic graph owning both evaluated concepts; cascades on graph deletion.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'GraphContradictionSweepVerdict',
    @level2type = N'COLUMN', @level2name = N'GraphID';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Canonical first concept UUID of the ordered pair (lexicographically smaller normalized UUID than ConceptBID).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'GraphContradictionSweepVerdict',
    @level2type = N'COLUMN', @level2name = N'ConceptAID';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Canonical second concept UUID of the ordered pair (lexicographically larger normalized UUID than ConceptAID).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'GraphContradictionSweepVerdict',
    @level2type = N'COLUMN', @level2name = N'ConceptBID';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'SHA-256 hex digest of ConceptAID''s judge-visible fields when this verdict was evaluated.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'GraphContradictionSweepVerdict',
    @level2type = N'COLUMN', @level2name = N'ConceptAFingerprint';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'SHA-256 hex digest of ConceptBID''s judge-visible fields when this verdict was evaluated.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'GraphContradictionSweepVerdict',
    @level2type = N'COLUMN', @level2name = N'ConceptBFingerprint';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Judge classification for this pair: Contradicts, Consistent, or Unrelated.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'GraphContradictionSweepVerdict',
    @level2type = N'COLUMN', @level2name = N'Verdict';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Judge confidence score in [0, 1] recorded with the verdict.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'GraphContradictionSweepVerdict',
    @level2type = N'COLUMN', @level2name = N'Confidence';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional link to the MJ: AI Configurations record active when this verdict was judged (ON DELETE SET NULL), so a stronger-tier sweep re-evaluates pairs previously judged under a cheaper configuration.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'GraphContradictionSweepVerdict',
    @level2type = N'COLUMN', @level2name = N'AIConfigurationID';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional link to the MJ: AI Prompt Runs record for the judge call that produced this verdict (ON DELETE SET NULL).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'GraphContradictionSweepVerdict',
    @level2type = N'COLUMN', @level2name = N'PromptRunID';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'UTC timestamp when this pair verdict was last evaluated by the contradiction sweep judge.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'GraphContradictionSweepVerdict',
    @level2type = N'COLUMN', @level2name = N'LastEvaluatedAt';
GO






















































-- =============================================================================
-- GENERATED BY MemberJunction CodeGen — DO NOT EDIT BY HAND
-- CODE GEN RUN
-- =============================================================================

/* SQL generated to create new entity MJ: Graph Contradiction Sweep Verdicts */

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
         '1a7ec1b7-35e3-46ae-9104-b3f6d99e6ec1',
         'MJ: Graph Contradiction Sweep Verdicts',
         'Graph Contradiction Sweep Verdicts',
         'Latest contradiction-sweep judge verdict per canonical concept pair within a graph (Q5 / Finding 1215): keyed by (GraphID, ConceptAID, ConceptBID) together with SHA-256 fingerprints of both concepts'' judge-visible fields so unchanged pairs are skipped with zero model calls on subsequent sweeps once covered.',
         NULL,
         'GraphContradictionSweepVerdict',
         'vwGraphContradictionSweepVerdicts',
         '${flyway:defaultSchema}',
         1,
         0,
         0,
         0,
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

/* SQL generated to add entity MJ: Graph Contradiction Sweep Verdicts to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '1a7ec1b7-35e3-46ae-9104-b3f6d99e6ec1', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: Graph Contradiction Sweep Verdicts for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('1a7ec1b7-35e3-46ae-9104-b3f6d99e6ec1' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('1a7ec1b7-35e3-46ae-9104-b3f6d99e6ec1' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Graph Contradiction Sweep Verdicts for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('1a7ec1b7-35e3-46ae-9104-b3f6d99e6ec1' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('1a7ec1b7-35e3-46ae-9104-b3f6d99e6ec1' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Graph Contradiction Sweep Verdicts for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('1a7ec1b7-35e3-46ae-9104-b3f6d99e6ec1' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('1a7ec1b7-35e3-46ae-9104-b3f6d99e6ec1' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.GraphContradictionSweepVerdict */
ALTER TABLE [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.GraphContradictionSweepVerdict */
UPDATE [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.GraphContradictionSweepVerdict */
ALTER TABLE [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.GraphContradictionSweepVerdict */
ALTER TABLE [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] ADD CONSTRAINT [DF___mj_GraphContradictionSweepVerdict___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.GraphContradictionSweepVerdict */
ALTER TABLE [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.GraphContradictionSweepVerdict */
UPDATE [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.GraphContradictionSweepVerdict */
ALTER TABLE [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.GraphContradictionSweepVerdict */
ALTER TABLE [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] ADD CONSTRAINT [DF___mj_GraphContradictionSweepVerdict___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to insert 13 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b330cf31-d03a-48ba-a9d7-01237477dc34' OR (EntityID = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND Name = 'ID')) BEGIN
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
            'b330cf31-d03a-48ba-a9d7-01237477dc34',
            '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', -- Entity: MJ: Graph Contradiction Sweep Verdicts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1'),
            'ID',
            'ID',
            'Primary key UUID of the contradiction sweep pair verdict record.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f45819bd-0a71-45f7-9bec-688732d068b4' OR (EntityID = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND Name = 'GraphID')) BEGIN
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
            'f45819bd-0a71-45f7-9bec-688732d068b4',
            '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', -- Entity: MJ: Graph Contradiction Sweep Verdicts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1'),
            'GraphID',
            'Graph ID',
            'Semantic graph owning both evaluated concepts; cascades on graph deletion.',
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
            '1A487757-9198-4346-85CE-8A5374E82FE9',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6c2162a0-bb4b-4360-bef3-33f2c76c13e6' OR (EntityID = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND Name = 'ConceptAID')) BEGIN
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
            '6c2162a0-bb4b-4360-bef3-33f2c76c13e6',
            '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', -- Entity: MJ: Graph Contradiction Sweep Verdicts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1'),
            'ConceptAID',
            'Concept AID',
            'Canonical first concept UUID of the ordered pair (lexicographically smaller normalized UUID than ConceptBID).',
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
            '2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fbb28c1a-330e-4564-8f3a-5e718f49ad08' OR (EntityID = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND Name = 'ConceptBID')) BEGIN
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
            'fbb28c1a-330e-4564-8f3a-5e718f49ad08',
            '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', -- Entity: MJ: Graph Contradiction Sweep Verdicts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1'),
            'ConceptBID',
            'Concept BID',
            'Canonical second concept UUID of the ordered pair (lexicographically larger normalized UUID than ConceptAID).',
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
            '2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2fc1bba1-4d07-43c9-8c9c-e1eb5f4eb142' OR (EntityID = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND Name = 'ConceptAFingerprint')) BEGIN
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
            '2fc1bba1-4d07-43c9-8c9c-e1eb5f4eb142',
            '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', -- Entity: MJ: Graph Contradiction Sweep Verdicts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1'),
            'ConceptAFingerprint',
            'Concept A Fingerprint',
            'SHA-256 hex digest of ConceptAID''s judge-visible fields when this verdict was evaluated.',
            'varchar',
            64,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2e1eeee3-050e-4ebb-93d8-24bd51066c81' OR (EntityID = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND Name = 'ConceptBFingerprint')) BEGIN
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
            '2e1eeee3-050e-4ebb-93d8-24bd51066c81',
            '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', -- Entity: MJ: Graph Contradiction Sweep Verdicts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1'),
            'ConceptBFingerprint',
            'Concept B Fingerprint',
            'SHA-256 hex digest of ConceptBID''s judge-visible fields when this verdict was evaluated.',
            'varchar',
            64,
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f3dec949-35ce-4cdb-806e-2e54ee3da56b' OR (EntityID = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND Name = 'Verdict')) BEGIN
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
            'f3dec949-35ce-4cdb-806e-2e54ee3da56b',
            '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', -- Entity: MJ: Graph Contradiction Sweep Verdicts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1'),
            'Verdict',
            'Verdict',
            'Judge classification for this pair: Contradicts, Consistent, or Unrelated.',
            'nvarchar',
            40,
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9cff9e74-6bca-46f8-85b5-d39e62c943fe' OR (EntityID = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND Name = 'Confidence')) BEGIN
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
            '9cff9e74-6bca-46f8-85b5-d39e62c943fe',
            '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', -- Entity: MJ: Graph Contradiction Sweep Verdicts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1'),
            'Confidence',
            'Confidence',
            'Judge confidence score in [0, 1] recorded with the verdict.',
            'decimal',
            5,
            5,
            4,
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c77e3ad0-a147-4384-961a-c3b9c1dddcc3' OR (EntityID = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND Name = 'AIConfigurationID')) BEGIN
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
            'c77e3ad0-a147-4384-961a-c3b9c1dddcc3',
            '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', -- Entity: MJ: Graph Contradiction Sweep Verdicts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1'),
            'AIConfigurationID',
            'AI Configuration ID',
            'Optional link to the MJ: AI Configurations record active when this verdict was judged (ON DELETE SET NULL), so a stronger-tier sweep re-evaluates pairs previously judged under a cheaper configuration.',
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
            '6AE1BBF0-2085-4D2F-B724-219DC4212026',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd5457519-1504-43ce-92c1-5481a5a37887' OR (EntityID = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND Name = 'PromptRunID')) BEGIN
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
            'd5457519-1504-43ce-92c1-5481a5a37887',
            '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', -- Entity: MJ: Graph Contradiction Sweep Verdicts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1'),
            'PromptRunID',
            'Prompt Run ID',
            'Optional link to the MJ: AI Prompt Runs record for the judge call that produced this verdict (ON DELETE SET NULL).',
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
            '7C1C98D0-3978-4CE8-8E3F-C90301E59767',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '86763fa6-5907-4a20-b2df-af466916eef8' OR (EntityID = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND Name = 'LastEvaluatedAt')) BEGIN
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
            '86763fa6-5907-4a20-b2df-af466916eef8',
            '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', -- Entity: MJ: Graph Contradiction Sweep Verdicts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1'),
            'LastEvaluatedAt',
            'Last Evaluated At',
            'UTC timestamp when this pair verdict was last evaluated by the contradiction sweep judge.',
            'datetimeoffset',
            10,
            34,
            7,
            0,
            'getutcdate()',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2133f1bc-512a-4341-892c-b5008f167aa2' OR (EntityID = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND Name = '__mj_CreatedAt')) BEGIN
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
            '2133f1bc-512a-4341-892c-b5008f167aa2',
            '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', -- Entity: MJ: Graph Contradiction Sweep Verdicts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '310f96cf-56d0-4e82-b15a-c89e75f47f2c' OR (EntityID = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '310f96cf-56d0-4e82-b15a-c89e75f47f2c',
            '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', -- Entity: MJ: Graph Contradiction Sweep Verdicts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1'),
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
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('e1635f22-9f29-4f46-b0b8-37ee2f09b57a', '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', 'UQ_GraphContradictionSweepVerdict_Pair', 'GraphID,ConceptAID,ConceptBID', NULL);

/* SQL text to sync entity indexes (3 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '0995e4cb-5534-4045-bc8b-f655e7bf2542', '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', 'IX_GraphContradictionSweepVerdict_Graph_LastEvaluated', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND existing.[Name] = 'IX_GraphContradictionSweepVerdict_Graph_LastEvaluated');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '60f372cb-5d07-4a55-bed0-9e4f5b1d5414', ei.[ID], 'F45819BD-0A71-45F7-9BEC-688732D068B4', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND ei.[Name] = 'IX_GraphContradictionSweepVerdict_Graph_LastEvaluated' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd5e4b7a4-75f9-4dc5-8f12-26e1324eda26', ei.[ID], '86763FA6-5907-4A20-B2DF-AF466916EEF8', NULL, 2, 'Key', 'DESC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND ei.[Name] = 'IX_GraphContradictionSweepVerdict_Graph_LastEvaluated' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '6fccd6b8-d44a-4444-bce6-36eff77ae6b6', '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', 'PK_GraphContradictionSweepVerdict', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND existing.[Name] = 'PK_GraphContradictionSweepVerdict');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0149f2df-71e5-4365-9454-f351e505a19c', ei.[ID], 'B330CF31-D03A-48BA-A9D7-01237477DC34', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND ei.[Name] = 'PK_GraphContradictionSweepVerdict' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'dffe625c-a908-4257-97f3-00e85d37cbee', '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', 'UQ_GraphContradictionSweepVerdict_Pair', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND existing.[Name] = 'UQ_GraphContradictionSweepVerdict_Pair');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '31cd6be1-06e6-4086-aa96-b47ed209d02a', ei.[ID], 'F45819BD-0A71-45F7-9BEC-688732D068B4', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND ei.[Name] = 'UQ_GraphContradictionSweepVerdict_Pair' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '46d711bb-e065-46f5-a61b-2dbbf12fb917', ei.[ID], '6C2162A0-BB4B-4360-BEF3-33F2C76C13E6', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND ei.[Name] = 'UQ_GraphContradictionSweepVerdict_Pair' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9be1c024-0854-425d-91b5-f70f8d6295a8', ei.[ID], 'FBB28C1A-330E-4564-8F3A-5E718F49AD08', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND ei.[Name] = 'UQ_GraphContradictionSweepVerdict_Pair' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);

/* SQL text to sync 3 entity field value row(s) for entity field ID F3DEC949-35CE-4CDB-806E-2E54EE3DA56B */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e12f2993-66ad-4c0f-bc9e-a98104d819c1', 'F3DEC949-35CE-4CDB-806E-2E54EE3DA56B', 1, 'Consistent', 'Consistent', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('bf1a2c92-eb8f-468f-8d5f-6b083fe0cd65', 'F3DEC949-35CE-4CDB-806E-2E54EE3DA56B', 2, 'Contradicts', 'Contradicts', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('fb280f47-ffd4-4382-9b7a-1ac4307ca808', 'F3DEC949-35CE-4CDB-806E-2E54EE3DA56B', 3, 'Unrelated', 'Unrelated', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID F3DEC949-35CE-4CDB-806E-2E54EE3DA56B */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='F3DEC949-35CE-4CDB-806E-2E54EE3DA56B';

/* Deterministic search-flag hygiene — clear AllowUserSearchAPI */

         UPDATE [${flyway:defaultSchema}].[Entity]
         SET [AllowUserSearchAPI] = 0
         WHERE [ID] IN (
            SELECT e.[ID]
            FROM [${flyway:defaultSchema}].[Entity] e
            WHERE e.[AllowUserSearchAPI] = 1
              AND e.[AutoUpdateAllowUserSearchAPI] = 1
              AND e.[VirtualEntity] = 0
              AND ISNULL(e.[FullTextSearchEnabled], 0) = 0
              AND e.[SchemaName] NOT IN ('sys','staging')
              AND NOT EXISTS (
               SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] f2
               WHERE f2.[EntityID] = e.[ID]
                 AND f2.[IncludeInUserSearchAPI] = 1
            )
         );


/* Create Entity Relationship: MJ: AI Configurations -> MJ: Graph Contradiction Sweep Verdicts (One To Many via AIConfigurationID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'b9781741-6ddc-4669-928e-4a1e05cb6465' OR ([EntityID] = '6AE1BBF0-2085-4D2F-B724-219DC4212026' AND [RelatedEntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND [RelatedEntityJoinField] = 'AIConfigurationID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('b9781741-6ddc-4669-928e-4a1e05cb6465', '6AE1BBF0-2085-4D2F-B724-219DC4212026', '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', 'AIConfigurationID', 'One To Many', 1, 1, 13, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Graph Concepts -> MJ: Graph Contradiction Sweep Verdicts (One To Many via ConceptAID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '926b1f0f-a4b1-4e1c-94fe-b52cbc2d06fb' OR ([EntityID] = '2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D' AND [RelatedEntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND [RelatedEntityJoinField] = 'ConceptAID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('926b1f0f-a4b1-4e1c-94fe-b52cbc2d06fb', '2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D', '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', 'ConceptAID', 'One To Many', 1, 1, 6, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Graph Concepts -> MJ: Graph Contradiction Sweep Verdicts (One To Many via ConceptBID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '8035687a-723f-4fc8-a527-7a8fb5a1cac8' OR ([EntityID] = '2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D' AND [RelatedEntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND [RelatedEntityJoinField] = 'ConceptBID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('8035687a-723f-4fc8-a527-7a8fb5a1cac8', '2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D', '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', 'ConceptBID', 'One To Many', 1, 1, 7, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Graphs -> MJ: Graph Contradiction Sweep Verdicts (One To Many via GraphID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '1b0742ee-6b77-4fae-9faf-8909c3281f77' OR ([EntityID] = '1A487757-9198-4346-85CE-8A5374E82FE9' AND [RelatedEntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND [RelatedEntityJoinField] = 'GraphID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('1b0742ee-6b77-4fae-9faf-8909c3281f77', '1A487757-9198-4346-85CE-8A5374E82FE9', '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', 'GraphID', 'One To Many', 1, 1, 14, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: AI Prompt Runs -> MJ: Graph Contradiction Sweep Verdicts (One To Many via PromptRunID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'f7450733-34d3-4cfd-ad0d-2e12faef4e39' OR ([EntityID] = '7C1C98D0-3978-4CE8-8E3F-C90301E59767' AND [RelatedEntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND [RelatedEntityJoinField] = 'PromptRunID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('f7450733-34d3-4cfd-ad0d-2e12faef4e39', '7C1C98D0-3978-4CE8-8E3F-C90301E59767', '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', 'PromptRunID', 'One To Many', 1, 1, 16, GETUTCDATE(), GETUTCDATE())
   END;

/* SQL text to update entity field related entity name field map for entity field ID F45819BD-0A71-45F7-9BEC-688732D068B4 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='F45819BD-0A71-45F7-9BEC-688732D068B4', @RelatedEntityNameFieldMap='Graph';

/* SQL text to update entity field related entity name field map for entity field ID 6C2162A0-BB4B-4360-BEF3-33F2C76C13E6 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='6C2162A0-BB4B-4360-BEF3-33F2C76C13E6', @RelatedEntityNameFieldMap='ConceptA';

/* SQL text to update entity field related entity name field map for entity field ID FBB28C1A-330E-4564-8F3A-5E718F49AD08 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='FBB28C1A-330E-4564-8F3A-5E718F49AD08', @RelatedEntityNameFieldMap='ConceptB';

/* SQL text to update entity field related entity name field map for entity field ID C77E3AD0-A147-4384-961A-C3B9C1DDDCC3 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='C77E3AD0-A147-4384-961A-C3B9C1DDDCC3', @RelatedEntityNameFieldMap='AIConfiguration';

/* SQL text to update entity field related entity name field map for entity field ID D5457519-1504-43CE-92C1-5481A5A37887 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='D5457519-1504-43CE-92C1-5481A5A37887', @RelatedEntityNameFieldMap='PromptRun';

/* Index for Foreign Keys for GraphContradictionSweepVerdict */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Graph Contradiction Sweep Verdicts
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key GraphID in table GraphContradictionSweepVerdict
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_GraphID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[GraphContradictionSweepVerdict]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[GraphContradictionSweepVerdict]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'GraphID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_GraphID ON [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] ([GraphID]);

-- Index for foreign key ConceptAID in table GraphContradictionSweepVerdict
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_ConceptAID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[GraphContradictionSweepVerdict]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[GraphContradictionSweepVerdict]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ConceptAID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_ConceptAID ON [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] ([ConceptAID]);

-- Index for foreign key ConceptBID in table GraphContradictionSweepVerdict
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_ConceptBID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[GraphContradictionSweepVerdict]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[GraphContradictionSweepVerdict]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ConceptBID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_ConceptBID ON [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] ([ConceptBID]);

-- Index for foreign key AIConfigurationID in table GraphContradictionSweepVerdict
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_AIConfigurationID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[GraphContradictionSweepVerdict]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[GraphContradictionSweepVerdict]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AIConfigurationID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_AIConfigurationID ON [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] ([AIConfigurationID]);

-- Index for foreign key PromptRunID in table GraphContradictionSweepVerdict
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_PromptRunID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[GraphContradictionSweepVerdict]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[GraphContradictionSweepVerdict]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'PromptRunID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_PromptRunID ON [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] ([PromptRunID]);

/* Base View SQL for MJ: Graph Contradiction Sweep Verdicts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Graph Contradiction Sweep Verdicts
-- Item: vwGraphContradictionSweepVerdicts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Graph Contradiction Sweep Verdicts
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  GraphContradictionSweepVerdict
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwGraphContradictionSweepVerdicts]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwGraphContradictionSweepVerdicts];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwGraphContradictionSweepVerdicts]
AS
SELECT
    g.*,
    MJGraph_GraphID.[Name] AS [Graph],
    MJGraphConcept_ConceptAID.[Name] AS [ConceptA],
    MJGraphConcept_ConceptBID.[Name] AS [ConceptB],
    MJAIConfiguration_AIConfigurationID.[Name] AS [AIConfiguration],
    MJAIPromptRun_PromptRunID.[RunName] AS [PromptRun]
FROM
    [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] AS g
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Graph] AS MJGraph_GraphID
  ON
    [g].[GraphID] = MJGraph_GraphID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[GraphConcept] AS MJGraphConcept_ConceptAID
  ON
    [g].[ConceptAID] = MJGraphConcept_ConceptAID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[GraphConcept] AS MJGraphConcept_ConceptBID
  ON
    [g].[ConceptBID] = MJGraphConcept_ConceptBID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIConfiguration] AS MJAIConfiguration_AIConfigurationID
  ON
    [g].[AIConfigurationID] = MJAIConfiguration_AIConfigurationID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIPromptRun] AS MJAIPromptRun_PromptRunID
  ON
    [g].[PromptRunID] = MJAIPromptRun_PromptRunID.[ID]
GO
REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwGraphContradictionSweepVerdicts] FROM PUBLIC;
REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwGraphContradictionSweepVerdicts] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwGraphContradictionSweepVerdicts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Graph Contradiction Sweep Verdicts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Graph Contradiction Sweep Verdicts
-- Item: Permissions for vwGraphContradictionSweepVerdicts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT, INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwGraphContradictionSweepVerdicts] FROM PUBLIC;
REVOKE INSERT, UPDATE, DELETE ON [${flyway:defaultSchema}].[vwGraphContradictionSweepVerdicts] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];
GRANT SELECT ON [${flyway:defaultSchema}].[vwGraphContradictionSweepVerdicts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Graph Contradiction Sweep Verdicts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Graph Contradiction Sweep Verdicts
-- Item: spCreateGraphContradictionSweepVerdict
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR GraphContradictionSweepVerdict
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateGraphContradictionSweepVerdict]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateGraphContradictionSweepVerdict];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateGraphContradictionSweepVerdict]
    @ID uniqueidentifier = NULL,
    @GraphID uniqueidentifier,
    @ConceptAID uniqueidentifier,
    @ConceptBID uniqueidentifier,
    @ConceptAFingerprint varchar(64),
    @ConceptBFingerprint varchar(64),
    @Verdict nvarchar(20),
    @Confidence decimal(5, 4),
    @AIConfigurationID_Clear bit = 0,
    @AIConfigurationID uniqueidentifier = NULL,
    @PromptRunID_Clear bit = 0,
    @PromptRunID uniqueidentifier = NULL,
    @LastEvaluatedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[GraphContradictionSweepVerdict]
            (
                [ID],
                [GraphID],
                [ConceptAID],
                [ConceptBID],
                [ConceptAFingerprint],
                [ConceptBFingerprint],
                [Verdict],
                [Confidence],
                [AIConfigurationID],
                [PromptRunID],
                [LastEvaluatedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @GraphID,
                @ConceptAID,
                @ConceptBID,
                @ConceptAFingerprint,
                @ConceptBFingerprint,
                @Verdict,
                @Confidence,
                CASE WHEN @AIConfigurationID_Clear = 1 THEN NULL ELSE ISNULL(@AIConfigurationID, NULL) END,
                CASE WHEN @PromptRunID_Clear = 1 THEN NULL ELSE ISNULL(@PromptRunID, NULL) END,
                ISNULL(@LastEvaluatedAt, getutcdate())
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[GraphContradictionSweepVerdict]
            (
                [GraphID],
                [ConceptAID],
                [ConceptBID],
                [ConceptAFingerprint],
                [ConceptBFingerprint],
                [Verdict],
                [Confidence],
                [AIConfigurationID],
                [PromptRunID],
                [LastEvaluatedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @GraphID,
                @ConceptAID,
                @ConceptBID,
                @ConceptAFingerprint,
                @ConceptBFingerprint,
                @Verdict,
                @Confidence,
                CASE WHEN @AIConfigurationID_Clear = 1 THEN NULL ELSE ISNULL(@AIConfigurationID, NULL) END,
                CASE WHEN @PromptRunID_Clear = 1 THEN NULL ELSE ISNULL(@PromptRunID, NULL) END,
                ISNULL(@LastEvaluatedAt, getutcdate())
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwGraphContradictionSweepVerdicts] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateGraphContradictionSweepVerdict] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateGraphContradictionSweepVerdict] FROM [cdp_Developer], [cdp_Integration], [cdp_UI];

/* spCreate Permissions for MJ: Graph Contradiction Sweep Verdicts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateGraphContradictionSweepVerdict] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateGraphContradictionSweepVerdict] FROM [cdp_Developer], [cdp_Integration], [cdp_UI];

/* spUpdate SQL for MJ: Graph Contradiction Sweep Verdicts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Graph Contradiction Sweep Verdicts
-- Item: spUpdateGraphContradictionSweepVerdict
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR GraphContradictionSweepVerdict
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateGraphContradictionSweepVerdict]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateGraphContradictionSweepVerdict];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateGraphContradictionSweepVerdict]
    @ID uniqueidentifier,
    @GraphID uniqueidentifier = NULL,
    @ConceptAID uniqueidentifier = NULL,
    @ConceptBID uniqueidentifier = NULL,
    @ConceptAFingerprint varchar(64) = NULL,
    @ConceptBFingerprint varchar(64) = NULL,
    @Verdict nvarchar(20) = NULL,
    @Confidence decimal(5, 4) = NULL,
    @AIConfigurationID_Clear bit = 0,
    @AIConfigurationID uniqueidentifier = NULL,
    @PromptRunID_Clear bit = 0,
    @PromptRunID uniqueidentifier = NULL,
    @LastEvaluatedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[GraphContradictionSweepVerdict]
    SET
        [GraphID] = ISNULL(@GraphID, [GraphID]),
        [ConceptAID] = ISNULL(@ConceptAID, [ConceptAID]),
        [ConceptBID] = ISNULL(@ConceptBID, [ConceptBID]),
        [ConceptAFingerprint] = ISNULL(@ConceptAFingerprint, [ConceptAFingerprint]),
        [ConceptBFingerprint] = ISNULL(@ConceptBFingerprint, [ConceptBFingerprint]),
        [Verdict] = ISNULL(@Verdict, [Verdict]),
        [Confidence] = ISNULL(@Confidence, [Confidence]),
        [AIConfigurationID] = CASE WHEN @AIConfigurationID_Clear = 1 THEN NULL ELSE ISNULL(@AIConfigurationID, [AIConfigurationID]) END,
        [PromptRunID] = CASE WHEN @PromptRunID_Clear = 1 THEN NULL ELSE ISNULL(@PromptRunID, [PromptRunID]) END,
        [LastEvaluatedAt] = ISNULL(@LastEvaluatedAt, [LastEvaluatedAt]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwGraphContradictionSweepVerdicts] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwGraphContradictionSweepVerdicts]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateGraphContradictionSweepVerdict] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateGraphContradictionSweepVerdict] FROM [cdp_Developer], [cdp_Integration], [cdp_UI];
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the GraphContradictionSweepVerdict table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateGraphContradictionSweepVerdict]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateGraphContradictionSweepVerdict];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateGraphContradictionSweepVerdict
ON [${flyway:defaultSchema}].[GraphContradictionSweepVerdict]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[GraphContradictionSweepVerdict]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[GraphContradictionSweepVerdict] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Graph Contradiction Sweep Verdicts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateGraphContradictionSweepVerdict] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateGraphContradictionSweepVerdict] FROM [cdp_Developer], [cdp_Integration], [cdp_UI];

/* spDelete SQL for MJ: Graph Contradiction Sweep Verdicts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Graph Contradiction Sweep Verdicts
-- Item: spDeleteGraphContradictionSweepVerdict
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR GraphContradictionSweepVerdict
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteGraphContradictionSweepVerdict]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteGraphContradictionSweepVerdict];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteGraphContradictionSweepVerdict]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[GraphContradictionSweepVerdict]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteGraphContradictionSweepVerdict] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteGraphContradictionSweepVerdict] FROM [cdp_Developer], [cdp_Integration], [cdp_UI];

/* spDelete Permissions for MJ: Graph Contradiction Sweep Verdicts */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteGraphContradictionSweepVerdict] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteGraphContradictionSweepVerdict] FROM [cdp_Developer], [cdp_Integration], [cdp_UI];

/* spDelete SQL for MJ: AI Prompt Runs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Prompt Runs
-- Item: spDeleteAIPromptRun
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AIPromptRun
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAIPromptRun]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAIPromptRun];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAIPromptRun]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    -- Cascade delete from AIPromptRunMedia using cursor to call spDeleteAIPromptRunMedia
    DECLARE @MJAIPromptRunMedias_PromptRunIDID uniqueidentifier
    DECLARE cascade_delete_MJAIPromptRunMedias_PromptRunID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIPromptRunMedia]
        WHERE [PromptRunID] = @ID
    
    OPEN cascade_delete_MJAIPromptRunMedias_PromptRunID_cursor
    FETCH NEXT FROM cascade_delete_MJAIPromptRunMedias_PromptRunID_cursor INTO @MJAIPromptRunMedias_PromptRunIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIPromptRunMedia] @ID = @MJAIPromptRunMedias_PromptRunIDID
        
        FETCH NEXT FROM cascade_delete_MJAIPromptRunMedias_PromptRunID_cursor INTO @MJAIPromptRunMedias_PromptRunIDID
    END
    
    CLOSE cascade_delete_MJAIPromptRunMedias_PromptRunID_cursor
    DEALLOCATE cascade_delete_MJAIPromptRunMedias_PromptRunID_cursor
    
    -- Cascade update on AIPromptRun using cursor to call spUpdateAIPromptRun
    DECLARE @MJAIPromptRuns_ParentIDID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_PromptID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_ModelID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_VendorID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_AgentID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_ConfigurationID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_RunAt datetimeoffset
    DECLARE @MJAIPromptRuns_ParentID_CompletedAt datetimeoffset
    DECLARE @MJAIPromptRuns_ParentID_ExecutionTimeMS int
    DECLARE @MJAIPromptRuns_ParentID_Messages nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_Result nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_TokensUsed int
    DECLARE @MJAIPromptRuns_ParentID_TokensPrompt int
    DECLARE @MJAIPromptRuns_ParentID_TokensCompletion int
    DECLARE @MJAIPromptRuns_ParentID_TotalCost decimal(19, 8)
    DECLARE @MJAIPromptRuns_ParentID_Success bit
    DECLARE @MJAIPromptRuns_ParentID_ErrorMessage nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_ParentID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_RunType nvarchar(20)
    DECLARE @MJAIPromptRuns_ParentID_ExecutionOrder int
    DECLARE @MJAIPromptRuns_ParentID_Cost decimal(19, 8)
    DECLARE @MJAIPromptRuns_ParentID_CostCurrency nvarchar(10)
    DECLARE @MJAIPromptRuns_ParentID_TokensUsedRollup int
    DECLARE @MJAIPromptRuns_ParentID_TokensPromptRollup int
    DECLARE @MJAIPromptRuns_ParentID_TokensCompletionRollup int
    DECLARE @MJAIPromptRuns_ParentID_Temperature decimal(3, 2)
    DECLARE @MJAIPromptRuns_ParentID_TopP decimal(3, 2)
    DECLARE @MJAIPromptRuns_ParentID_TopK int
    DECLARE @MJAIPromptRuns_ParentID_MinP decimal(3, 2)
    DECLARE @MJAIPromptRuns_ParentID_FrequencyPenalty decimal(3, 2)
    DECLARE @MJAIPromptRuns_ParentID_PresencePenalty decimal(3, 2)
    DECLARE @MJAIPromptRuns_ParentID_Seed int
    DECLARE @MJAIPromptRuns_ParentID_StopSequences nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_ResponseFormat nvarchar(50)
    DECLARE @MJAIPromptRuns_ParentID_LogProbs bit
    DECLARE @MJAIPromptRuns_ParentID_TopLogProbs int
    DECLARE @MJAIPromptRuns_ParentID_DescendantCost decimal(19, 8)
    DECLARE @MJAIPromptRuns_ParentID_ValidationAttemptCount int
    DECLARE @MJAIPromptRuns_ParentID_SuccessfulValidationCount int
    DECLARE @MJAIPromptRuns_ParentID_FinalValidationPassed bit
    DECLARE @MJAIPromptRuns_ParentID_ValidationBehavior nvarchar(50)
    DECLARE @MJAIPromptRuns_ParentID_RetryStrategy nvarchar(50)
    DECLARE @MJAIPromptRuns_ParentID_MaxRetriesConfigured int
    DECLARE @MJAIPromptRuns_ParentID_FinalValidationError nvarchar(500)
    DECLARE @MJAIPromptRuns_ParentID_ValidationErrorCount int
    DECLARE @MJAIPromptRuns_ParentID_CommonValidationError nvarchar(255)
    DECLARE @MJAIPromptRuns_ParentID_FirstAttemptAt datetimeoffset
    DECLARE @MJAIPromptRuns_ParentID_LastAttemptAt datetimeoffset
    DECLARE @MJAIPromptRuns_ParentID_TotalRetryDurationMS int
    DECLARE @MJAIPromptRuns_ParentID_ValidationAttempts nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_ValidationSummary nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_FailoverAttempts int
    DECLARE @MJAIPromptRuns_ParentID_FailoverErrors nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_FailoverDurations nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_OriginalModelID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_OriginalRequestStartTime datetimeoffset
    DECLARE @MJAIPromptRuns_ParentID_TotalFailoverDuration int
    DECLARE @MJAIPromptRuns_ParentID_RerunFromPromptRunID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_ModelSelection nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_Status nvarchar(50)
    DECLARE @MJAIPromptRuns_ParentID_Cancelled bit
    DECLARE @MJAIPromptRuns_ParentID_CancellationReason nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_ModelPowerRank int
    DECLARE @MJAIPromptRuns_ParentID_SelectionStrategy nvarchar(50)
    DECLARE @MJAIPromptRuns_ParentID_CacheHit bit
    DECLARE @MJAIPromptRuns_ParentID_CacheKey nvarchar(500)
    DECLARE @MJAIPromptRuns_ParentID_JudgeID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_JudgeScore float(53)
    DECLARE @MJAIPromptRuns_ParentID_WasSelectedResult bit
    DECLARE @MJAIPromptRuns_ParentID_StreamingEnabled bit
    DECLARE @MJAIPromptRuns_ParentID_FirstTokenTime int
    DECLARE @MJAIPromptRuns_ParentID_ErrorDetails nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_ChildPromptID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_QueueTime int
    DECLARE @MJAIPromptRuns_ParentID_PromptTime int
    DECLARE @MJAIPromptRuns_ParentID_CompletionTime int
    DECLARE @MJAIPromptRuns_ParentID_ModelSpecificResponseDetails nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_EffortLevel int
    DECLARE @MJAIPromptRuns_ParentID_RunName nvarchar(255)
    DECLARE @MJAIPromptRuns_ParentID_Comments nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_TestRunID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_AssistantPrefill nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ParentID_TokensCacheRead int
    DECLARE @MJAIPromptRuns_ParentID_TokensCacheWrite int
    DECLARE @MJAIPromptRuns_ParentID_TokensCacheReadRollup int
    DECLARE @MJAIPromptRuns_ParentID_TokensCacheWriteRollup int
    DECLARE @MJAIPromptRuns_ParentID_InputUnitsUsed decimal(19, 8)
    DECLARE @MJAIPromptRuns_ParentID_OutputUnitsUsed decimal(19, 8)
    DECLARE @MJAIPromptRuns_ParentID_UsageTypeID uniqueidentifier
    DECLARE @MJAIPromptRuns_ParentID_ToolCallingMode nvarchar(25)
    DECLARE @MJAIPromptRuns_ParentID_UserID uniqueidentifier
    DECLARE cascade_update_MJAIPromptRuns_ParentID_cursor CURSOR FOR
        SELECT [ID], [PromptID], [ModelID], [VendorID], [AgentID], [ConfigurationID], [RunAt], [CompletedAt], [ExecutionTimeMS], [Messages], [Result], [TokensUsed], [TokensPrompt], [TokensCompletion], [TotalCost], [Success], [ErrorMessage], [ParentID], [RunType], [ExecutionOrder], [Cost], [CostCurrency], [TokensUsedRollup], [TokensPromptRollup], [TokensCompletionRollup], [Temperature], [TopP], [TopK], [MinP], [FrequencyPenalty], [PresencePenalty], [Seed], [StopSequences], [ResponseFormat], [LogProbs], [TopLogProbs], [DescendantCost], [ValidationAttemptCount], [SuccessfulValidationCount], [FinalValidationPassed], [ValidationBehavior], [RetryStrategy], [MaxRetriesConfigured], [FinalValidationError], [ValidationErrorCount], [CommonValidationError], [FirstAttemptAt], [LastAttemptAt], [TotalRetryDurationMS], [ValidationAttempts], [ValidationSummary], [FailoverAttempts], [FailoverErrors], [FailoverDurations], [OriginalModelID], [OriginalRequestStartTime], [TotalFailoverDuration], [RerunFromPromptRunID], [ModelSelection], [Status], [Cancelled], [CancellationReason], [ModelPowerRank], [SelectionStrategy], [CacheHit], [CacheKey], [JudgeID], [JudgeScore], [WasSelectedResult], [StreamingEnabled], [FirstTokenTime], [ErrorDetails], [ChildPromptID], [QueueTime], [PromptTime], [CompletionTime], [ModelSpecificResponseDetails], [EffortLevel], [RunName], [Comments], [TestRunID], [AssistantPrefill], [TokensCacheRead], [TokensCacheWrite], [TokensCacheReadRollup], [TokensCacheWriteRollup], [InputUnitsUsed], [OutputUnitsUsed], [UsageTypeID], [ToolCallingMode], [UserID]
        FROM [${flyway:defaultSchema}].[AIPromptRun]
        WHERE [ParentID] = @ID

    OPEN cascade_update_MJAIPromptRuns_ParentID_cursor
    FETCH NEXT FROM cascade_update_MJAIPromptRuns_ParentID_cursor INTO @MJAIPromptRuns_ParentIDID, @MJAIPromptRuns_ParentID_PromptID, @MJAIPromptRuns_ParentID_ModelID, @MJAIPromptRuns_ParentID_VendorID, @MJAIPromptRuns_ParentID_AgentID, @MJAIPromptRuns_ParentID_ConfigurationID, @MJAIPromptRuns_ParentID_RunAt, @MJAIPromptRuns_ParentID_CompletedAt, @MJAIPromptRuns_ParentID_ExecutionTimeMS, @MJAIPromptRuns_ParentID_Messages, @MJAIPromptRuns_ParentID_Result, @MJAIPromptRuns_ParentID_TokensUsed, @MJAIPromptRuns_ParentID_TokensPrompt, @MJAIPromptRuns_ParentID_TokensCompletion, @MJAIPromptRuns_ParentID_TotalCost, @MJAIPromptRuns_ParentID_Success, @MJAIPromptRuns_ParentID_ErrorMessage, @MJAIPromptRuns_ParentID_ParentID, @MJAIPromptRuns_ParentID_RunType, @MJAIPromptRuns_ParentID_ExecutionOrder, @MJAIPromptRuns_ParentID_Cost, @MJAIPromptRuns_ParentID_CostCurrency, @MJAIPromptRuns_ParentID_TokensUsedRollup, @MJAIPromptRuns_ParentID_TokensPromptRollup, @MJAIPromptRuns_ParentID_TokensCompletionRollup, @MJAIPromptRuns_ParentID_Temperature, @MJAIPromptRuns_ParentID_TopP, @MJAIPromptRuns_ParentID_TopK, @MJAIPromptRuns_ParentID_MinP, @MJAIPromptRuns_ParentID_FrequencyPenalty, @MJAIPromptRuns_ParentID_PresencePenalty, @MJAIPromptRuns_ParentID_Seed, @MJAIPromptRuns_ParentID_StopSequences, @MJAIPromptRuns_ParentID_ResponseFormat, @MJAIPromptRuns_ParentID_LogProbs, @MJAIPromptRuns_ParentID_TopLogProbs, @MJAIPromptRuns_ParentID_DescendantCost, @MJAIPromptRuns_ParentID_ValidationAttemptCount, @MJAIPromptRuns_ParentID_SuccessfulValidationCount, @MJAIPromptRuns_ParentID_FinalValidationPassed, @MJAIPromptRuns_ParentID_ValidationBehavior, @MJAIPromptRuns_ParentID_RetryStrategy, @MJAIPromptRuns_ParentID_MaxRetriesConfigured, @MJAIPromptRuns_ParentID_FinalValidationError, @MJAIPromptRuns_ParentID_ValidationErrorCount, @MJAIPromptRuns_ParentID_CommonValidationError, @MJAIPromptRuns_ParentID_FirstAttemptAt, @MJAIPromptRuns_ParentID_LastAttemptAt, @MJAIPromptRuns_ParentID_TotalRetryDurationMS, @MJAIPromptRuns_ParentID_ValidationAttempts, @MJAIPromptRuns_ParentID_ValidationSummary, @MJAIPromptRuns_ParentID_FailoverAttempts, @MJAIPromptRuns_ParentID_FailoverErrors, @MJAIPromptRuns_ParentID_FailoverDurations, @MJAIPromptRuns_ParentID_OriginalModelID, @MJAIPromptRuns_ParentID_OriginalRequestStartTime, @MJAIPromptRuns_ParentID_TotalFailoverDuration, @MJAIPromptRuns_ParentID_RerunFromPromptRunID, @MJAIPromptRuns_ParentID_ModelSelection, @MJAIPromptRuns_ParentID_Status, @MJAIPromptRuns_ParentID_Cancelled, @MJAIPromptRuns_ParentID_CancellationReason, @MJAIPromptRuns_ParentID_ModelPowerRank, @MJAIPromptRuns_ParentID_SelectionStrategy, @MJAIPromptRuns_ParentID_CacheHit, @MJAIPromptRuns_ParentID_CacheKey, @MJAIPromptRuns_ParentID_JudgeID, @MJAIPromptRuns_ParentID_JudgeScore, @MJAIPromptRuns_ParentID_WasSelectedResult, @MJAIPromptRuns_ParentID_StreamingEnabled, @MJAIPromptRuns_ParentID_FirstTokenTime, @MJAIPromptRuns_ParentID_ErrorDetails, @MJAIPromptRuns_ParentID_ChildPromptID, @MJAIPromptRuns_ParentID_QueueTime, @MJAIPromptRuns_ParentID_PromptTime, @MJAIPromptRuns_ParentID_CompletionTime, @MJAIPromptRuns_ParentID_ModelSpecificResponseDetails, @MJAIPromptRuns_ParentID_EffortLevel, @MJAIPromptRuns_ParentID_RunName, @MJAIPromptRuns_ParentID_Comments, @MJAIPromptRuns_ParentID_TestRunID, @MJAIPromptRuns_ParentID_AssistantPrefill, @MJAIPromptRuns_ParentID_TokensCacheRead, @MJAIPromptRuns_ParentID_TokensCacheWrite, @MJAIPromptRuns_ParentID_TokensCacheReadRollup, @MJAIPromptRuns_ParentID_TokensCacheWriteRollup, @MJAIPromptRuns_ParentID_InputUnitsUsed, @MJAIPromptRuns_ParentID_OutputUnitsUsed, @MJAIPromptRuns_ParentID_UsageTypeID, @MJAIPromptRuns_ParentID_ToolCallingMode, @MJAIPromptRuns_ParentID_UserID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIPromptRuns_ParentID_ParentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIPromptRun] @ID = @MJAIPromptRuns_ParentIDID, @PromptID = @MJAIPromptRuns_ParentID_PromptID, @ModelID = @MJAIPromptRuns_ParentID_ModelID, @VendorID = @MJAIPromptRuns_ParentID_VendorID, @AgentID = @MJAIPromptRuns_ParentID_AgentID, @ConfigurationID = @MJAIPromptRuns_ParentID_ConfigurationID, @RunAt = @MJAIPromptRuns_ParentID_RunAt, @CompletedAt = @MJAIPromptRuns_ParentID_CompletedAt, @ExecutionTimeMS = @MJAIPromptRuns_ParentID_ExecutionTimeMS, @Messages = @MJAIPromptRuns_ParentID_Messages, @Result = @MJAIPromptRuns_ParentID_Result, @TokensUsed = @MJAIPromptRuns_ParentID_TokensUsed, @TokensPrompt = @MJAIPromptRuns_ParentID_TokensPrompt, @TokensCompletion = @MJAIPromptRuns_ParentID_TokensCompletion, @TotalCost = @MJAIPromptRuns_ParentID_TotalCost, @Success = @MJAIPromptRuns_ParentID_Success, @ErrorMessage = @MJAIPromptRuns_ParentID_ErrorMessage, @ParentID_Clear = 1, @ParentID = @MJAIPromptRuns_ParentID_ParentID, @RunType = @MJAIPromptRuns_ParentID_RunType, @ExecutionOrder = @MJAIPromptRuns_ParentID_ExecutionOrder, @Cost = @MJAIPromptRuns_ParentID_Cost, @CostCurrency = @MJAIPromptRuns_ParentID_CostCurrency, @TokensUsedRollup = @MJAIPromptRuns_ParentID_TokensUsedRollup, @TokensPromptRollup = @MJAIPromptRuns_ParentID_TokensPromptRollup, @TokensCompletionRollup = @MJAIPromptRuns_ParentID_TokensCompletionRollup, @Temperature = @MJAIPromptRuns_ParentID_Temperature, @TopP = @MJAIPromptRuns_ParentID_TopP, @TopK = @MJAIPromptRuns_ParentID_TopK, @MinP = @MJAIPromptRuns_ParentID_MinP, @FrequencyPenalty = @MJAIPromptRuns_ParentID_FrequencyPenalty, @PresencePenalty = @MJAIPromptRuns_ParentID_PresencePenalty, @Seed = @MJAIPromptRuns_ParentID_Seed, @StopSequences = @MJAIPromptRuns_ParentID_StopSequences, @ResponseFormat = @MJAIPromptRuns_ParentID_ResponseFormat, @LogProbs = @MJAIPromptRuns_ParentID_LogProbs, @TopLogProbs = @MJAIPromptRuns_ParentID_TopLogProbs, @DescendantCost = @MJAIPromptRuns_ParentID_DescendantCost, @ValidationAttemptCount = @MJAIPromptRuns_ParentID_ValidationAttemptCount, @SuccessfulValidationCount = @MJAIPromptRuns_ParentID_SuccessfulValidationCount, @FinalValidationPassed = @MJAIPromptRuns_ParentID_FinalValidationPassed, @ValidationBehavior = @MJAIPromptRuns_ParentID_ValidationBehavior, @RetryStrategy = @MJAIPromptRuns_ParentID_RetryStrategy, @MaxRetriesConfigured = @MJAIPromptRuns_ParentID_MaxRetriesConfigured, @FinalValidationError = @MJAIPromptRuns_ParentID_FinalValidationError, @ValidationErrorCount = @MJAIPromptRuns_ParentID_ValidationErrorCount, @CommonValidationError = @MJAIPromptRuns_ParentID_CommonValidationError, @FirstAttemptAt = @MJAIPromptRuns_ParentID_FirstAttemptAt, @LastAttemptAt = @MJAIPromptRuns_ParentID_LastAttemptAt, @TotalRetryDurationMS = @MJAIPromptRuns_ParentID_TotalRetryDurationMS, @ValidationAttempts = @MJAIPromptRuns_ParentID_ValidationAttempts, @ValidationSummary = @MJAIPromptRuns_ParentID_ValidationSummary, @FailoverAttempts = @MJAIPromptRuns_ParentID_FailoverAttempts, @FailoverErrors = @MJAIPromptRuns_ParentID_FailoverErrors, @FailoverDurations = @MJAIPromptRuns_ParentID_FailoverDurations, @OriginalModelID = @MJAIPromptRuns_ParentID_OriginalModelID, @OriginalRequestStartTime = @MJAIPromptRuns_ParentID_OriginalRequestStartTime, @TotalFailoverDuration = @MJAIPromptRuns_ParentID_TotalFailoverDuration, @RerunFromPromptRunID = @MJAIPromptRuns_ParentID_RerunFromPromptRunID, @ModelSelection = @MJAIPromptRuns_ParentID_ModelSelection, @Status = @MJAIPromptRuns_ParentID_Status, @Cancelled = @MJAIPromptRuns_ParentID_Cancelled, @CancellationReason = @MJAIPromptRuns_ParentID_CancellationReason, @ModelPowerRank = @MJAIPromptRuns_ParentID_ModelPowerRank, @SelectionStrategy = @MJAIPromptRuns_ParentID_SelectionStrategy, @CacheHit = @MJAIPromptRuns_ParentID_CacheHit, @CacheKey = @MJAIPromptRuns_ParentID_CacheKey, @JudgeID = @MJAIPromptRuns_ParentID_JudgeID, @JudgeScore = @MJAIPromptRuns_ParentID_JudgeScore, @WasSelectedResult = @MJAIPromptRuns_ParentID_WasSelectedResult, @StreamingEnabled = @MJAIPromptRuns_ParentID_StreamingEnabled, @FirstTokenTime = @MJAIPromptRuns_ParentID_FirstTokenTime, @ErrorDetails = @MJAIPromptRuns_ParentID_ErrorDetails, @ChildPromptID = @MJAIPromptRuns_ParentID_ChildPromptID, @QueueTime = @MJAIPromptRuns_ParentID_QueueTime, @PromptTime = @MJAIPromptRuns_ParentID_PromptTime, @CompletionTime = @MJAIPromptRuns_ParentID_CompletionTime, @ModelSpecificResponseDetails = @MJAIPromptRuns_ParentID_ModelSpecificResponseDetails, @EffortLevel = @MJAIPromptRuns_ParentID_EffortLevel, @RunName = @MJAIPromptRuns_ParentID_RunName, @Comments = @MJAIPromptRuns_ParentID_Comments, @TestRunID = @MJAIPromptRuns_ParentID_TestRunID, @AssistantPrefill = @MJAIPromptRuns_ParentID_AssistantPrefill, @TokensCacheRead = @MJAIPromptRuns_ParentID_TokensCacheRead, @TokensCacheWrite = @MJAIPromptRuns_ParentID_TokensCacheWrite, @TokensCacheReadRollup = @MJAIPromptRuns_ParentID_TokensCacheReadRollup, @TokensCacheWriteRollup = @MJAIPromptRuns_ParentID_TokensCacheWriteRollup, @InputUnitsUsed = @MJAIPromptRuns_ParentID_InputUnitsUsed, @OutputUnitsUsed = @MJAIPromptRuns_ParentID_OutputUnitsUsed, @UsageTypeID = @MJAIPromptRuns_ParentID_UsageTypeID, @ToolCallingMode = @MJAIPromptRuns_ParentID_ToolCallingMode, @UserID = @MJAIPromptRuns_ParentID_UserID

        FETCH NEXT FROM cascade_update_MJAIPromptRuns_ParentID_cursor INTO @MJAIPromptRuns_ParentIDID, @MJAIPromptRuns_ParentID_PromptID, @MJAIPromptRuns_ParentID_ModelID, @MJAIPromptRuns_ParentID_VendorID, @MJAIPromptRuns_ParentID_AgentID, @MJAIPromptRuns_ParentID_ConfigurationID, @MJAIPromptRuns_ParentID_RunAt, @MJAIPromptRuns_ParentID_CompletedAt, @MJAIPromptRuns_ParentID_ExecutionTimeMS, @MJAIPromptRuns_ParentID_Messages, @MJAIPromptRuns_ParentID_Result, @MJAIPromptRuns_ParentID_TokensUsed, @MJAIPromptRuns_ParentID_TokensPrompt, @MJAIPromptRuns_ParentID_TokensCompletion, @MJAIPromptRuns_ParentID_TotalCost, @MJAIPromptRuns_ParentID_Success, @MJAIPromptRuns_ParentID_ErrorMessage, @MJAIPromptRuns_ParentID_ParentID, @MJAIPromptRuns_ParentID_RunType, @MJAIPromptRuns_ParentID_ExecutionOrder, @MJAIPromptRuns_ParentID_Cost, @MJAIPromptRuns_ParentID_CostCurrency, @MJAIPromptRuns_ParentID_TokensUsedRollup, @MJAIPromptRuns_ParentID_TokensPromptRollup, @MJAIPromptRuns_ParentID_TokensCompletionRollup, @MJAIPromptRuns_ParentID_Temperature, @MJAIPromptRuns_ParentID_TopP, @MJAIPromptRuns_ParentID_TopK, @MJAIPromptRuns_ParentID_MinP, @MJAIPromptRuns_ParentID_FrequencyPenalty, @MJAIPromptRuns_ParentID_PresencePenalty, @MJAIPromptRuns_ParentID_Seed, @MJAIPromptRuns_ParentID_StopSequences, @MJAIPromptRuns_ParentID_ResponseFormat, @MJAIPromptRuns_ParentID_LogProbs, @MJAIPromptRuns_ParentID_TopLogProbs, @MJAIPromptRuns_ParentID_DescendantCost, @MJAIPromptRuns_ParentID_ValidationAttemptCount, @MJAIPromptRuns_ParentID_SuccessfulValidationCount, @MJAIPromptRuns_ParentID_FinalValidationPassed, @MJAIPromptRuns_ParentID_ValidationBehavior, @MJAIPromptRuns_ParentID_RetryStrategy, @MJAIPromptRuns_ParentID_MaxRetriesConfigured, @MJAIPromptRuns_ParentID_FinalValidationError, @MJAIPromptRuns_ParentID_ValidationErrorCount, @MJAIPromptRuns_ParentID_CommonValidationError, @MJAIPromptRuns_ParentID_FirstAttemptAt, @MJAIPromptRuns_ParentID_LastAttemptAt, @MJAIPromptRuns_ParentID_TotalRetryDurationMS, @MJAIPromptRuns_ParentID_ValidationAttempts, @MJAIPromptRuns_ParentID_ValidationSummary, @MJAIPromptRuns_ParentID_FailoverAttempts, @MJAIPromptRuns_ParentID_FailoverErrors, @MJAIPromptRuns_ParentID_FailoverDurations, @MJAIPromptRuns_ParentID_OriginalModelID, @MJAIPromptRuns_ParentID_OriginalRequestStartTime, @MJAIPromptRuns_ParentID_TotalFailoverDuration, @MJAIPromptRuns_ParentID_RerunFromPromptRunID, @MJAIPromptRuns_ParentID_ModelSelection, @MJAIPromptRuns_ParentID_Status, @MJAIPromptRuns_ParentID_Cancelled, @MJAIPromptRuns_ParentID_CancellationReason, @MJAIPromptRuns_ParentID_ModelPowerRank, @MJAIPromptRuns_ParentID_SelectionStrategy, @MJAIPromptRuns_ParentID_CacheHit, @MJAIPromptRuns_ParentID_CacheKey, @MJAIPromptRuns_ParentID_JudgeID, @MJAIPromptRuns_ParentID_JudgeScore, @MJAIPromptRuns_ParentID_WasSelectedResult, @MJAIPromptRuns_ParentID_StreamingEnabled, @MJAIPromptRuns_ParentID_FirstTokenTime, @MJAIPromptRuns_ParentID_ErrorDetails, @MJAIPromptRuns_ParentID_ChildPromptID, @MJAIPromptRuns_ParentID_QueueTime, @MJAIPromptRuns_ParentID_PromptTime, @MJAIPromptRuns_ParentID_CompletionTime, @MJAIPromptRuns_ParentID_ModelSpecificResponseDetails, @MJAIPromptRuns_ParentID_EffortLevel, @MJAIPromptRuns_ParentID_RunName, @MJAIPromptRuns_ParentID_Comments, @MJAIPromptRuns_ParentID_TestRunID, @MJAIPromptRuns_ParentID_AssistantPrefill, @MJAIPromptRuns_ParentID_TokensCacheRead, @MJAIPromptRuns_ParentID_TokensCacheWrite, @MJAIPromptRuns_ParentID_TokensCacheReadRollup, @MJAIPromptRuns_ParentID_TokensCacheWriteRollup, @MJAIPromptRuns_ParentID_InputUnitsUsed, @MJAIPromptRuns_ParentID_OutputUnitsUsed, @MJAIPromptRuns_ParentID_UsageTypeID, @MJAIPromptRuns_ParentID_ToolCallingMode, @MJAIPromptRuns_ParentID_UserID
    END

    CLOSE cascade_update_MJAIPromptRuns_ParentID_cursor
    DEALLOCATE cascade_update_MJAIPromptRuns_ParentID_cursor
    
    -- Cascade update on AIPromptRun using cursor to call spUpdateAIPromptRun
    DECLARE @MJAIPromptRuns_RerunFromPromptRunIDID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_PromptID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ModelID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_VendorID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_AgentID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ConfigurationID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_RunAt datetimeoffset
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_CompletedAt datetimeoffset
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ExecutionTimeMS int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_Messages nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_Result nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensUsed int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensPrompt int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensCompletion int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TotalCost decimal(19, 8)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_Success bit
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ErrorMessage nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ParentID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_RunType nvarchar(20)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ExecutionOrder int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_Cost decimal(19, 8)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_CostCurrency nvarchar(10)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensUsedRollup int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensPromptRollup int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensCompletionRollup int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_Temperature decimal(3, 2)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TopP decimal(3, 2)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TopK int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_MinP decimal(3, 2)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_FrequencyPenalty decimal(3, 2)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_PresencePenalty decimal(3, 2)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_Seed int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_StopSequences nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ResponseFormat nvarchar(50)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_LogProbs bit
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TopLogProbs int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_DescendantCost decimal(19, 8)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ValidationAttemptCount int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_SuccessfulValidationCount int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_FinalValidationPassed bit
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ValidationBehavior nvarchar(50)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_RetryStrategy nvarchar(50)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_MaxRetriesConfigured int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_FinalValidationError nvarchar(500)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ValidationErrorCount int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_CommonValidationError nvarchar(255)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_FirstAttemptAt datetimeoffset
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_LastAttemptAt datetimeoffset
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TotalRetryDurationMS int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ValidationAttempts nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ValidationSummary nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_FailoverAttempts int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_FailoverErrors nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_FailoverDurations nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_OriginalModelID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_OriginalRequestStartTime datetimeoffset
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TotalFailoverDuration int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_RerunFromPromptRunID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ModelSelection nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_Status nvarchar(50)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_Cancelled bit
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_CancellationReason nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ModelPowerRank int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_SelectionStrategy nvarchar(50)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_CacheHit bit
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_CacheKey nvarchar(500)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_JudgeID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_JudgeScore float(53)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_WasSelectedResult bit
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_StreamingEnabled bit
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_FirstTokenTime int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ErrorDetails nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ChildPromptID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_QueueTime int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_PromptTime int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_CompletionTime int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ModelSpecificResponseDetails nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_EffortLevel int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_RunName nvarchar(255)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_Comments nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TestRunID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_AssistantPrefill nvarchar(MAX)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheRead int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheWrite int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheReadRollup int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheWriteRollup int
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_InputUnitsUsed decimal(19, 8)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_OutputUnitsUsed decimal(19, 8)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_UsageTypeID uniqueidentifier
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_ToolCallingMode nvarchar(25)
    DECLARE @MJAIPromptRuns_RerunFromPromptRunID_UserID uniqueidentifier
    DECLARE cascade_update_MJAIPromptRuns_RerunFromPromptRunID_cursor CURSOR FOR
        SELECT [ID], [PromptID], [ModelID], [VendorID], [AgentID], [ConfigurationID], [RunAt], [CompletedAt], [ExecutionTimeMS], [Messages], [Result], [TokensUsed], [TokensPrompt], [TokensCompletion], [TotalCost], [Success], [ErrorMessage], [ParentID], [RunType], [ExecutionOrder], [Cost], [CostCurrency], [TokensUsedRollup], [TokensPromptRollup], [TokensCompletionRollup], [Temperature], [TopP], [TopK], [MinP], [FrequencyPenalty], [PresencePenalty], [Seed], [StopSequences], [ResponseFormat], [LogProbs], [TopLogProbs], [DescendantCost], [ValidationAttemptCount], [SuccessfulValidationCount], [FinalValidationPassed], [ValidationBehavior], [RetryStrategy], [MaxRetriesConfigured], [FinalValidationError], [ValidationErrorCount], [CommonValidationError], [FirstAttemptAt], [LastAttemptAt], [TotalRetryDurationMS], [ValidationAttempts], [ValidationSummary], [FailoverAttempts], [FailoverErrors], [FailoverDurations], [OriginalModelID], [OriginalRequestStartTime], [TotalFailoverDuration], [RerunFromPromptRunID], [ModelSelection], [Status], [Cancelled], [CancellationReason], [ModelPowerRank], [SelectionStrategy], [CacheHit], [CacheKey], [JudgeID], [JudgeScore], [WasSelectedResult], [StreamingEnabled], [FirstTokenTime], [ErrorDetails], [ChildPromptID], [QueueTime], [PromptTime], [CompletionTime], [ModelSpecificResponseDetails], [EffortLevel], [RunName], [Comments], [TestRunID], [AssistantPrefill], [TokensCacheRead], [TokensCacheWrite], [TokensCacheReadRollup], [TokensCacheWriteRollup], [InputUnitsUsed], [OutputUnitsUsed], [UsageTypeID], [ToolCallingMode], [UserID]
        FROM [${flyway:defaultSchema}].[AIPromptRun]
        WHERE [RerunFromPromptRunID] = @ID

    OPEN cascade_update_MJAIPromptRuns_RerunFromPromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIPromptRuns_RerunFromPromptRunID_cursor INTO @MJAIPromptRuns_RerunFromPromptRunIDID, @MJAIPromptRuns_RerunFromPromptRunID_PromptID, @MJAIPromptRuns_RerunFromPromptRunID_ModelID, @MJAIPromptRuns_RerunFromPromptRunID_VendorID, @MJAIPromptRuns_RerunFromPromptRunID_AgentID, @MJAIPromptRuns_RerunFromPromptRunID_ConfigurationID, @MJAIPromptRuns_RerunFromPromptRunID_RunAt, @MJAIPromptRuns_RerunFromPromptRunID_CompletedAt, @MJAIPromptRuns_RerunFromPromptRunID_ExecutionTimeMS, @MJAIPromptRuns_RerunFromPromptRunID_Messages, @MJAIPromptRuns_RerunFromPromptRunID_Result, @MJAIPromptRuns_RerunFromPromptRunID_TokensUsed, @MJAIPromptRuns_RerunFromPromptRunID_TokensPrompt, @MJAIPromptRuns_RerunFromPromptRunID_TokensCompletion, @MJAIPromptRuns_RerunFromPromptRunID_TotalCost, @MJAIPromptRuns_RerunFromPromptRunID_Success, @MJAIPromptRuns_RerunFromPromptRunID_ErrorMessage, @MJAIPromptRuns_RerunFromPromptRunID_ParentID, @MJAIPromptRuns_RerunFromPromptRunID_RunType, @MJAIPromptRuns_RerunFromPromptRunID_ExecutionOrder, @MJAIPromptRuns_RerunFromPromptRunID_Cost, @MJAIPromptRuns_RerunFromPromptRunID_CostCurrency, @MJAIPromptRuns_RerunFromPromptRunID_TokensUsedRollup, @MJAIPromptRuns_RerunFromPromptRunID_TokensPromptRollup, @MJAIPromptRuns_RerunFromPromptRunID_TokensCompletionRollup, @MJAIPromptRuns_RerunFromPromptRunID_Temperature, @MJAIPromptRuns_RerunFromPromptRunID_TopP, @MJAIPromptRuns_RerunFromPromptRunID_TopK, @MJAIPromptRuns_RerunFromPromptRunID_MinP, @MJAIPromptRuns_RerunFromPromptRunID_FrequencyPenalty, @MJAIPromptRuns_RerunFromPromptRunID_PresencePenalty, @MJAIPromptRuns_RerunFromPromptRunID_Seed, @MJAIPromptRuns_RerunFromPromptRunID_StopSequences, @MJAIPromptRuns_RerunFromPromptRunID_ResponseFormat, @MJAIPromptRuns_RerunFromPromptRunID_LogProbs, @MJAIPromptRuns_RerunFromPromptRunID_TopLogProbs, @MJAIPromptRuns_RerunFromPromptRunID_DescendantCost, @MJAIPromptRuns_RerunFromPromptRunID_ValidationAttemptCount, @MJAIPromptRuns_RerunFromPromptRunID_SuccessfulValidationCount, @MJAIPromptRuns_RerunFromPromptRunID_FinalValidationPassed, @MJAIPromptRuns_RerunFromPromptRunID_ValidationBehavior, @MJAIPromptRuns_RerunFromPromptRunID_RetryStrategy, @MJAIPromptRuns_RerunFromPromptRunID_MaxRetriesConfigured, @MJAIPromptRuns_RerunFromPromptRunID_FinalValidationError, @MJAIPromptRuns_RerunFromPromptRunID_ValidationErrorCount, @MJAIPromptRuns_RerunFromPromptRunID_CommonValidationError, @MJAIPromptRuns_RerunFromPromptRunID_FirstAttemptAt, @MJAIPromptRuns_RerunFromPromptRunID_LastAttemptAt, @MJAIPromptRuns_RerunFromPromptRunID_TotalRetryDurationMS, @MJAIPromptRuns_RerunFromPromptRunID_ValidationAttempts, @MJAIPromptRuns_RerunFromPromptRunID_ValidationSummary, @MJAIPromptRuns_RerunFromPromptRunID_FailoverAttempts, @MJAIPromptRuns_RerunFromPromptRunID_FailoverErrors, @MJAIPromptRuns_RerunFromPromptRunID_FailoverDurations, @MJAIPromptRuns_RerunFromPromptRunID_OriginalModelID, @MJAIPromptRuns_RerunFromPromptRunID_OriginalRequestStartTime, @MJAIPromptRuns_RerunFromPromptRunID_TotalFailoverDuration, @MJAIPromptRuns_RerunFromPromptRunID_RerunFromPromptRunID, @MJAIPromptRuns_RerunFromPromptRunID_ModelSelection, @MJAIPromptRuns_RerunFromPromptRunID_Status, @MJAIPromptRuns_RerunFromPromptRunID_Cancelled, @MJAIPromptRuns_RerunFromPromptRunID_CancellationReason, @MJAIPromptRuns_RerunFromPromptRunID_ModelPowerRank, @MJAIPromptRuns_RerunFromPromptRunID_SelectionStrategy, @MJAIPromptRuns_RerunFromPromptRunID_CacheHit, @MJAIPromptRuns_RerunFromPromptRunID_CacheKey, @MJAIPromptRuns_RerunFromPromptRunID_JudgeID, @MJAIPromptRuns_RerunFromPromptRunID_JudgeScore, @MJAIPromptRuns_RerunFromPromptRunID_WasSelectedResult, @MJAIPromptRuns_RerunFromPromptRunID_StreamingEnabled, @MJAIPromptRuns_RerunFromPromptRunID_FirstTokenTime, @MJAIPromptRuns_RerunFromPromptRunID_ErrorDetails, @MJAIPromptRuns_RerunFromPromptRunID_ChildPromptID, @MJAIPromptRuns_RerunFromPromptRunID_QueueTime, @MJAIPromptRuns_RerunFromPromptRunID_PromptTime, @MJAIPromptRuns_RerunFromPromptRunID_CompletionTime, @MJAIPromptRuns_RerunFromPromptRunID_ModelSpecificResponseDetails, @MJAIPromptRuns_RerunFromPromptRunID_EffortLevel, @MJAIPromptRuns_RerunFromPromptRunID_RunName, @MJAIPromptRuns_RerunFromPromptRunID_Comments, @MJAIPromptRuns_RerunFromPromptRunID_TestRunID, @MJAIPromptRuns_RerunFromPromptRunID_AssistantPrefill, @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheRead, @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheWrite, @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheReadRollup, @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheWriteRollup, @MJAIPromptRuns_RerunFromPromptRunID_InputUnitsUsed, @MJAIPromptRuns_RerunFromPromptRunID_OutputUnitsUsed, @MJAIPromptRuns_RerunFromPromptRunID_UsageTypeID, @MJAIPromptRuns_RerunFromPromptRunID_ToolCallingMode, @MJAIPromptRuns_RerunFromPromptRunID_UserID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIPromptRuns_RerunFromPromptRunID_RerunFromPromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIPromptRun] @ID = @MJAIPromptRuns_RerunFromPromptRunIDID, @PromptID = @MJAIPromptRuns_RerunFromPromptRunID_PromptID, @ModelID = @MJAIPromptRuns_RerunFromPromptRunID_ModelID, @VendorID = @MJAIPromptRuns_RerunFromPromptRunID_VendorID, @AgentID = @MJAIPromptRuns_RerunFromPromptRunID_AgentID, @ConfigurationID = @MJAIPromptRuns_RerunFromPromptRunID_ConfigurationID, @RunAt = @MJAIPromptRuns_RerunFromPromptRunID_RunAt, @CompletedAt = @MJAIPromptRuns_RerunFromPromptRunID_CompletedAt, @ExecutionTimeMS = @MJAIPromptRuns_RerunFromPromptRunID_ExecutionTimeMS, @Messages = @MJAIPromptRuns_RerunFromPromptRunID_Messages, @Result = @MJAIPromptRuns_RerunFromPromptRunID_Result, @TokensUsed = @MJAIPromptRuns_RerunFromPromptRunID_TokensUsed, @TokensPrompt = @MJAIPromptRuns_RerunFromPromptRunID_TokensPrompt, @TokensCompletion = @MJAIPromptRuns_RerunFromPromptRunID_TokensCompletion, @TotalCost = @MJAIPromptRuns_RerunFromPromptRunID_TotalCost, @Success = @MJAIPromptRuns_RerunFromPromptRunID_Success, @ErrorMessage = @MJAIPromptRuns_RerunFromPromptRunID_ErrorMessage, @ParentID = @MJAIPromptRuns_RerunFromPromptRunID_ParentID, @RunType = @MJAIPromptRuns_RerunFromPromptRunID_RunType, @ExecutionOrder = @MJAIPromptRuns_RerunFromPromptRunID_ExecutionOrder, @Cost = @MJAIPromptRuns_RerunFromPromptRunID_Cost, @CostCurrency = @MJAIPromptRuns_RerunFromPromptRunID_CostCurrency, @TokensUsedRollup = @MJAIPromptRuns_RerunFromPromptRunID_TokensUsedRollup, @TokensPromptRollup = @MJAIPromptRuns_RerunFromPromptRunID_TokensPromptRollup, @TokensCompletionRollup = @MJAIPromptRuns_RerunFromPromptRunID_TokensCompletionRollup, @Temperature = @MJAIPromptRuns_RerunFromPromptRunID_Temperature, @TopP = @MJAIPromptRuns_RerunFromPromptRunID_TopP, @TopK = @MJAIPromptRuns_RerunFromPromptRunID_TopK, @MinP = @MJAIPromptRuns_RerunFromPromptRunID_MinP, @FrequencyPenalty = @MJAIPromptRuns_RerunFromPromptRunID_FrequencyPenalty, @PresencePenalty = @MJAIPromptRuns_RerunFromPromptRunID_PresencePenalty, @Seed = @MJAIPromptRuns_RerunFromPromptRunID_Seed, @StopSequences = @MJAIPromptRuns_RerunFromPromptRunID_StopSequences, @ResponseFormat = @MJAIPromptRuns_RerunFromPromptRunID_ResponseFormat, @LogProbs = @MJAIPromptRuns_RerunFromPromptRunID_LogProbs, @TopLogProbs = @MJAIPromptRuns_RerunFromPromptRunID_TopLogProbs, @DescendantCost = @MJAIPromptRuns_RerunFromPromptRunID_DescendantCost, @ValidationAttemptCount = @MJAIPromptRuns_RerunFromPromptRunID_ValidationAttemptCount, @SuccessfulValidationCount = @MJAIPromptRuns_RerunFromPromptRunID_SuccessfulValidationCount, @FinalValidationPassed = @MJAIPromptRuns_RerunFromPromptRunID_FinalValidationPassed, @ValidationBehavior = @MJAIPromptRuns_RerunFromPromptRunID_ValidationBehavior, @RetryStrategy = @MJAIPromptRuns_RerunFromPromptRunID_RetryStrategy, @MaxRetriesConfigured = @MJAIPromptRuns_RerunFromPromptRunID_MaxRetriesConfigured, @FinalValidationError = @MJAIPromptRuns_RerunFromPromptRunID_FinalValidationError, @ValidationErrorCount = @MJAIPromptRuns_RerunFromPromptRunID_ValidationErrorCount, @CommonValidationError = @MJAIPromptRuns_RerunFromPromptRunID_CommonValidationError, @FirstAttemptAt = @MJAIPromptRuns_RerunFromPromptRunID_FirstAttemptAt, @LastAttemptAt = @MJAIPromptRuns_RerunFromPromptRunID_LastAttemptAt, @TotalRetryDurationMS = @MJAIPromptRuns_RerunFromPromptRunID_TotalRetryDurationMS, @ValidationAttempts = @MJAIPromptRuns_RerunFromPromptRunID_ValidationAttempts, @ValidationSummary = @MJAIPromptRuns_RerunFromPromptRunID_ValidationSummary, @FailoverAttempts = @MJAIPromptRuns_RerunFromPromptRunID_FailoverAttempts, @FailoverErrors = @MJAIPromptRuns_RerunFromPromptRunID_FailoverErrors, @FailoverDurations = @MJAIPromptRuns_RerunFromPromptRunID_FailoverDurations, @OriginalModelID = @MJAIPromptRuns_RerunFromPromptRunID_OriginalModelID, @OriginalRequestStartTime = @MJAIPromptRuns_RerunFromPromptRunID_OriginalRequestStartTime, @TotalFailoverDuration = @MJAIPromptRuns_RerunFromPromptRunID_TotalFailoverDuration, @RerunFromPromptRunID_Clear = 1, @RerunFromPromptRunID = @MJAIPromptRuns_RerunFromPromptRunID_RerunFromPromptRunID, @ModelSelection = @MJAIPromptRuns_RerunFromPromptRunID_ModelSelection, @Status = @MJAIPromptRuns_RerunFromPromptRunID_Status, @Cancelled = @MJAIPromptRuns_RerunFromPromptRunID_Cancelled, @CancellationReason = @MJAIPromptRuns_RerunFromPromptRunID_CancellationReason, @ModelPowerRank = @MJAIPromptRuns_RerunFromPromptRunID_ModelPowerRank, @SelectionStrategy = @MJAIPromptRuns_RerunFromPromptRunID_SelectionStrategy, @CacheHit = @MJAIPromptRuns_RerunFromPromptRunID_CacheHit, @CacheKey = @MJAIPromptRuns_RerunFromPromptRunID_CacheKey, @JudgeID = @MJAIPromptRuns_RerunFromPromptRunID_JudgeID, @JudgeScore = @MJAIPromptRuns_RerunFromPromptRunID_JudgeScore, @WasSelectedResult = @MJAIPromptRuns_RerunFromPromptRunID_WasSelectedResult, @StreamingEnabled = @MJAIPromptRuns_RerunFromPromptRunID_StreamingEnabled, @FirstTokenTime = @MJAIPromptRuns_RerunFromPromptRunID_FirstTokenTime, @ErrorDetails = @MJAIPromptRuns_RerunFromPromptRunID_ErrorDetails, @ChildPromptID = @MJAIPromptRuns_RerunFromPromptRunID_ChildPromptID, @QueueTime = @MJAIPromptRuns_RerunFromPromptRunID_QueueTime, @PromptTime = @MJAIPromptRuns_RerunFromPromptRunID_PromptTime, @CompletionTime = @MJAIPromptRuns_RerunFromPromptRunID_CompletionTime, @ModelSpecificResponseDetails = @MJAIPromptRuns_RerunFromPromptRunID_ModelSpecificResponseDetails, @EffortLevel = @MJAIPromptRuns_RerunFromPromptRunID_EffortLevel, @RunName = @MJAIPromptRuns_RerunFromPromptRunID_RunName, @Comments = @MJAIPromptRuns_RerunFromPromptRunID_Comments, @TestRunID = @MJAIPromptRuns_RerunFromPromptRunID_TestRunID, @AssistantPrefill = @MJAIPromptRuns_RerunFromPromptRunID_AssistantPrefill, @TokensCacheRead = @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheRead, @TokensCacheWrite = @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheWrite, @TokensCacheReadRollup = @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheReadRollup, @TokensCacheWriteRollup = @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheWriteRollup, @InputUnitsUsed = @MJAIPromptRuns_RerunFromPromptRunID_InputUnitsUsed, @OutputUnitsUsed = @MJAIPromptRuns_RerunFromPromptRunID_OutputUnitsUsed, @UsageTypeID = @MJAIPromptRuns_RerunFromPromptRunID_UsageTypeID, @ToolCallingMode = @MJAIPromptRuns_RerunFromPromptRunID_ToolCallingMode, @UserID = @MJAIPromptRuns_RerunFromPromptRunID_UserID

        FETCH NEXT FROM cascade_update_MJAIPromptRuns_RerunFromPromptRunID_cursor INTO @MJAIPromptRuns_RerunFromPromptRunIDID, @MJAIPromptRuns_RerunFromPromptRunID_PromptID, @MJAIPromptRuns_RerunFromPromptRunID_ModelID, @MJAIPromptRuns_RerunFromPromptRunID_VendorID, @MJAIPromptRuns_RerunFromPromptRunID_AgentID, @MJAIPromptRuns_RerunFromPromptRunID_ConfigurationID, @MJAIPromptRuns_RerunFromPromptRunID_RunAt, @MJAIPromptRuns_RerunFromPromptRunID_CompletedAt, @MJAIPromptRuns_RerunFromPromptRunID_ExecutionTimeMS, @MJAIPromptRuns_RerunFromPromptRunID_Messages, @MJAIPromptRuns_RerunFromPromptRunID_Result, @MJAIPromptRuns_RerunFromPromptRunID_TokensUsed, @MJAIPromptRuns_RerunFromPromptRunID_TokensPrompt, @MJAIPromptRuns_RerunFromPromptRunID_TokensCompletion, @MJAIPromptRuns_RerunFromPromptRunID_TotalCost, @MJAIPromptRuns_RerunFromPromptRunID_Success, @MJAIPromptRuns_RerunFromPromptRunID_ErrorMessage, @MJAIPromptRuns_RerunFromPromptRunID_ParentID, @MJAIPromptRuns_RerunFromPromptRunID_RunType, @MJAIPromptRuns_RerunFromPromptRunID_ExecutionOrder, @MJAIPromptRuns_RerunFromPromptRunID_Cost, @MJAIPromptRuns_RerunFromPromptRunID_CostCurrency, @MJAIPromptRuns_RerunFromPromptRunID_TokensUsedRollup, @MJAIPromptRuns_RerunFromPromptRunID_TokensPromptRollup, @MJAIPromptRuns_RerunFromPromptRunID_TokensCompletionRollup, @MJAIPromptRuns_RerunFromPromptRunID_Temperature, @MJAIPromptRuns_RerunFromPromptRunID_TopP, @MJAIPromptRuns_RerunFromPromptRunID_TopK, @MJAIPromptRuns_RerunFromPromptRunID_MinP, @MJAIPromptRuns_RerunFromPromptRunID_FrequencyPenalty, @MJAIPromptRuns_RerunFromPromptRunID_PresencePenalty, @MJAIPromptRuns_RerunFromPromptRunID_Seed, @MJAIPromptRuns_RerunFromPromptRunID_StopSequences, @MJAIPromptRuns_RerunFromPromptRunID_ResponseFormat, @MJAIPromptRuns_RerunFromPromptRunID_LogProbs, @MJAIPromptRuns_RerunFromPromptRunID_TopLogProbs, @MJAIPromptRuns_RerunFromPromptRunID_DescendantCost, @MJAIPromptRuns_RerunFromPromptRunID_ValidationAttemptCount, @MJAIPromptRuns_RerunFromPromptRunID_SuccessfulValidationCount, @MJAIPromptRuns_RerunFromPromptRunID_FinalValidationPassed, @MJAIPromptRuns_RerunFromPromptRunID_ValidationBehavior, @MJAIPromptRuns_RerunFromPromptRunID_RetryStrategy, @MJAIPromptRuns_RerunFromPromptRunID_MaxRetriesConfigured, @MJAIPromptRuns_RerunFromPromptRunID_FinalValidationError, @MJAIPromptRuns_RerunFromPromptRunID_ValidationErrorCount, @MJAIPromptRuns_RerunFromPromptRunID_CommonValidationError, @MJAIPromptRuns_RerunFromPromptRunID_FirstAttemptAt, @MJAIPromptRuns_RerunFromPromptRunID_LastAttemptAt, @MJAIPromptRuns_RerunFromPromptRunID_TotalRetryDurationMS, @MJAIPromptRuns_RerunFromPromptRunID_ValidationAttempts, @MJAIPromptRuns_RerunFromPromptRunID_ValidationSummary, @MJAIPromptRuns_RerunFromPromptRunID_FailoverAttempts, @MJAIPromptRuns_RerunFromPromptRunID_FailoverErrors, @MJAIPromptRuns_RerunFromPromptRunID_FailoverDurations, @MJAIPromptRuns_RerunFromPromptRunID_OriginalModelID, @MJAIPromptRuns_RerunFromPromptRunID_OriginalRequestStartTime, @MJAIPromptRuns_RerunFromPromptRunID_TotalFailoverDuration, @MJAIPromptRuns_RerunFromPromptRunID_RerunFromPromptRunID, @MJAIPromptRuns_RerunFromPromptRunID_ModelSelection, @MJAIPromptRuns_RerunFromPromptRunID_Status, @MJAIPromptRuns_RerunFromPromptRunID_Cancelled, @MJAIPromptRuns_RerunFromPromptRunID_CancellationReason, @MJAIPromptRuns_RerunFromPromptRunID_ModelPowerRank, @MJAIPromptRuns_RerunFromPromptRunID_SelectionStrategy, @MJAIPromptRuns_RerunFromPromptRunID_CacheHit, @MJAIPromptRuns_RerunFromPromptRunID_CacheKey, @MJAIPromptRuns_RerunFromPromptRunID_JudgeID, @MJAIPromptRuns_RerunFromPromptRunID_JudgeScore, @MJAIPromptRuns_RerunFromPromptRunID_WasSelectedResult, @MJAIPromptRuns_RerunFromPromptRunID_StreamingEnabled, @MJAIPromptRuns_RerunFromPromptRunID_FirstTokenTime, @MJAIPromptRuns_RerunFromPromptRunID_ErrorDetails, @MJAIPromptRuns_RerunFromPromptRunID_ChildPromptID, @MJAIPromptRuns_RerunFromPromptRunID_QueueTime, @MJAIPromptRuns_RerunFromPromptRunID_PromptTime, @MJAIPromptRuns_RerunFromPromptRunID_CompletionTime, @MJAIPromptRuns_RerunFromPromptRunID_ModelSpecificResponseDetails, @MJAIPromptRuns_RerunFromPromptRunID_EffortLevel, @MJAIPromptRuns_RerunFromPromptRunID_RunName, @MJAIPromptRuns_RerunFromPromptRunID_Comments, @MJAIPromptRuns_RerunFromPromptRunID_TestRunID, @MJAIPromptRuns_RerunFromPromptRunID_AssistantPrefill, @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheRead, @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheWrite, @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheReadRollup, @MJAIPromptRuns_RerunFromPromptRunID_TokensCacheWriteRollup, @MJAIPromptRuns_RerunFromPromptRunID_InputUnitsUsed, @MJAIPromptRuns_RerunFromPromptRunID_OutputUnitsUsed, @MJAIPromptRuns_RerunFromPromptRunID_UsageTypeID, @MJAIPromptRuns_RerunFromPromptRunID_ToolCallingMode, @MJAIPromptRuns_RerunFromPromptRunID_UserID
    END

    CLOSE cascade_update_MJAIPromptRuns_RerunFromPromptRunID_cursor
    DEALLOCATE cascade_update_MJAIPromptRuns_RerunFromPromptRunID_cursor
    
    -- Cascade update on AIResultCache using cursor to call spUpdateAIResultCache
    DECLARE @MJAIResultCache_PromptRunIDID uniqueidentifier
    DECLARE @MJAIResultCache_PromptRunID_AIPromptID uniqueidentifier
    DECLARE @MJAIResultCache_PromptRunID_AIModelID uniqueidentifier
    DECLARE @MJAIResultCache_PromptRunID_RunAt datetimeoffset
    DECLARE @MJAIResultCache_PromptRunID_PromptText nvarchar(MAX)
    DECLARE @MJAIResultCache_PromptRunID_ResultText nvarchar(MAX)
    DECLARE @MJAIResultCache_PromptRunID_Status nvarchar(50)
    DECLARE @MJAIResultCache_PromptRunID_ExpiredOn datetimeoffset
    DECLARE @MJAIResultCache_PromptRunID_VendorID uniqueidentifier
    DECLARE @MJAIResultCache_PromptRunID_AgentID uniqueidentifier
    DECLARE @MJAIResultCache_PromptRunID_ConfigurationID uniqueidentifier
    DECLARE @MJAIResultCache_PromptRunID_PromptEmbedding varbinary(MAX)
    DECLARE @MJAIResultCache_PromptRunID_PromptRunID uniqueidentifier
    DECLARE cascade_update_MJAIResultCache_PromptRunID_cursor CURSOR FOR
        SELECT [ID], [AIPromptID], [AIModelID], [RunAt], [PromptText], [ResultText], [Status], [ExpiredOn], [VendorID], [AgentID], [ConfigurationID], [PromptEmbedding], [PromptRunID]
        FROM [${flyway:defaultSchema}].[AIResultCache]
        WHERE [PromptRunID] = @ID

    OPEN cascade_update_MJAIResultCache_PromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJAIResultCache_PromptRunID_cursor INTO @MJAIResultCache_PromptRunIDID, @MJAIResultCache_PromptRunID_AIPromptID, @MJAIResultCache_PromptRunID_AIModelID, @MJAIResultCache_PromptRunID_RunAt, @MJAIResultCache_PromptRunID_PromptText, @MJAIResultCache_PromptRunID_ResultText, @MJAIResultCache_PromptRunID_Status, @MJAIResultCache_PromptRunID_ExpiredOn, @MJAIResultCache_PromptRunID_VendorID, @MJAIResultCache_PromptRunID_AgentID, @MJAIResultCache_PromptRunID_ConfigurationID, @MJAIResultCache_PromptRunID_PromptEmbedding, @MJAIResultCache_PromptRunID_PromptRunID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIResultCache_PromptRunID_PromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIResultCache] @ID = @MJAIResultCache_PromptRunIDID, @AIPromptID = @MJAIResultCache_PromptRunID_AIPromptID, @AIModelID = @MJAIResultCache_PromptRunID_AIModelID, @RunAt = @MJAIResultCache_PromptRunID_RunAt, @PromptText = @MJAIResultCache_PromptRunID_PromptText, @ResultText = @MJAIResultCache_PromptRunID_ResultText, @Status = @MJAIResultCache_PromptRunID_Status, @ExpiredOn = @MJAIResultCache_PromptRunID_ExpiredOn, @VendorID = @MJAIResultCache_PromptRunID_VendorID, @AgentID = @MJAIResultCache_PromptRunID_AgentID, @ConfigurationID = @MJAIResultCache_PromptRunID_ConfigurationID, @PromptEmbedding = @MJAIResultCache_PromptRunID_PromptEmbedding, @PromptRunID_Clear = 1, @PromptRunID = @MJAIResultCache_PromptRunID_PromptRunID

        FETCH NEXT FROM cascade_update_MJAIResultCache_PromptRunID_cursor INTO @MJAIResultCache_PromptRunIDID, @MJAIResultCache_PromptRunID_AIPromptID, @MJAIResultCache_PromptRunID_AIModelID, @MJAIResultCache_PromptRunID_RunAt, @MJAIResultCache_PromptRunID_PromptText, @MJAIResultCache_PromptRunID_ResultText, @MJAIResultCache_PromptRunID_Status, @MJAIResultCache_PromptRunID_ExpiredOn, @MJAIResultCache_PromptRunID_VendorID, @MJAIResultCache_PromptRunID_AgentID, @MJAIResultCache_PromptRunID_ConfigurationID, @MJAIResultCache_PromptRunID_PromptEmbedding, @MJAIResultCache_PromptRunID_PromptRunID
    END

    CLOSE cascade_update_MJAIResultCache_PromptRunID_cursor
    DEALLOCATE cascade_update_MJAIResultCache_PromptRunID_cursor
    
    -- Cascade update on AgentDecisionLog using cursor to call spUpdateAgentDecisionLog
    DECLARE @MJAgentDecisionLogs_PromptRunIDID uniqueidentifier
    DECLARE @MJAgentDecisionLogs_PromptRunID_SessionRunID uniqueidentifier
    DECLARE @MJAgentDecisionLogs_PromptRunID_AgentRunID uniqueidentifier
    DECLARE @MJAgentDecisionLogs_PromptRunID_AgentRunStepID uniqueidentifier
    DECLARE @MJAgentDecisionLogs_PromptRunID_Step int
    DECLARE @MJAgentDecisionLogs_PromptRunID_Decision nvarchar(40)
    DECLARE @MJAgentDecisionLogs_PromptRunID_PromptRunID uniqueidentifier
    DECLARE @MJAgentDecisionLogs_PromptRunID_ToolCalls nvarchar(MAX)
    DECLARE @MJAgentDecisionLogs_PromptRunID_PayloadHash char(64)
    DECLARE @MJAgentDecisionLogs_PromptRunID_ResultingPayloadHash char(64)
    DECLARE @MJAgentDecisionLogs_PromptRunID_Rationale nvarchar(MAX)
    DECLARE @MJAgentDecisionLogs_PromptRunID_Replay nvarchar(MAX)
    DECLARE @MJAgentDecisionLogs_PromptRunID_BuildApprovalRequestID uniqueidentifier
    DECLARE cascade_update_MJAgentDecisionLogs_PromptRunID_cursor CURSOR FOR
        SELECT [ID], [SessionRunID], [AgentRunID], [AgentRunStepID], [Step], [Decision], [PromptRunID], [ToolCalls], [PayloadHash], [ResultingPayloadHash], [Rationale], [Replay], [BuildApprovalRequestID]
        FROM [${flyway:defaultSchema}].[AgentDecisionLog]
        WHERE [PromptRunID] = @ID

    OPEN cascade_update_MJAgentDecisionLogs_PromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJAgentDecisionLogs_PromptRunID_cursor INTO @MJAgentDecisionLogs_PromptRunIDID, @MJAgentDecisionLogs_PromptRunID_SessionRunID, @MJAgentDecisionLogs_PromptRunID_AgentRunID, @MJAgentDecisionLogs_PromptRunID_AgentRunStepID, @MJAgentDecisionLogs_PromptRunID_Step, @MJAgentDecisionLogs_PromptRunID_Decision, @MJAgentDecisionLogs_PromptRunID_PromptRunID, @MJAgentDecisionLogs_PromptRunID_ToolCalls, @MJAgentDecisionLogs_PromptRunID_PayloadHash, @MJAgentDecisionLogs_PromptRunID_ResultingPayloadHash, @MJAgentDecisionLogs_PromptRunID_Rationale, @MJAgentDecisionLogs_PromptRunID_Replay, @MJAgentDecisionLogs_PromptRunID_BuildApprovalRequestID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAgentDecisionLogs_PromptRunID_PromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAgentDecisionLog] @ID = @MJAgentDecisionLogs_PromptRunIDID, @SessionRunID = @MJAgentDecisionLogs_PromptRunID_SessionRunID, @AgentRunID = @MJAgentDecisionLogs_PromptRunID_AgentRunID, @AgentRunStepID = @MJAgentDecisionLogs_PromptRunID_AgentRunStepID, @Step = @MJAgentDecisionLogs_PromptRunID_Step, @Decision = @MJAgentDecisionLogs_PromptRunID_Decision, @PromptRunID_Clear = 1, @PromptRunID = @MJAgentDecisionLogs_PromptRunID_PromptRunID, @ToolCalls = @MJAgentDecisionLogs_PromptRunID_ToolCalls, @PayloadHash = @MJAgentDecisionLogs_PromptRunID_PayloadHash, @ResultingPayloadHash = @MJAgentDecisionLogs_PromptRunID_ResultingPayloadHash, @Rationale = @MJAgentDecisionLogs_PromptRunID_Rationale, @Replay = @MJAgentDecisionLogs_PromptRunID_Replay, @BuildApprovalRequestID = @MJAgentDecisionLogs_PromptRunID_BuildApprovalRequestID

        FETCH NEXT FROM cascade_update_MJAgentDecisionLogs_PromptRunID_cursor INTO @MJAgentDecisionLogs_PromptRunIDID, @MJAgentDecisionLogs_PromptRunID_SessionRunID, @MJAgentDecisionLogs_PromptRunID_AgentRunID, @MJAgentDecisionLogs_PromptRunID_AgentRunStepID, @MJAgentDecisionLogs_PromptRunID_Step, @MJAgentDecisionLogs_PromptRunID_Decision, @MJAgentDecisionLogs_PromptRunID_PromptRunID, @MJAgentDecisionLogs_PromptRunID_ToolCalls, @MJAgentDecisionLogs_PromptRunID_PayloadHash, @MJAgentDecisionLogs_PromptRunID_ResultingPayloadHash, @MJAgentDecisionLogs_PromptRunID_Rationale, @MJAgentDecisionLogs_PromptRunID_Replay, @MJAgentDecisionLogs_PromptRunID_BuildApprovalRequestID
    END

    CLOSE cascade_update_MJAgentDecisionLogs_PromptRunID_cursor
    DEALLOCATE cascade_update_MJAgentDecisionLogs_PromptRunID_cursor
    
    -- Cascade update on ContentItemTag using cursor to call spUpdateContentItemTag
    DECLARE @MJContentItemTags_AIPromptRunIDID uniqueidentifier
    DECLARE @MJContentItemTags_AIPromptRunID_ItemID uniqueidentifier
    DECLARE @MJContentItemTags_AIPromptRunID_Tag nvarchar(200)
    DECLARE @MJContentItemTags_AIPromptRunID_Weight numeric(5, 4)
    DECLARE @MJContentItemTags_AIPromptRunID_TagID uniqueidentifier
    DECLARE @MJContentItemTags_AIPromptRunID_AIPromptRunID uniqueidentifier
    DECLARE @MJContentItemTags_AIPromptRunID_Reasoning nvarchar(MAX)
    DECLARE cascade_update_MJContentItemTags_AIPromptRunID_cursor CURSOR FOR
        SELECT [ID], [ItemID], [Tag], [Weight], [TagID], [AIPromptRunID], [Reasoning]
        FROM [${flyway:defaultSchema}].[ContentItemTag]
        WHERE [AIPromptRunID] = @ID

    OPEN cascade_update_MJContentItemTags_AIPromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJContentItemTags_AIPromptRunID_cursor INTO @MJContentItemTags_AIPromptRunIDID, @MJContentItemTags_AIPromptRunID_ItemID, @MJContentItemTags_AIPromptRunID_Tag, @MJContentItemTags_AIPromptRunID_Weight, @MJContentItemTags_AIPromptRunID_TagID, @MJContentItemTags_AIPromptRunID_AIPromptRunID, @MJContentItemTags_AIPromptRunID_Reasoning

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJContentItemTags_AIPromptRunID_AIPromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateContentItemTag] @ID = @MJContentItemTags_AIPromptRunIDID, @ItemID = @MJContentItemTags_AIPromptRunID_ItemID, @Tag = @MJContentItemTags_AIPromptRunID_Tag, @Weight = @MJContentItemTags_AIPromptRunID_Weight, @TagID = @MJContentItemTags_AIPromptRunID_TagID, @AIPromptRunID_Clear = 1, @AIPromptRunID = @MJContentItemTags_AIPromptRunID_AIPromptRunID, @Reasoning = @MJContentItemTags_AIPromptRunID_Reasoning

        FETCH NEXT FROM cascade_update_MJContentItemTags_AIPromptRunID_cursor INTO @MJContentItemTags_AIPromptRunIDID, @MJContentItemTags_AIPromptRunID_ItemID, @MJContentItemTags_AIPromptRunID_Tag, @MJContentItemTags_AIPromptRunID_Weight, @MJContentItemTags_AIPromptRunID_TagID, @MJContentItemTags_AIPromptRunID_AIPromptRunID, @MJContentItemTags_AIPromptRunID_Reasoning
    END

    CLOSE cascade_update_MJContentItemTags_AIPromptRunID_cursor
    DEALLOCATE cascade_update_MJContentItemTags_AIPromptRunID_cursor
    
    -- Cascade delete from ContentProcessRunPromptRun using cursor to call spDeleteContentProcessRunPromptRun
    DECLARE @MJContentProcessRunPromptRuns_AIPromptRunIDID uniqueidentifier
    DECLARE cascade_delete_MJContentProcessRunPromptRuns_AIPromptRunID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ContentProcessRunPromptRun]
        WHERE [AIPromptRunID] = @ID
    
    OPEN cascade_delete_MJContentProcessRunPromptRuns_AIPromptRunID_cursor
    FETCH NEXT FROM cascade_delete_MJContentProcessRunPromptRuns_AIPromptRunID_cursor INTO @MJContentProcessRunPromptRuns_AIPromptRunIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteContentProcessRunPromptRun] @ID = @MJContentProcessRunPromptRuns_AIPromptRunIDID
        
        FETCH NEXT FROM cascade_delete_MJContentProcessRunPromptRuns_AIPromptRunID_cursor INTO @MJContentProcessRunPromptRuns_AIPromptRunIDID
    END
    
    CLOSE cascade_delete_MJContentProcessRunPromptRuns_AIPromptRunID_cursor
    DEALLOCATE cascade_delete_MJContentProcessRunPromptRuns_AIPromptRunID_cursor
    
    -- Cascade delete from ConversationCompactionRun using cursor to call spDeleteConversationCompactionRun
    DECLARE @MJConversationCompactionRuns_PromptRunIDID uniqueidentifier
    DECLARE cascade_delete_MJConversationCompactionRuns_PromptRunID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ConversationCompactionRun]
        WHERE [PromptRunID] = @ID
    
    OPEN cascade_delete_MJConversationCompactionRuns_PromptRunID_cursor
    FETCH NEXT FROM cascade_delete_MJConversationCompactionRuns_PromptRunID_cursor INTO @MJConversationCompactionRuns_PromptRunIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteConversationCompactionRun] @ID = @MJConversationCompactionRuns_PromptRunIDID
        
        FETCH NEXT FROM cascade_delete_MJConversationCompactionRuns_PromptRunID_cursor INTO @MJConversationCompactionRuns_PromptRunIDID
    END
    
    CLOSE cascade_delete_MJConversationCompactionRuns_PromptRunID_cursor
    DEALLOCATE cascade_delete_MJConversationCompactionRuns_PromptRunID_cursor
    
    -- Cascade update on DuplicateRunDetailMatch using cursor to call spUpdateDuplicateRunDetailMatch
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunIDID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_DuplicateRunDetailID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_MatchSource nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_MatchRecordID nvarchar(500)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_MatchProbability numeric(12, 11)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_MatchedAt datetimeoffset
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_Action nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_ApprovalStatus nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_RecordMergeLogID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_MergeStatus nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_MergedAt datetimeoffset
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_RecordMetadata nvarchar(MAX)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_AIAgentRunID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_AIPromptRunID uniqueidentifier
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_LLMRecommendation nvarchar(20)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_LLMConfidence numeric(12, 11)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_LLMReasoning nvarchar(MAX)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_LLMProposedSurvivorRecordID nvarchar(500)
    DECLARE @MJDuplicateRunDetailMatches_AIPromptRunID_LLMProposedFieldMap nvarchar(MAX)
    DECLARE cascade_update_MJDuplicateRunDetailMatches_AIPromptRunID_cursor CURSOR FOR
        SELECT [ID], [DuplicateRunDetailID], [MatchSource], [MatchRecordID], [MatchProbability], [MatchedAt], [Action], [ApprovalStatus], [RecordMergeLogID], [MergeStatus], [MergedAt], [RecordMetadata], [AIAgentRunID], [AIPromptRunID], [LLMRecommendation], [LLMConfidence], [LLMReasoning], [LLMProposedSurvivorRecordID], [LLMProposedFieldMap]
        FROM [${flyway:defaultSchema}].[DuplicateRunDetailMatch]
        WHERE [AIPromptRunID] = @ID

    OPEN cascade_update_MJDuplicateRunDetailMatches_AIPromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJDuplicateRunDetailMatches_AIPromptRunID_cursor INTO @MJDuplicateRunDetailMatches_AIPromptRunIDID, @MJDuplicateRunDetailMatches_AIPromptRunID_DuplicateRunDetailID, @MJDuplicateRunDetailMatches_AIPromptRunID_MatchSource, @MJDuplicateRunDetailMatches_AIPromptRunID_MatchRecordID, @MJDuplicateRunDetailMatches_AIPromptRunID_MatchProbability, @MJDuplicateRunDetailMatches_AIPromptRunID_MatchedAt, @MJDuplicateRunDetailMatches_AIPromptRunID_Action, @MJDuplicateRunDetailMatches_AIPromptRunID_ApprovalStatus, @MJDuplicateRunDetailMatches_AIPromptRunID_RecordMergeLogID, @MJDuplicateRunDetailMatches_AIPromptRunID_MergeStatus, @MJDuplicateRunDetailMatches_AIPromptRunID_MergedAt, @MJDuplicateRunDetailMatches_AIPromptRunID_RecordMetadata, @MJDuplicateRunDetailMatches_AIPromptRunID_AIAgentRunID, @MJDuplicateRunDetailMatches_AIPromptRunID_AIPromptRunID, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMRecommendation, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMConfidence, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMReasoning, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMProposedSurvivorRecordID, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMProposedFieldMap

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJDuplicateRunDetailMatches_AIPromptRunID_AIPromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateDuplicateRunDetailMatch] @ID = @MJDuplicateRunDetailMatches_AIPromptRunIDID, @DuplicateRunDetailID = @MJDuplicateRunDetailMatches_AIPromptRunID_DuplicateRunDetailID, @MatchSource = @MJDuplicateRunDetailMatches_AIPromptRunID_MatchSource, @MatchRecordID = @MJDuplicateRunDetailMatches_AIPromptRunID_MatchRecordID, @MatchProbability = @MJDuplicateRunDetailMatches_AIPromptRunID_MatchProbability, @MatchedAt = @MJDuplicateRunDetailMatches_AIPromptRunID_MatchedAt, @Action = @MJDuplicateRunDetailMatches_AIPromptRunID_Action, @ApprovalStatus = @MJDuplicateRunDetailMatches_AIPromptRunID_ApprovalStatus, @RecordMergeLogID = @MJDuplicateRunDetailMatches_AIPromptRunID_RecordMergeLogID, @MergeStatus = @MJDuplicateRunDetailMatches_AIPromptRunID_MergeStatus, @MergedAt = @MJDuplicateRunDetailMatches_AIPromptRunID_MergedAt, @RecordMetadata = @MJDuplicateRunDetailMatches_AIPromptRunID_RecordMetadata, @AIAgentRunID = @MJDuplicateRunDetailMatches_AIPromptRunID_AIAgentRunID, @AIPromptRunID_Clear = 1, @AIPromptRunID = @MJDuplicateRunDetailMatches_AIPromptRunID_AIPromptRunID, @LLMRecommendation = @MJDuplicateRunDetailMatches_AIPromptRunID_LLMRecommendation, @LLMConfidence = @MJDuplicateRunDetailMatches_AIPromptRunID_LLMConfidence, @LLMReasoning = @MJDuplicateRunDetailMatches_AIPromptRunID_LLMReasoning, @LLMProposedSurvivorRecordID = @MJDuplicateRunDetailMatches_AIPromptRunID_LLMProposedSurvivorRecordID, @LLMProposedFieldMap = @MJDuplicateRunDetailMatches_AIPromptRunID_LLMProposedFieldMap

        FETCH NEXT FROM cascade_update_MJDuplicateRunDetailMatches_AIPromptRunID_cursor INTO @MJDuplicateRunDetailMatches_AIPromptRunIDID, @MJDuplicateRunDetailMatches_AIPromptRunID_DuplicateRunDetailID, @MJDuplicateRunDetailMatches_AIPromptRunID_MatchSource, @MJDuplicateRunDetailMatches_AIPromptRunID_MatchRecordID, @MJDuplicateRunDetailMatches_AIPromptRunID_MatchProbability, @MJDuplicateRunDetailMatches_AIPromptRunID_MatchedAt, @MJDuplicateRunDetailMatches_AIPromptRunID_Action, @MJDuplicateRunDetailMatches_AIPromptRunID_ApprovalStatus, @MJDuplicateRunDetailMatches_AIPromptRunID_RecordMergeLogID, @MJDuplicateRunDetailMatches_AIPromptRunID_MergeStatus, @MJDuplicateRunDetailMatches_AIPromptRunID_MergedAt, @MJDuplicateRunDetailMatches_AIPromptRunID_RecordMetadata, @MJDuplicateRunDetailMatches_AIPromptRunID_AIAgentRunID, @MJDuplicateRunDetailMatches_AIPromptRunID_AIPromptRunID, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMRecommendation, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMConfidence, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMReasoning, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMProposedSurvivorRecordID, @MJDuplicateRunDetailMatches_AIPromptRunID_LLMProposedFieldMap
    END

    CLOSE cascade_update_MJDuplicateRunDetailMatches_AIPromptRunID_cursor
    DEALLOCATE cascade_update_MJDuplicateRunDetailMatches_AIPromptRunID_cursor
    
    -- Cascade update on FieldSuggestion using cursor to call spUpdateFieldSuggestion
    DECLARE @MJFieldSuggestions_AIPromptRunIDID uniqueidentifier
    DECLARE @MJFieldSuggestions_AIPromptRunID_SuggestedValue nvarchar(MAX)
    DECLARE @MJFieldSuggestions_AIPromptRunID_Confidence decimal(5, 4)
    DECLARE @MJFieldSuggestions_AIPromptRunID_Source nvarchar(20)
    DECLARE @MJFieldSuggestions_AIPromptRunID_Outcome nvarchar(20)
    DECLARE @MJFieldSuggestions_AIPromptRunID_AIPromptRunID uniqueidentifier
    DECLARE @MJFieldSuggestions_AIPromptRunID_SuggestionGroupID uniqueidentifier
    DECLARE @MJFieldSuggestions_AIPromptRunID_EvidenceEntityID uniqueidentifier
    DECLARE @MJFieldSuggestions_AIPromptRunID_EvidenceRecordID nvarchar(450)
    DECLARE @MJFieldSuggestions_AIPromptRunID_EvidencePassageRef nvarchar(500)
    DECLARE @MJFieldSuggestions_AIPromptRunID_PreviousValue nvarchar(MAX)
    DECLARE @MJFieldSuggestions_AIPromptRunID_AppliedAt datetimeoffset
    DECLARE @MJFieldSuggestions_AIPromptRunID_AppliedByUserID uniqueidentifier
    DECLARE @MJFieldSuggestions_AIPromptRunID_UndoneAt datetimeoffset
    DECLARE @MJFieldSuggestions_AIPromptRunID_UndoneByUserID uniqueidentifier
    DECLARE cascade_update_MJFieldSuggestions_AIPromptRunID_cursor CURSOR FOR
        SELECT [ID], [SuggestedValue], [Confidence], [Source], [Outcome], [AIPromptRunID], [SuggestionGroupID], [EvidenceEntityID], [EvidenceRecordID], [EvidencePassageRef], [PreviousValue], [AppliedAt], [AppliedByUserID], [UndoneAt], [UndoneByUserID]
        FROM [${flyway:defaultSchema}].[FieldSuggestion]
        WHERE [AIPromptRunID] = @ID

    OPEN cascade_update_MJFieldSuggestions_AIPromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJFieldSuggestions_AIPromptRunID_cursor INTO @MJFieldSuggestions_AIPromptRunIDID, @MJFieldSuggestions_AIPromptRunID_SuggestedValue, @MJFieldSuggestions_AIPromptRunID_Confidence, @MJFieldSuggestions_AIPromptRunID_Source, @MJFieldSuggestions_AIPromptRunID_Outcome, @MJFieldSuggestions_AIPromptRunID_AIPromptRunID, @MJFieldSuggestions_AIPromptRunID_SuggestionGroupID, @MJFieldSuggestions_AIPromptRunID_EvidenceEntityID, @MJFieldSuggestions_AIPromptRunID_EvidenceRecordID, @MJFieldSuggestions_AIPromptRunID_EvidencePassageRef, @MJFieldSuggestions_AIPromptRunID_PreviousValue, @MJFieldSuggestions_AIPromptRunID_AppliedAt, @MJFieldSuggestions_AIPromptRunID_AppliedByUserID, @MJFieldSuggestions_AIPromptRunID_UndoneAt, @MJFieldSuggestions_AIPromptRunID_UndoneByUserID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJFieldSuggestions_AIPromptRunID_AIPromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateFieldSuggestion] @ID = @MJFieldSuggestions_AIPromptRunIDID, @SuggestedValue = @MJFieldSuggestions_AIPromptRunID_SuggestedValue, @Confidence = @MJFieldSuggestions_AIPromptRunID_Confidence, @Source = @MJFieldSuggestions_AIPromptRunID_Source, @Outcome = @MJFieldSuggestions_AIPromptRunID_Outcome, @AIPromptRunID_Clear = 1, @AIPromptRunID = @MJFieldSuggestions_AIPromptRunID_AIPromptRunID, @SuggestionGroupID = @MJFieldSuggestions_AIPromptRunID_SuggestionGroupID, @EvidenceEntityID = @MJFieldSuggestions_AIPromptRunID_EvidenceEntityID, @EvidenceRecordID = @MJFieldSuggestions_AIPromptRunID_EvidenceRecordID, @EvidencePassageRef = @MJFieldSuggestions_AIPromptRunID_EvidencePassageRef, @PreviousValue = @MJFieldSuggestions_AIPromptRunID_PreviousValue, @AppliedAt = @MJFieldSuggestions_AIPromptRunID_AppliedAt, @AppliedByUserID = @MJFieldSuggestions_AIPromptRunID_AppliedByUserID, @UndoneAt = @MJFieldSuggestions_AIPromptRunID_UndoneAt, @UndoneByUserID = @MJFieldSuggestions_AIPromptRunID_UndoneByUserID

        FETCH NEXT FROM cascade_update_MJFieldSuggestions_AIPromptRunID_cursor INTO @MJFieldSuggestions_AIPromptRunIDID, @MJFieldSuggestions_AIPromptRunID_SuggestedValue, @MJFieldSuggestions_AIPromptRunID_Confidence, @MJFieldSuggestions_AIPromptRunID_Source, @MJFieldSuggestions_AIPromptRunID_Outcome, @MJFieldSuggestions_AIPromptRunID_AIPromptRunID, @MJFieldSuggestions_AIPromptRunID_SuggestionGroupID, @MJFieldSuggestions_AIPromptRunID_EvidenceEntityID, @MJFieldSuggestions_AIPromptRunID_EvidenceRecordID, @MJFieldSuggestions_AIPromptRunID_EvidencePassageRef, @MJFieldSuggestions_AIPromptRunID_PreviousValue, @MJFieldSuggestions_AIPromptRunID_AppliedAt, @MJFieldSuggestions_AIPromptRunID_AppliedByUserID, @MJFieldSuggestions_AIPromptRunID_UndoneAt, @MJFieldSuggestions_AIPromptRunID_UndoneByUserID
    END

    CLOSE cascade_update_MJFieldSuggestions_AIPromptRunID_cursor
    DEALLOCATE cascade_update_MJFieldSuggestions_AIPromptRunID_cursor
    
    -- Cascade update on GraphContradictionSweepVerdict using cursor to call spUpdateGraphContradictionSweepVerdict
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunIDID uniqueidentifier
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_GraphID uniqueidentifier
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptAID uniqueidentifier
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptBID uniqueidentifier
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptAFingerprint varchar(64)
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptBFingerprint varchar(64)
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_Verdict nvarchar(20)
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_Confidence decimal(5, 4)
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_AIConfigurationID uniqueidentifier
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_PromptRunID uniqueidentifier
    DECLARE @MJGraphContradictionSweepVerdicts_PromptRunID_LastEvaluatedAt datetimeoffset
    DECLARE cascade_update_MJGraphContradictionSweepVerdicts_PromptRunID_cursor CURSOR FOR
        SELECT [ID], [GraphID], [ConceptAID], [ConceptBID], [ConceptAFingerprint], [ConceptBFingerprint], [Verdict], [Confidence], [AIConfigurationID], [PromptRunID], [LastEvaluatedAt]
        FROM [${flyway:defaultSchema}].[GraphContradictionSweepVerdict]
        WHERE [PromptRunID] = @ID

    OPEN cascade_update_MJGraphContradictionSweepVerdicts_PromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJGraphContradictionSweepVerdicts_PromptRunID_cursor INTO @MJGraphContradictionSweepVerdicts_PromptRunIDID, @MJGraphContradictionSweepVerdicts_PromptRunID_GraphID, @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptAID, @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptBID, @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptAFingerprint, @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptBFingerprint, @MJGraphContradictionSweepVerdicts_PromptRunID_Verdict, @MJGraphContradictionSweepVerdicts_PromptRunID_Confidence, @MJGraphContradictionSweepVerdicts_PromptRunID_AIConfigurationID, @MJGraphContradictionSweepVerdicts_PromptRunID_PromptRunID, @MJGraphContradictionSweepVerdicts_PromptRunID_LastEvaluatedAt

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJGraphContradictionSweepVerdicts_PromptRunID_PromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateGraphContradictionSweepVerdict] @ID = @MJGraphContradictionSweepVerdicts_PromptRunIDID, @GraphID = @MJGraphContradictionSweepVerdicts_PromptRunID_GraphID, @ConceptAID = @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptAID, @ConceptBID = @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptBID, @ConceptAFingerprint = @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptAFingerprint, @ConceptBFingerprint = @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptBFingerprint, @Verdict = @MJGraphContradictionSweepVerdicts_PromptRunID_Verdict, @Confidence = @MJGraphContradictionSweepVerdicts_PromptRunID_Confidence, @AIConfigurationID = @MJGraphContradictionSweepVerdicts_PromptRunID_AIConfigurationID, @PromptRunID_Clear = 1, @PromptRunID = @MJGraphContradictionSweepVerdicts_PromptRunID_PromptRunID, @LastEvaluatedAt = @MJGraphContradictionSweepVerdicts_PromptRunID_LastEvaluatedAt

        FETCH NEXT FROM cascade_update_MJGraphContradictionSweepVerdicts_PromptRunID_cursor INTO @MJGraphContradictionSweepVerdicts_PromptRunIDID, @MJGraphContradictionSweepVerdicts_PromptRunID_GraphID, @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptAID, @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptBID, @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptAFingerprint, @MJGraphContradictionSweepVerdicts_PromptRunID_ConceptBFingerprint, @MJGraphContradictionSweepVerdicts_PromptRunID_Verdict, @MJGraphContradictionSweepVerdicts_PromptRunID_Confidence, @MJGraphContradictionSweepVerdicts_PromptRunID_AIConfigurationID, @MJGraphContradictionSweepVerdicts_PromptRunID_PromptRunID, @MJGraphContradictionSweepVerdicts_PromptRunID_LastEvaluatedAt
    END

    CLOSE cascade_update_MJGraphContradictionSweepVerdicts_PromptRunID_cursor
    DEALLOCATE cascade_update_MJGraphContradictionSweepVerdicts_PromptRunID_cursor
    
    -- WARNING: GraphExtractionEvaluationItem has nullable FK to AIPromptRun but doesn't allow update API - cascade operation will fail
    -- This will cause the delete operation to fail due to referential integrity
    
    -- Cascade update on NotetakerNote using cursor to call spUpdateNotetakerNote
    DECLARE @MJNotetakerNotes_AIPromptRunIDID uniqueidentifier
    DECLARE @MJNotetakerNotes_AIPromptRunID_NotetakerSessionID uniqueidentifier
    DECLARE @MJNotetakerNotes_AIPromptRunID_TemplateID uniqueidentifier
    DECLARE @MJNotetakerNotes_AIPromptRunID_Kind nvarchar(30)
    DECLARE @MJNotetakerNotes_AIPromptRunID_Title nvarchar(255)
    DECLARE @MJNotetakerNotes_AIPromptRunID_MarkdownBody nvarchar(MAX)
    DECLARE @MJNotetakerNotes_AIPromptRunID_CitationsJSON nvarchar(MAX)
    DECLARE @MJNotetakerNotes_AIPromptRunID_AIPromptRunID uniqueidentifier
    DECLARE @MJNotetakerNotes_AIPromptRunID_ArtifactID uniqueidentifier
    DECLARE @MJNotetakerNotes_AIPromptRunID_VersionNumber int
    DECLARE @MJNotetakerNotes_AIPromptRunID_IsCurrent bit
    DECLARE cascade_update_MJNotetakerNotes_AIPromptRunID_cursor CURSOR FOR
        SELECT [ID], [NotetakerSessionID], [TemplateID], [Kind], [Title], [MarkdownBody], [CitationsJSON], [AIPromptRunID], [ArtifactID], [VersionNumber], [IsCurrent]
        FROM [${flyway:defaultSchema}].[NotetakerNote]
        WHERE [AIPromptRunID] = @ID

    OPEN cascade_update_MJNotetakerNotes_AIPromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJNotetakerNotes_AIPromptRunID_cursor INTO @MJNotetakerNotes_AIPromptRunIDID, @MJNotetakerNotes_AIPromptRunID_NotetakerSessionID, @MJNotetakerNotes_AIPromptRunID_TemplateID, @MJNotetakerNotes_AIPromptRunID_Kind, @MJNotetakerNotes_AIPromptRunID_Title, @MJNotetakerNotes_AIPromptRunID_MarkdownBody, @MJNotetakerNotes_AIPromptRunID_CitationsJSON, @MJNotetakerNotes_AIPromptRunID_AIPromptRunID, @MJNotetakerNotes_AIPromptRunID_ArtifactID, @MJNotetakerNotes_AIPromptRunID_VersionNumber, @MJNotetakerNotes_AIPromptRunID_IsCurrent

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJNotetakerNotes_AIPromptRunID_AIPromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateNotetakerNote] @ID = @MJNotetakerNotes_AIPromptRunIDID, @NotetakerSessionID = @MJNotetakerNotes_AIPromptRunID_NotetakerSessionID, @TemplateID = @MJNotetakerNotes_AIPromptRunID_TemplateID, @Kind = @MJNotetakerNotes_AIPromptRunID_Kind, @Title = @MJNotetakerNotes_AIPromptRunID_Title, @MarkdownBody = @MJNotetakerNotes_AIPromptRunID_MarkdownBody, @CitationsJSON = @MJNotetakerNotes_AIPromptRunID_CitationsJSON, @AIPromptRunID_Clear = 1, @AIPromptRunID = @MJNotetakerNotes_AIPromptRunID_AIPromptRunID, @ArtifactID = @MJNotetakerNotes_AIPromptRunID_ArtifactID, @VersionNumber = @MJNotetakerNotes_AIPromptRunID_VersionNumber, @IsCurrent = @MJNotetakerNotes_AIPromptRunID_IsCurrent

        FETCH NEXT FROM cascade_update_MJNotetakerNotes_AIPromptRunID_cursor INTO @MJNotetakerNotes_AIPromptRunIDID, @MJNotetakerNotes_AIPromptRunID_NotetakerSessionID, @MJNotetakerNotes_AIPromptRunID_TemplateID, @MJNotetakerNotes_AIPromptRunID_Kind, @MJNotetakerNotes_AIPromptRunID_Title, @MJNotetakerNotes_AIPromptRunID_MarkdownBody, @MJNotetakerNotes_AIPromptRunID_CitationsJSON, @MJNotetakerNotes_AIPromptRunID_AIPromptRunID, @MJNotetakerNotes_AIPromptRunID_ArtifactID, @MJNotetakerNotes_AIPromptRunID_VersionNumber, @MJNotetakerNotes_AIPromptRunID_IsCurrent
    END

    CLOSE cascade_update_MJNotetakerNotes_AIPromptRunID_cursor
    DEALLOCATE cascade_update_MJNotetakerNotes_AIPromptRunID_cursor
    
    -- Cascade update on RubricEvaluation using cursor to call spUpdateRubricEvaluation
    DECLARE @MJRubricEvaluations_AIPromptRunIDID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIPromptRunID_RubricVersionID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIPromptRunID_SubjectEntityID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIPromptRunID_SubjectRecordID nvarchar(450)
    DECLARE @MJRubricEvaluations_AIPromptRunID_ContextEntityID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIPromptRunID_ContextRecordID nvarchar(450)
    DECLARE @MJRubricEvaluations_AIPromptRunID_EvaluatorType nvarchar(20)
    DECLARE @MJRubricEvaluations_AIPromptRunID_EvaluatorUserID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIPromptRunID_AIPromptRunID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIPromptRunID_AIAgentRunID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIPromptRunID_EvaluatorName nvarchar(255)
    DECLARE @MJRubricEvaluations_AIPromptRunID_Status nvarchar(20)
    DECLARE @MJRubricEvaluations_AIPromptRunID_SupersedesEvaluationID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIPromptRunID_SubmittedAt datetimeoffset
    DECLARE @MJRubricEvaluations_AIPromptRunID_PassThresholdApplied decimal(9, 6)
    DECLARE @MJRubricEvaluations_AIPromptRunID_NormalizedScore decimal(9, 6)
    DECLARE @MJRubricEvaluations_AIPromptRunID_Passed bit
    DECLARE @MJRubricEvaluations_AIPromptRunID_Outcome nvarchar(30)
    DECLARE @MJRubricEvaluations_AIPromptRunID_BandID uniqueidentifier
    DECLARE @MJRubricEvaluations_AIPromptRunID_GateFailed bit
    DECLARE @MJRubricEvaluations_AIPromptRunID_Completeness decimal(9, 6)
    DECLARE @MJRubricEvaluations_AIPromptRunID_ScoredCriteriaCount int
    DECLARE @MJRubricEvaluations_AIPromptRunID_ApplicableCriteriaCount int
    DECLARE @MJRubricEvaluations_AIPromptRunID_TotalCriteriaCount int
    DECLARE @MJRubricEvaluations_AIPromptRunID_Confidence decimal(9, 6)
    DECLARE @MJRubricEvaluations_AIPromptRunID_Narrative nvarchar(MAX)
    DECLARE @MJRubricEvaluations_AIPromptRunID_ErrorMessage nvarchar(MAX)
    DECLARE @MJRubricEvaluations_AIPromptRunID_ScoringEngineVersion nvarchar(20)
    DECLARE @MJRubricEvaluations_AIPromptRunID_Metadata nvarchar(MAX)
    DECLARE cascade_update_MJRubricEvaluations_AIPromptRunID_cursor CURSOR FOR
        SELECT [ID], [RubricVersionID], [SubjectEntityID], [SubjectRecordID], [ContextEntityID], [ContextRecordID], [EvaluatorType], [EvaluatorUserID], [AIPromptRunID], [AIAgentRunID], [EvaluatorName], [Status], [SupersedesEvaluationID], [SubmittedAt], [PassThresholdApplied], [NormalizedScore], [Passed], [Outcome], [BandID], [GateFailed], [Completeness], [ScoredCriteriaCount], [ApplicableCriteriaCount], [TotalCriteriaCount], [Confidence], [Narrative], [ErrorMessage], [ScoringEngineVersion], [Metadata]
        FROM [${flyway:defaultSchema}].[RubricEvaluation]
        WHERE [AIPromptRunID] = @ID

    OPEN cascade_update_MJRubricEvaluations_AIPromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJRubricEvaluations_AIPromptRunID_cursor INTO @MJRubricEvaluations_AIPromptRunIDID, @MJRubricEvaluations_AIPromptRunID_RubricVersionID, @MJRubricEvaluations_AIPromptRunID_SubjectEntityID, @MJRubricEvaluations_AIPromptRunID_SubjectRecordID, @MJRubricEvaluations_AIPromptRunID_ContextEntityID, @MJRubricEvaluations_AIPromptRunID_ContextRecordID, @MJRubricEvaluations_AIPromptRunID_EvaluatorType, @MJRubricEvaluations_AIPromptRunID_EvaluatorUserID, @MJRubricEvaluations_AIPromptRunID_AIPromptRunID, @MJRubricEvaluations_AIPromptRunID_AIAgentRunID, @MJRubricEvaluations_AIPromptRunID_EvaluatorName, @MJRubricEvaluations_AIPromptRunID_Status, @MJRubricEvaluations_AIPromptRunID_SupersedesEvaluationID, @MJRubricEvaluations_AIPromptRunID_SubmittedAt, @MJRubricEvaluations_AIPromptRunID_PassThresholdApplied, @MJRubricEvaluations_AIPromptRunID_NormalizedScore, @MJRubricEvaluations_AIPromptRunID_Passed, @MJRubricEvaluations_AIPromptRunID_Outcome, @MJRubricEvaluations_AIPromptRunID_BandID, @MJRubricEvaluations_AIPromptRunID_GateFailed, @MJRubricEvaluations_AIPromptRunID_Completeness, @MJRubricEvaluations_AIPromptRunID_ScoredCriteriaCount, @MJRubricEvaluations_AIPromptRunID_ApplicableCriteriaCount, @MJRubricEvaluations_AIPromptRunID_TotalCriteriaCount, @MJRubricEvaluations_AIPromptRunID_Confidence, @MJRubricEvaluations_AIPromptRunID_Narrative, @MJRubricEvaluations_AIPromptRunID_ErrorMessage, @MJRubricEvaluations_AIPromptRunID_ScoringEngineVersion, @MJRubricEvaluations_AIPromptRunID_Metadata

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJRubricEvaluations_AIPromptRunID_AIPromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateRubricEvaluation] @ID = @MJRubricEvaluations_AIPromptRunIDID, @RubricVersionID = @MJRubricEvaluations_AIPromptRunID_RubricVersionID, @SubjectEntityID = @MJRubricEvaluations_AIPromptRunID_SubjectEntityID, @SubjectRecordID = @MJRubricEvaluations_AIPromptRunID_SubjectRecordID, @ContextEntityID = @MJRubricEvaluations_AIPromptRunID_ContextEntityID, @ContextRecordID = @MJRubricEvaluations_AIPromptRunID_ContextRecordID, @EvaluatorType = @MJRubricEvaluations_AIPromptRunID_EvaluatorType, @EvaluatorUserID = @MJRubricEvaluations_AIPromptRunID_EvaluatorUserID, @AIPromptRunID_Clear = 1, @AIPromptRunID = @MJRubricEvaluations_AIPromptRunID_AIPromptRunID, @AIAgentRunID = @MJRubricEvaluations_AIPromptRunID_AIAgentRunID, @EvaluatorName = @MJRubricEvaluations_AIPromptRunID_EvaluatorName, @Status = @MJRubricEvaluations_AIPromptRunID_Status, @SupersedesEvaluationID = @MJRubricEvaluations_AIPromptRunID_SupersedesEvaluationID, @SubmittedAt = @MJRubricEvaluations_AIPromptRunID_SubmittedAt, @PassThresholdApplied = @MJRubricEvaluations_AIPromptRunID_PassThresholdApplied, @NormalizedScore = @MJRubricEvaluations_AIPromptRunID_NormalizedScore, @Passed = @MJRubricEvaluations_AIPromptRunID_Passed, @Outcome = @MJRubricEvaluations_AIPromptRunID_Outcome, @BandID = @MJRubricEvaluations_AIPromptRunID_BandID, @GateFailed = @MJRubricEvaluations_AIPromptRunID_GateFailed, @Completeness = @MJRubricEvaluations_AIPromptRunID_Completeness, @ScoredCriteriaCount = @MJRubricEvaluations_AIPromptRunID_ScoredCriteriaCount, @ApplicableCriteriaCount = @MJRubricEvaluations_AIPromptRunID_ApplicableCriteriaCount, @TotalCriteriaCount = @MJRubricEvaluations_AIPromptRunID_TotalCriteriaCount, @Confidence = @MJRubricEvaluations_AIPromptRunID_Confidence, @Narrative = @MJRubricEvaluations_AIPromptRunID_Narrative, @ErrorMessage = @MJRubricEvaluations_AIPromptRunID_ErrorMessage, @ScoringEngineVersion = @MJRubricEvaluations_AIPromptRunID_ScoringEngineVersion, @Metadata = @MJRubricEvaluations_AIPromptRunID_Metadata

        FETCH NEXT FROM cascade_update_MJRubricEvaluations_AIPromptRunID_cursor INTO @MJRubricEvaluations_AIPromptRunIDID, @MJRubricEvaluations_AIPromptRunID_RubricVersionID, @MJRubricEvaluations_AIPromptRunID_SubjectEntityID, @MJRubricEvaluations_AIPromptRunID_SubjectRecordID, @MJRubricEvaluations_AIPromptRunID_ContextEntityID, @MJRubricEvaluations_AIPromptRunID_ContextRecordID, @MJRubricEvaluations_AIPromptRunID_EvaluatorType, @MJRubricEvaluations_AIPromptRunID_EvaluatorUserID, @MJRubricEvaluations_AIPromptRunID_AIPromptRunID, @MJRubricEvaluations_AIPromptRunID_AIAgentRunID, @MJRubricEvaluations_AIPromptRunID_EvaluatorName, @MJRubricEvaluations_AIPromptRunID_Status, @MJRubricEvaluations_AIPromptRunID_SupersedesEvaluationID, @MJRubricEvaluations_AIPromptRunID_SubmittedAt, @MJRubricEvaluations_AIPromptRunID_PassThresholdApplied, @MJRubricEvaluations_AIPromptRunID_NormalizedScore, @MJRubricEvaluations_AIPromptRunID_Passed, @MJRubricEvaluations_AIPromptRunID_Outcome, @MJRubricEvaluations_AIPromptRunID_BandID, @MJRubricEvaluations_AIPromptRunID_GateFailed, @MJRubricEvaluations_AIPromptRunID_Completeness, @MJRubricEvaluations_AIPromptRunID_ScoredCriteriaCount, @MJRubricEvaluations_AIPromptRunID_ApplicableCriteriaCount, @MJRubricEvaluations_AIPromptRunID_TotalCriteriaCount, @MJRubricEvaluations_AIPromptRunID_Confidence, @MJRubricEvaluations_AIPromptRunID_Narrative, @MJRubricEvaluations_AIPromptRunID_ErrorMessage, @MJRubricEvaluations_AIPromptRunID_ScoringEngineVersion, @MJRubricEvaluations_AIPromptRunID_Metadata
    END

    CLOSE cascade_update_MJRubricEvaluations_AIPromptRunID_cursor
    DEALLOCATE cascade_update_MJRubricEvaluations_AIPromptRunID_cursor
    
    -- Cascade update on TranscriptionRun using cursor to call spUpdateTranscriptionRun
    DECLARE @MJTranscriptionRuns_AIPromptRunIDID uniqueidentifier
    DECLARE @MJTranscriptionRuns_AIPromptRunID_TranscriptID uniqueidentifier
    DECLARE @MJTranscriptionRuns_AIPromptRunID_RunNumber int
    DECLARE @MJTranscriptionRuns_AIPromptRunID_RunKind nvarchar(30)
    DECLARE @MJTranscriptionRuns_AIPromptRunID_ExecutionLocation nvarchar(30)
    DECLARE @MJTranscriptionRuns_AIPromptRunID_ProviderName nvarchar(100)
    DECLARE @MJTranscriptionRuns_AIPromptRunID_AIModelID uniqueidentifier
    DECLARE @MJTranscriptionRuns_AIPromptRunID_AIPromptRunID uniqueidentifier
    DECLARE @MJTranscriptionRuns_AIPromptRunID_DiarizationMethod nvarchar(40)
    DECLARE @MJTranscriptionRuns_AIPromptRunID_Status nvarchar(30)
    DECLARE @MJTranscriptionRuns_AIPromptRunID_StartedAt datetimeoffset
    DECLARE @MJTranscriptionRuns_AIPromptRunID_CompletedAt datetimeoffset
    DECLARE @MJTranscriptionRuns_AIPromptRunID_SegmentCount int
    DECLARE @MJTranscriptionRuns_AIPromptRunID_ErrorMessage nvarchar(MAX)
    DECLARE @MJTranscriptionRuns_AIPromptRunID_ConfigurationJSON nvarchar(MAX)
    DECLARE cascade_update_MJTranscriptionRuns_AIPromptRunID_cursor CURSOR FOR
        SELECT [ID], [TranscriptID], [RunNumber], [RunKind], [ExecutionLocation], [ProviderName], [AIModelID], [AIPromptRunID], [DiarizationMethod], [Status], [StartedAt], [CompletedAt], [SegmentCount], [ErrorMessage], [ConfigurationJSON]
        FROM [${flyway:defaultSchema}].[TranscriptionRun]
        WHERE [AIPromptRunID] = @ID

    OPEN cascade_update_MJTranscriptionRuns_AIPromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJTranscriptionRuns_AIPromptRunID_cursor INTO @MJTranscriptionRuns_AIPromptRunIDID, @MJTranscriptionRuns_AIPromptRunID_TranscriptID, @MJTranscriptionRuns_AIPromptRunID_RunNumber, @MJTranscriptionRuns_AIPromptRunID_RunKind, @MJTranscriptionRuns_AIPromptRunID_ExecutionLocation, @MJTranscriptionRuns_AIPromptRunID_ProviderName, @MJTranscriptionRuns_AIPromptRunID_AIModelID, @MJTranscriptionRuns_AIPromptRunID_AIPromptRunID, @MJTranscriptionRuns_AIPromptRunID_DiarizationMethod, @MJTranscriptionRuns_AIPromptRunID_Status, @MJTranscriptionRuns_AIPromptRunID_StartedAt, @MJTranscriptionRuns_AIPromptRunID_CompletedAt, @MJTranscriptionRuns_AIPromptRunID_SegmentCount, @MJTranscriptionRuns_AIPromptRunID_ErrorMessage, @MJTranscriptionRuns_AIPromptRunID_ConfigurationJSON

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJTranscriptionRuns_AIPromptRunID_AIPromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateTranscriptionRun] @ID = @MJTranscriptionRuns_AIPromptRunIDID, @TranscriptID = @MJTranscriptionRuns_AIPromptRunID_TranscriptID, @RunNumber = @MJTranscriptionRuns_AIPromptRunID_RunNumber, @RunKind = @MJTranscriptionRuns_AIPromptRunID_RunKind, @ExecutionLocation = @MJTranscriptionRuns_AIPromptRunID_ExecutionLocation, @ProviderName = @MJTranscriptionRuns_AIPromptRunID_ProviderName, @AIModelID = @MJTranscriptionRuns_AIPromptRunID_AIModelID, @AIPromptRunID_Clear = 1, @AIPromptRunID = @MJTranscriptionRuns_AIPromptRunID_AIPromptRunID, @DiarizationMethod = @MJTranscriptionRuns_AIPromptRunID_DiarizationMethod, @Status = @MJTranscriptionRuns_AIPromptRunID_Status, @StartedAt = @MJTranscriptionRuns_AIPromptRunID_StartedAt, @CompletedAt = @MJTranscriptionRuns_AIPromptRunID_CompletedAt, @SegmentCount = @MJTranscriptionRuns_AIPromptRunID_SegmentCount, @ErrorMessage = @MJTranscriptionRuns_AIPromptRunID_ErrorMessage, @ConfigurationJSON = @MJTranscriptionRuns_AIPromptRunID_ConfigurationJSON

        FETCH NEXT FROM cascade_update_MJTranscriptionRuns_AIPromptRunID_cursor INTO @MJTranscriptionRuns_AIPromptRunIDID, @MJTranscriptionRuns_AIPromptRunID_TranscriptID, @MJTranscriptionRuns_AIPromptRunID_RunNumber, @MJTranscriptionRuns_AIPromptRunID_RunKind, @MJTranscriptionRuns_AIPromptRunID_ExecutionLocation, @MJTranscriptionRuns_AIPromptRunID_ProviderName, @MJTranscriptionRuns_AIPromptRunID_AIModelID, @MJTranscriptionRuns_AIPromptRunID_AIPromptRunID, @MJTranscriptionRuns_AIPromptRunID_DiarizationMethod, @MJTranscriptionRuns_AIPromptRunID_Status, @MJTranscriptionRuns_AIPromptRunID_StartedAt, @MJTranscriptionRuns_AIPromptRunID_CompletedAt, @MJTranscriptionRuns_AIPromptRunID_SegmentCount, @MJTranscriptionRuns_AIPromptRunID_ErrorMessage, @MJTranscriptionRuns_AIPromptRunID_ConfigurationJSON
    END

    CLOSE cascade_update_MJTranscriptionRuns_AIPromptRunID_cursor
    DEALLOCATE cascade_update_MJTranscriptionRuns_AIPromptRunID_cursor
    
    -- Cascade update on UserRoutineRun using cursor to call spUpdateUserRoutineRun
    DECLARE @MJUserRoutineRuns_PromptRunIDID uniqueidentifier
    DECLARE @MJUserRoutineRuns_PromptRunID_RoutineID uniqueidentifier
    DECLARE @MJUserRoutineRuns_PromptRunID_StartedAt datetimeoffset
    DECLARE @MJUserRoutineRuns_PromptRunID_CompletedAt datetimeoffset
    DECLARE @MJUserRoutineRuns_PromptRunID_Status nvarchar(20)
    DECLARE @MJUserRoutineRuns_PromptRunID_AgentRunID uniqueidentifier
    DECLARE @MJUserRoutineRuns_PromptRunID_PromptRunID uniqueidentifier
    DECLARE @MJUserRoutineRuns_PromptRunID_ActionExecutionLogID uniqueidentifier
    DECLARE @MJUserRoutineRuns_PromptRunID_ResultSummary nvarchar(MAX)
    DECLARE @MJUserRoutineRuns_PromptRunID_ResultHash nvarchar(100)
    DECLARE @MJUserRoutineRuns_PromptRunID_NotificationSent bit
    DECLARE @MJUserRoutineRuns_PromptRunID_ErrorMessage nvarchar(MAX)
    DECLARE cascade_update_MJUserRoutineRuns_PromptRunID_cursor CURSOR FOR
        SELECT [ID], [RoutineID], [StartedAt], [CompletedAt], [Status], [AgentRunID], [PromptRunID], [ActionExecutionLogID], [ResultSummary], [ResultHash], [NotificationSent], [ErrorMessage]
        FROM [${flyway:defaultSchema}].[UserRoutineRun]
        WHERE [PromptRunID] = @ID

    OPEN cascade_update_MJUserRoutineRuns_PromptRunID_cursor
    FETCH NEXT FROM cascade_update_MJUserRoutineRuns_PromptRunID_cursor INTO @MJUserRoutineRuns_PromptRunIDID, @MJUserRoutineRuns_PromptRunID_RoutineID, @MJUserRoutineRuns_PromptRunID_StartedAt, @MJUserRoutineRuns_PromptRunID_CompletedAt, @MJUserRoutineRuns_PromptRunID_Status, @MJUserRoutineRuns_PromptRunID_AgentRunID, @MJUserRoutineRuns_PromptRunID_PromptRunID, @MJUserRoutineRuns_PromptRunID_ActionExecutionLogID, @MJUserRoutineRuns_PromptRunID_ResultSummary, @MJUserRoutineRuns_PromptRunID_ResultHash, @MJUserRoutineRuns_PromptRunID_NotificationSent, @MJUserRoutineRuns_PromptRunID_ErrorMessage

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJUserRoutineRuns_PromptRunID_PromptRunID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateUserRoutineRun] @ID = @MJUserRoutineRuns_PromptRunIDID, @RoutineID = @MJUserRoutineRuns_PromptRunID_RoutineID, @StartedAt = @MJUserRoutineRuns_PromptRunID_StartedAt, @CompletedAt = @MJUserRoutineRuns_PromptRunID_CompletedAt, @Status = @MJUserRoutineRuns_PromptRunID_Status, @AgentRunID = @MJUserRoutineRuns_PromptRunID_AgentRunID, @PromptRunID_Clear = 1, @PromptRunID = @MJUserRoutineRuns_PromptRunID_PromptRunID, @ActionExecutionLogID = @MJUserRoutineRuns_PromptRunID_ActionExecutionLogID, @ResultSummary = @MJUserRoutineRuns_PromptRunID_ResultSummary, @ResultHash = @MJUserRoutineRuns_PromptRunID_ResultHash, @NotificationSent = @MJUserRoutineRuns_PromptRunID_NotificationSent, @ErrorMessage = @MJUserRoutineRuns_PromptRunID_ErrorMessage

        FETCH NEXT FROM cascade_update_MJUserRoutineRuns_PromptRunID_cursor INTO @MJUserRoutineRuns_PromptRunIDID, @MJUserRoutineRuns_PromptRunID_RoutineID, @MJUserRoutineRuns_PromptRunID_StartedAt, @MJUserRoutineRuns_PromptRunID_CompletedAt, @MJUserRoutineRuns_PromptRunID_Status, @MJUserRoutineRuns_PromptRunID_AgentRunID, @MJUserRoutineRuns_PromptRunID_PromptRunID, @MJUserRoutineRuns_PromptRunID_ActionExecutionLogID, @MJUserRoutineRuns_PromptRunID_ResultSummary, @MJUserRoutineRuns_PromptRunID_ResultHash, @MJUserRoutineRuns_PromptRunID_NotificationSent, @MJUserRoutineRuns_PromptRunID_ErrorMessage
    END

    CLOSE cascade_update_MJUserRoutineRuns_PromptRunID_cursor
    DEALLOCATE cascade_update_MJUserRoutineRuns_PromptRunID_cursor
    

    DELETE FROM
        [${flyway:defaultSchema}].[AIPromptRun]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIPromptRun] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIPromptRun] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: AI Prompt Runs */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIPromptRun] FROM PUBLIC;
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIPromptRun] FROM [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: AI Configurations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Configurations
-- Item: spDeleteAIConfiguration
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AIConfiguration
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAIConfiguration]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAIConfiguration];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAIConfiguration]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    -- Cascade update on AIAgentConfiguration using cursor to call spUpdateAIAgentConfiguration
    DECLARE @MJAIAgentConfigurations_AIConfigurationIDID uniqueidentifier
    DECLARE @MJAIAgentConfigurations_AIConfigurationID_AgentID uniqueidentifier
    DECLARE @MJAIAgentConfigurations_AIConfigurationID_Name nvarchar(100)
    DECLARE @MJAIAgentConfigurations_AIConfigurationID_DisplayName nvarchar(200)
    DECLARE @MJAIAgentConfigurations_AIConfigurationID_Description nvarchar(MAX)
    DECLARE @MJAIAgentConfigurations_AIConfigurationID_AIConfigurationID uniqueidentifier
    DECLARE @MJAIAgentConfigurations_AIConfigurationID_IsDefault bit
    DECLARE @MJAIAgentConfigurations_AIConfigurationID_Priority int
    DECLARE @MJAIAgentConfigurations_AIConfigurationID_Status nvarchar(20)
    DECLARE cascade_update_MJAIAgentConfigurations_AIConfigurationID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [Name], [DisplayName], [Description], [AIConfigurationID], [IsDefault], [Priority], [Status]
        FROM [${flyway:defaultSchema}].[AIAgentConfiguration]
        WHERE [AIConfigurationID] = @ID

    OPEN cascade_update_MJAIAgentConfigurations_AIConfigurationID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentConfigurations_AIConfigurationID_cursor INTO @MJAIAgentConfigurations_AIConfigurationIDID, @MJAIAgentConfigurations_AIConfigurationID_AgentID, @MJAIAgentConfigurations_AIConfigurationID_Name, @MJAIAgentConfigurations_AIConfigurationID_DisplayName, @MJAIAgentConfigurations_AIConfigurationID_Description, @MJAIAgentConfigurations_AIConfigurationID_AIConfigurationID, @MJAIAgentConfigurations_AIConfigurationID_IsDefault, @MJAIAgentConfigurations_AIConfigurationID_Priority, @MJAIAgentConfigurations_AIConfigurationID_Status

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentConfigurations_AIConfigurationID_AIConfigurationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentConfiguration] @ID = @MJAIAgentConfigurations_AIConfigurationIDID, @AgentID = @MJAIAgentConfigurations_AIConfigurationID_AgentID, @Name = @MJAIAgentConfigurations_AIConfigurationID_Name, @DisplayName = @MJAIAgentConfigurations_AIConfigurationID_DisplayName, @Description = @MJAIAgentConfigurations_AIConfigurationID_Description, @AIConfigurationID_Clear = 1, @AIConfigurationID = @MJAIAgentConfigurations_AIConfigurationID_AIConfigurationID, @IsDefault = @MJAIAgentConfigurations_AIConfigurationID_IsDefault, @Priority = @MJAIAgentConfigurations_AIConfigurationID_Priority, @Status = @MJAIAgentConfigurations_AIConfigurationID_Status

        FETCH NEXT FROM cascade_update_MJAIAgentConfigurations_AIConfigurationID_cursor INTO @MJAIAgentConfigurations_AIConfigurationIDID, @MJAIAgentConfigurations_AIConfigurationID_AgentID, @MJAIAgentConfigurations_AIConfigurationID_Name, @MJAIAgentConfigurations_AIConfigurationID_DisplayName, @MJAIAgentConfigurations_AIConfigurationID_Description, @MJAIAgentConfigurations_AIConfigurationID_AIConfigurationID, @MJAIAgentConfigurations_AIConfigurationID_IsDefault, @MJAIAgentConfigurations_AIConfigurationID_Priority, @MJAIAgentConfigurations_AIConfigurationID_Status
    END

    CLOSE cascade_update_MJAIAgentConfigurations_AIConfigurationID_cursor
    DEALLOCATE cascade_update_MJAIAgentConfigurations_AIConfigurationID_cursor
    
    -- Cascade delete from AIAgentPrompt using cursor to call spDeleteAIAgentPrompt
    DECLARE @MJAIAgentPrompts_ConfigurationIDID uniqueidentifier
    DECLARE cascade_delete_MJAIAgentPrompts_ConfigurationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIAgentPrompt]
        WHERE [ConfigurationID] = @ID
    
    OPEN cascade_delete_MJAIAgentPrompts_ConfigurationID_cursor
    FETCH NEXT FROM cascade_delete_MJAIAgentPrompts_ConfigurationID_cursor INTO @MJAIAgentPrompts_ConfigurationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIAgentPrompt] @ID = @MJAIAgentPrompts_ConfigurationIDID
        
        FETCH NEXT FROM cascade_delete_MJAIAgentPrompts_ConfigurationID_cursor INTO @MJAIAgentPrompts_ConfigurationIDID
    END
    
    CLOSE cascade_delete_MJAIAgentPrompts_ConfigurationID_cursor
    DEALLOCATE cascade_delete_MJAIAgentPrompts_ConfigurationID_cursor
    
    -- Cascade update on AIAgentRhythmTemplate using cursor to call spUpdateAIAgentRhythmTemplate
    DECLARE @MJAIAgentRhythmTemplates_DefaultAgentConfigurationIDID uniqueidentifier
    DECLARE @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_AgentID uniqueidentifier
    DECLARE @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_SkillID uniqueidentifier
    DECLARE @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_Name nvarchar(255)
    DECLARE @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_WorkstreamKey nvarchar(150)
    DECLARE @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_Description nvarchar(MAX)
    DECLARE @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_DefaultCronExpression nvarchar(100)
    DECLARE @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_DefaultWakeGate nvarchar(MAX)
    DECLARE @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_WakeReason nvarchar(500)
    DECLARE @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_OfferAt nvarchar(20)
    DECLARE @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_Status nvarchar(20)
    DECLARE @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_DefaultAgentConfigurationID uniqueidentifier
    DECLARE cascade_update_MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [SkillID], [Name], [WorkstreamKey], [Description], [DefaultCronExpression], [DefaultWakeGate], [WakeReason], [OfferAt], [Status], [DefaultAgentConfigurationID]
        FROM [${flyway:defaultSchema}].[AIAgentRhythmTemplate]
        WHERE [DefaultAgentConfigurationID] = @ID

    OPEN cascade_update_MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_cursor INTO @MJAIAgentRhythmTemplates_DefaultAgentConfigurationIDID, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_AgentID, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_SkillID, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_Name, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_WorkstreamKey, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_Description, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_DefaultCronExpression, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_DefaultWakeGate, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_WakeReason, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_OfferAt, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_Status, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_DefaultAgentConfigurationID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_DefaultAgentConfigurationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentRhythmTemplate] @ID = @MJAIAgentRhythmTemplates_DefaultAgentConfigurationIDID, @AgentID = @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_AgentID, @SkillID = @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_SkillID, @Name = @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_Name, @WorkstreamKey = @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_WorkstreamKey, @Description = @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_Description, @DefaultCronExpression = @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_DefaultCronExpression, @DefaultWakeGate = @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_DefaultWakeGate, @WakeReason = @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_WakeReason, @OfferAt = @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_OfferAt, @Status = @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_Status, @DefaultAgentConfigurationID_Clear = 1, @DefaultAgentConfigurationID = @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_DefaultAgentConfigurationID

        FETCH NEXT FROM cascade_update_MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_cursor INTO @MJAIAgentRhythmTemplates_DefaultAgentConfigurationIDID, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_AgentID, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_SkillID, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_Name, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_WorkstreamKey, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_Description, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_DefaultCronExpression, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_DefaultWakeGate, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_WakeReason, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_OfferAt, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_Status, @MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_DefaultAgentConfigurationID
    END

    CLOSE cascade_update_MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_cursor
    DEALLOCATE cascade_update_MJAIAgentRhythmTemplates_DefaultAgentConfigurationID_cursor
    
    -- Cascade update on AIAgentRun using cursor to call spUpdateAIAgentRun
    DECLARE @MJAIAgentRuns_ConfigurationIDID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConfigurationID_AgentID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConfigurationID_ParentRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConfigurationID_Status nvarchar(50)
    DECLARE @MJAIAgentRuns_ConfigurationID_StartedAt datetimeoffset
    DECLARE @MJAIAgentRuns_ConfigurationID_CompletedAt datetimeoffset
    DECLARE @MJAIAgentRuns_ConfigurationID_Success bit
    DECLARE @MJAIAgentRuns_ConfigurationID_ErrorMessage nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConfigurationID_ConversationID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConfigurationID_UserID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConfigurationID_Result nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConfigurationID_AgentState nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConfigurationID_TotalTokensUsed int
    DECLARE @MJAIAgentRuns_ConfigurationID_TotalCost decimal(19, 8)
    DECLARE @MJAIAgentRuns_ConfigurationID_TotalPromptTokensUsed int
    DECLARE @MJAIAgentRuns_ConfigurationID_TotalCompletionTokensUsed int
    DECLARE @MJAIAgentRuns_ConfigurationID_TotalTokensUsedRollup int
    DECLARE @MJAIAgentRuns_ConfigurationID_TotalPromptTokensUsedRollup int
    DECLARE @MJAIAgentRuns_ConfigurationID_TotalCompletionTokensUsedRollup int
    DECLARE @MJAIAgentRuns_ConfigurationID_TotalCostRollup decimal(19, 8)
    DECLARE @MJAIAgentRuns_ConfigurationID_ConversationDetailID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConfigurationID_ConversationDetailSequence int
    DECLARE @MJAIAgentRuns_ConfigurationID_CancellationReason nvarchar(30)
    DECLARE @MJAIAgentRuns_ConfigurationID_FinalStep nvarchar(30)
    DECLARE @MJAIAgentRuns_ConfigurationID_FinalPayload nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConfigurationID_Message nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConfigurationID_LastRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConfigurationID_StartingPayload nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConfigurationID_TotalPromptIterations int
    DECLARE @MJAIAgentRuns_ConfigurationID_ConfigurationID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConfigurationID_OverrideModelID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConfigurationID_OverrideVendorID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConfigurationID_Data nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConfigurationID_Verbose bit
    DECLARE @MJAIAgentRuns_ConfigurationID_EffortLevel int
    DECLARE @MJAIAgentRuns_ConfigurationID_RunName nvarchar(255)
    DECLARE @MJAIAgentRuns_ConfigurationID_Comments nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConfigurationID_ScheduledJobRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConfigurationID_TestRunID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConfigurationID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConfigurationID_PrimaryScopeRecordID nvarchar(100)
    DECLARE @MJAIAgentRuns_ConfigurationID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJAIAgentRuns_ConfigurationID_ExternalReferenceID nvarchar(200)
    DECLARE @MJAIAgentRuns_ConfigurationID_CompanyID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConfigurationID_TotalCacheReadTokensUsed int
    DECLARE @MJAIAgentRuns_ConfigurationID_TotalCacheWriteTokensUsed int
    DECLARE @MJAIAgentRuns_ConfigurationID_LastHeartbeatAt datetimeoffset
    DECLARE @MJAIAgentRuns_ConfigurationID_AgentSessionID uniqueidentifier
    DECLARE @MJAIAgentRuns_ConfigurationID_PlanMode bit
    DECLARE @MJAIAgentRuns_ConfigurationID_ExternalSessionID nvarchar(255)
    DECLARE @MJAIAgentRuns_ConfigurationID_ContinuationDepth int
    DECLARE @MJAIAgentRuns_ConfigurationID_BoundActionParams nvarchar(MAX)
    DECLARE cascade_update_MJAIAgentRuns_ConfigurationID_cursor CURSOR FOR
        SELECT [ID], [AgentID], [ParentRunID], [Status], [StartedAt], [CompletedAt], [Success], [ErrorMessage], [ConversationID], [UserID], [Result], [AgentState], [TotalTokensUsed], [TotalCost], [TotalPromptTokensUsed], [TotalCompletionTokensUsed], [TotalTokensUsedRollup], [TotalPromptTokensUsedRollup], [TotalCompletionTokensUsedRollup], [TotalCostRollup], [ConversationDetailID], [ConversationDetailSequence], [CancellationReason], [FinalStep], [FinalPayload], [Message], [LastRunID], [StartingPayload], [TotalPromptIterations], [ConfigurationID], [OverrideModelID], [OverrideVendorID], [Data], [Verbose], [EffortLevel], [RunName], [Comments], [ScheduledJobRunID], [TestRunID], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [ExternalReferenceID], [CompanyID], [TotalCacheReadTokensUsed], [TotalCacheWriteTokensUsed], [LastHeartbeatAt], [AgentSessionID], [PlanMode], [ExternalSessionID], [ContinuationDepth], [BoundActionParams]
        FROM [${flyway:defaultSchema}].[AIAgentRun]
        WHERE [ConfigurationID] = @ID

    OPEN cascade_update_MJAIAgentRuns_ConfigurationID_cursor
    FETCH NEXT FROM cascade_update_MJAIAgentRuns_ConfigurationID_cursor INTO @MJAIAgentRuns_ConfigurationIDID, @MJAIAgentRuns_ConfigurationID_AgentID, @MJAIAgentRuns_ConfigurationID_ParentRunID, @MJAIAgentRuns_ConfigurationID_Status, @MJAIAgentRuns_ConfigurationID_StartedAt, @MJAIAgentRuns_ConfigurationID_CompletedAt, @MJAIAgentRuns_ConfigurationID_Success, @MJAIAgentRuns_ConfigurationID_ErrorMessage, @MJAIAgentRuns_ConfigurationID_ConversationID, @MJAIAgentRuns_ConfigurationID_UserID, @MJAIAgentRuns_ConfigurationID_Result, @MJAIAgentRuns_ConfigurationID_AgentState, @MJAIAgentRuns_ConfigurationID_TotalTokensUsed, @MJAIAgentRuns_ConfigurationID_TotalCost, @MJAIAgentRuns_ConfigurationID_TotalPromptTokensUsed, @MJAIAgentRuns_ConfigurationID_TotalCompletionTokensUsed, @MJAIAgentRuns_ConfigurationID_TotalTokensUsedRollup, @MJAIAgentRuns_ConfigurationID_TotalPromptTokensUsedRollup, @MJAIAgentRuns_ConfigurationID_TotalCompletionTokensUsedRollup, @MJAIAgentRuns_ConfigurationID_TotalCostRollup, @MJAIAgentRuns_ConfigurationID_ConversationDetailID, @MJAIAgentRuns_ConfigurationID_ConversationDetailSequence, @MJAIAgentRuns_ConfigurationID_CancellationReason, @MJAIAgentRuns_ConfigurationID_FinalStep, @MJAIAgentRuns_ConfigurationID_FinalPayload, @MJAIAgentRuns_ConfigurationID_Message, @MJAIAgentRuns_ConfigurationID_LastRunID, @MJAIAgentRuns_ConfigurationID_StartingPayload, @MJAIAgentRuns_ConfigurationID_TotalPromptIterations, @MJAIAgentRuns_ConfigurationID_ConfigurationID, @MJAIAgentRuns_ConfigurationID_OverrideModelID, @MJAIAgentRuns_ConfigurationID_OverrideVendorID, @MJAIAgentRuns_ConfigurationID_Data, @MJAIAgentRuns_ConfigurationID_Verbose, @MJAIAgentRuns_ConfigurationID_EffortLevel, @MJAIAgentRuns_ConfigurationID_RunName, @MJAIAgentRuns_ConfigurationID_Comments, @MJAIAgentRuns_ConfigurationID_ScheduledJobRunID, @MJAIAgentRuns_ConfigurationID_TestRunID, @MJAIAgentRuns_ConfigurationID_PrimaryScopeEntityID, @MJAIAgentRuns_ConfigurationID_PrimaryScopeRecordID, @MJAIAgentRuns_ConfigurationID_SecondaryScopes, @MJAIAgentRuns_ConfigurationID_ExternalReferenceID, @MJAIAgentRuns_ConfigurationID_CompanyID, @MJAIAgentRuns_ConfigurationID_TotalCacheReadTokensUsed, @MJAIAgentRuns_ConfigurationID_TotalCacheWriteTokensUsed, @MJAIAgentRuns_ConfigurationID_LastHeartbeatAt, @MJAIAgentRuns_ConfigurationID_AgentSessionID, @MJAIAgentRuns_ConfigurationID_PlanMode, @MJAIAgentRuns_ConfigurationID_ExternalSessionID, @MJAIAgentRuns_ConfigurationID_ContinuationDepth, @MJAIAgentRuns_ConfigurationID_BoundActionParams

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIAgentRuns_ConfigurationID_ConfigurationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIAgentRun] @ID = @MJAIAgentRuns_ConfigurationIDID, @AgentID = @MJAIAgentRuns_ConfigurationID_AgentID, @ParentRunID = @MJAIAgentRuns_ConfigurationID_ParentRunID, @Status = @MJAIAgentRuns_ConfigurationID_Status, @StartedAt = @MJAIAgentRuns_ConfigurationID_StartedAt, @CompletedAt = @MJAIAgentRuns_ConfigurationID_CompletedAt, @Success = @MJAIAgentRuns_ConfigurationID_Success, @ErrorMessage = @MJAIAgentRuns_ConfigurationID_ErrorMessage, @ConversationID = @MJAIAgentRuns_ConfigurationID_ConversationID, @UserID = @MJAIAgentRuns_ConfigurationID_UserID, @Result = @MJAIAgentRuns_ConfigurationID_Result, @AgentState = @MJAIAgentRuns_ConfigurationID_AgentState, @TotalTokensUsed = @MJAIAgentRuns_ConfigurationID_TotalTokensUsed, @TotalCost = @MJAIAgentRuns_ConfigurationID_TotalCost, @TotalPromptTokensUsed = @MJAIAgentRuns_ConfigurationID_TotalPromptTokensUsed, @TotalCompletionTokensUsed = @MJAIAgentRuns_ConfigurationID_TotalCompletionTokensUsed, @TotalTokensUsedRollup = @MJAIAgentRuns_ConfigurationID_TotalTokensUsedRollup, @TotalPromptTokensUsedRollup = @MJAIAgentRuns_ConfigurationID_TotalPromptTokensUsedRollup, @TotalCompletionTokensUsedRollup = @MJAIAgentRuns_ConfigurationID_TotalCompletionTokensUsedRollup, @TotalCostRollup = @MJAIAgentRuns_ConfigurationID_TotalCostRollup, @ConversationDetailID = @MJAIAgentRuns_ConfigurationID_ConversationDetailID, @ConversationDetailSequence = @MJAIAgentRuns_ConfigurationID_ConversationDetailSequence, @CancellationReason = @MJAIAgentRuns_ConfigurationID_CancellationReason, @FinalStep = @MJAIAgentRuns_ConfigurationID_FinalStep, @FinalPayload = @MJAIAgentRuns_ConfigurationID_FinalPayload, @Message = @MJAIAgentRuns_ConfigurationID_Message, @LastRunID = @MJAIAgentRuns_ConfigurationID_LastRunID, @StartingPayload = @MJAIAgentRuns_ConfigurationID_StartingPayload, @TotalPromptIterations = @MJAIAgentRuns_ConfigurationID_TotalPromptIterations, @ConfigurationID_Clear = 1, @ConfigurationID = @MJAIAgentRuns_ConfigurationID_ConfigurationID, @OverrideModelID = @MJAIAgentRuns_ConfigurationID_OverrideModelID, @OverrideVendorID = @MJAIAgentRuns_ConfigurationID_OverrideVendorID, @Data = @MJAIAgentRuns_ConfigurationID_Data, @Verbose = @MJAIAgentRuns_ConfigurationID_Verbose, @EffortLevel = @MJAIAgentRuns_ConfigurationID_EffortLevel, @RunName = @MJAIAgentRuns_ConfigurationID_RunName, @Comments = @MJAIAgentRuns_ConfigurationID_Comments, @ScheduledJobRunID = @MJAIAgentRuns_ConfigurationID_ScheduledJobRunID, @TestRunID = @MJAIAgentRuns_ConfigurationID_TestRunID, @PrimaryScopeEntityID = @MJAIAgentRuns_ConfigurationID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJAIAgentRuns_ConfigurationID_PrimaryScopeRecordID, @SecondaryScopes = @MJAIAgentRuns_ConfigurationID_SecondaryScopes, @ExternalReferenceID = @MJAIAgentRuns_ConfigurationID_ExternalReferenceID, @CompanyID = @MJAIAgentRuns_ConfigurationID_CompanyID, @TotalCacheReadTokensUsed = @MJAIAgentRuns_ConfigurationID_TotalCacheReadTokensUsed, @TotalCacheWriteTokensUsed = @MJAIAgentRuns_ConfigurationID_TotalCacheWriteTokensUsed, @LastHeartbeatAt = @MJAIAgentRuns_ConfigurationID_LastHeartbeatAt, @AgentSessionID = @MJAIAgentRuns_ConfigurationID_AgentSessionID, @PlanMode = @MJAIAgentRuns_ConfigurationID_PlanMode, @ExternalSessionID = @MJAIAgentRuns_ConfigurationID_ExternalSessionID, @ContinuationDepth = @MJAIAgentRuns_ConfigurationID_ContinuationDepth, @BoundActionParams = @MJAIAgentRuns_ConfigurationID_BoundActionParams

        FETCH NEXT FROM cascade_update_MJAIAgentRuns_ConfigurationID_cursor INTO @MJAIAgentRuns_ConfigurationIDID, @MJAIAgentRuns_ConfigurationID_AgentID, @MJAIAgentRuns_ConfigurationID_ParentRunID, @MJAIAgentRuns_ConfigurationID_Status, @MJAIAgentRuns_ConfigurationID_StartedAt, @MJAIAgentRuns_ConfigurationID_CompletedAt, @MJAIAgentRuns_ConfigurationID_Success, @MJAIAgentRuns_ConfigurationID_ErrorMessage, @MJAIAgentRuns_ConfigurationID_ConversationID, @MJAIAgentRuns_ConfigurationID_UserID, @MJAIAgentRuns_ConfigurationID_Result, @MJAIAgentRuns_ConfigurationID_AgentState, @MJAIAgentRuns_ConfigurationID_TotalTokensUsed, @MJAIAgentRuns_ConfigurationID_TotalCost, @MJAIAgentRuns_ConfigurationID_TotalPromptTokensUsed, @MJAIAgentRuns_ConfigurationID_TotalCompletionTokensUsed, @MJAIAgentRuns_ConfigurationID_TotalTokensUsedRollup, @MJAIAgentRuns_ConfigurationID_TotalPromptTokensUsedRollup, @MJAIAgentRuns_ConfigurationID_TotalCompletionTokensUsedRollup, @MJAIAgentRuns_ConfigurationID_TotalCostRollup, @MJAIAgentRuns_ConfigurationID_ConversationDetailID, @MJAIAgentRuns_ConfigurationID_ConversationDetailSequence, @MJAIAgentRuns_ConfigurationID_CancellationReason, @MJAIAgentRuns_ConfigurationID_FinalStep, @MJAIAgentRuns_ConfigurationID_FinalPayload, @MJAIAgentRuns_ConfigurationID_Message, @MJAIAgentRuns_ConfigurationID_LastRunID, @MJAIAgentRuns_ConfigurationID_StartingPayload, @MJAIAgentRuns_ConfigurationID_TotalPromptIterations, @MJAIAgentRuns_ConfigurationID_ConfigurationID, @MJAIAgentRuns_ConfigurationID_OverrideModelID, @MJAIAgentRuns_ConfigurationID_OverrideVendorID, @MJAIAgentRuns_ConfigurationID_Data, @MJAIAgentRuns_ConfigurationID_Verbose, @MJAIAgentRuns_ConfigurationID_EffortLevel, @MJAIAgentRuns_ConfigurationID_RunName, @MJAIAgentRuns_ConfigurationID_Comments, @MJAIAgentRuns_ConfigurationID_ScheduledJobRunID, @MJAIAgentRuns_ConfigurationID_TestRunID, @MJAIAgentRuns_ConfigurationID_PrimaryScopeEntityID, @MJAIAgentRuns_ConfigurationID_PrimaryScopeRecordID, @MJAIAgentRuns_ConfigurationID_SecondaryScopes, @MJAIAgentRuns_ConfigurationID_ExternalReferenceID, @MJAIAgentRuns_ConfigurationID_CompanyID, @MJAIAgentRuns_ConfigurationID_TotalCacheReadTokensUsed, @MJAIAgentRuns_ConfigurationID_TotalCacheWriteTokensUsed, @MJAIAgentRuns_ConfigurationID_LastHeartbeatAt, @MJAIAgentRuns_ConfigurationID_AgentSessionID, @MJAIAgentRuns_ConfigurationID_PlanMode, @MJAIAgentRuns_ConfigurationID_ExternalSessionID, @MJAIAgentRuns_ConfigurationID_ContinuationDepth, @MJAIAgentRuns_ConfigurationID_BoundActionParams
    END

    CLOSE cascade_update_MJAIAgentRuns_ConfigurationID_cursor
    DEALLOCATE cascade_update_MJAIAgentRuns_ConfigurationID_cursor
    
    -- Cascade delete from AIConfigurationParam using cursor to call spDeleteAIConfigurationParam
    DECLARE @MJAIConfigurationParams_ConfigurationIDID uniqueidentifier
    DECLARE cascade_delete_MJAIConfigurationParams_ConfigurationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIConfigurationParam]
        WHERE [ConfigurationID] = @ID
    
    OPEN cascade_delete_MJAIConfigurationParams_ConfigurationID_cursor
    FETCH NEXT FROM cascade_delete_MJAIConfigurationParams_ConfigurationID_cursor INTO @MJAIConfigurationParams_ConfigurationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIConfigurationParam] @ID = @MJAIConfigurationParams_ConfigurationIDID
        
        FETCH NEXT FROM cascade_delete_MJAIConfigurationParams_ConfigurationID_cursor INTO @MJAIConfigurationParams_ConfigurationIDID
    END
    
    CLOSE cascade_delete_MJAIConfigurationParams_ConfigurationID_cursor
    DEALLOCATE cascade_delete_MJAIConfigurationParams_ConfigurationID_cursor
    
    -- Cascade update on AIConfiguration using cursor to call spUpdateAIConfiguration
    DECLARE @MJAIConfigurations_ParentIDID uniqueidentifier
    DECLARE @MJAIConfigurations_ParentID_Name nvarchar(100)
    DECLARE @MJAIConfigurations_ParentID_Description nvarchar(MAX)
    DECLARE @MJAIConfigurations_ParentID_IsDefault bit
    DECLARE @MJAIConfigurations_ParentID_Status nvarchar(20)
    DECLARE @MJAIConfigurations_ParentID_DefaultPromptForContextCompressionID uniqueidentifier
    DECLARE @MJAIConfigurations_ParentID_DefaultPromptForContextSummarizationID uniqueidentifier
    DECLARE @MJAIConfigurations_ParentID_DefaultStorageProviderID uniqueidentifier
    DECLARE @MJAIConfigurations_ParentID_DefaultStorageRootPath nvarchar(500)
    DECLARE @MJAIConfigurations_ParentID_ParentID uniqueidentifier
    DECLARE cascade_update_MJAIConfigurations_ParentID_cursor CURSOR FOR
        SELECT [ID], [Name], [Description], [IsDefault], [Status], [DefaultPromptForContextCompressionID], [DefaultPromptForContextSummarizationID], [DefaultStorageProviderID], [DefaultStorageRootPath], [ParentID]
        FROM [${flyway:defaultSchema}].[AIConfiguration]
        WHERE [ParentID] = @ID

    OPEN cascade_update_MJAIConfigurations_ParentID_cursor
    FETCH NEXT FROM cascade_update_MJAIConfigurations_ParentID_cursor INTO @MJAIConfigurations_ParentIDID, @MJAIConfigurations_ParentID_Name, @MJAIConfigurations_ParentID_Description, @MJAIConfigurations_ParentID_IsDefault, @MJAIConfigurations_ParentID_Status, @MJAIConfigurations_ParentID_DefaultPromptForContextCompressionID, @MJAIConfigurations_ParentID_DefaultPromptForContextSummarizationID, @MJAIConfigurations_ParentID_DefaultStorageProviderID, @MJAIConfigurations_ParentID_DefaultStorageRootPath, @MJAIConfigurations_ParentID_ParentID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIConfigurations_ParentID_ParentID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIConfiguration] @ID = @MJAIConfigurations_ParentIDID, @Name = @MJAIConfigurations_ParentID_Name, @Description = @MJAIConfigurations_ParentID_Description, @IsDefault = @MJAIConfigurations_ParentID_IsDefault, @Status = @MJAIConfigurations_ParentID_Status, @DefaultPromptForContextCompressionID = @MJAIConfigurations_ParentID_DefaultPromptForContextCompressionID, @DefaultPromptForContextSummarizationID = @MJAIConfigurations_ParentID_DefaultPromptForContextSummarizationID, @DefaultStorageProviderID = @MJAIConfigurations_ParentID_DefaultStorageProviderID, @DefaultStorageRootPath = @MJAIConfigurations_ParentID_DefaultStorageRootPath, @ParentID_Clear = 1, @ParentID = @MJAIConfigurations_ParentID_ParentID

        FETCH NEXT FROM cascade_update_MJAIConfigurations_ParentID_cursor INTO @MJAIConfigurations_ParentIDID, @MJAIConfigurations_ParentID_Name, @MJAIConfigurations_ParentID_Description, @MJAIConfigurations_ParentID_IsDefault, @MJAIConfigurations_ParentID_Status, @MJAIConfigurations_ParentID_DefaultPromptForContextCompressionID, @MJAIConfigurations_ParentID_DefaultPromptForContextSummarizationID, @MJAIConfigurations_ParentID_DefaultStorageProviderID, @MJAIConfigurations_ParentID_DefaultStorageRootPath, @MJAIConfigurations_ParentID_ParentID
    END

    CLOSE cascade_update_MJAIConfigurations_ParentID_cursor
    DEALLOCATE cascade_update_MJAIConfigurations_ParentID_cursor
    
    -- Cascade delete from AIPromptModel using cursor to call spDeleteAIPromptModel
    DECLARE @MJAIPromptModels_ConfigurationIDID uniqueidentifier
    DECLARE cascade_delete_MJAIPromptModels_ConfigurationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[AIPromptModel]
        WHERE [ConfigurationID] = @ID
    
    OPEN cascade_delete_MJAIPromptModels_ConfigurationID_cursor
    FETCH NEXT FROM cascade_delete_MJAIPromptModels_ConfigurationID_cursor INTO @MJAIPromptModels_ConfigurationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteAIPromptModel] @ID = @MJAIPromptModels_ConfigurationIDID
        
        FETCH NEXT FROM cascade_delete_MJAIPromptModels_ConfigurationID_cursor INTO @MJAIPromptModels_ConfigurationIDID
    END
    
    CLOSE cascade_delete_MJAIPromptModels_ConfigurationID_cursor
    DEALLOCATE cascade_delete_MJAIPromptModels_ConfigurationID_cursor
    
    -- Cascade update on AIPromptRun using cursor to call spUpdateAIPromptRun
    DECLARE @MJAIPromptRuns_ConfigurationIDID uniqueidentifier
    DECLARE @MJAIPromptRuns_ConfigurationID_PromptID uniqueidentifier
    DECLARE @MJAIPromptRuns_ConfigurationID_ModelID uniqueidentifier
    DECLARE @MJAIPromptRuns_ConfigurationID_VendorID uniqueidentifier
    DECLARE @MJAIPromptRuns_ConfigurationID_AgentID uniqueidentifier
    DECLARE @MJAIPromptRuns_ConfigurationID_ConfigurationID uniqueidentifier
    DECLARE @MJAIPromptRuns_ConfigurationID_RunAt datetimeoffset
    DECLARE @MJAIPromptRuns_ConfigurationID_CompletedAt datetimeoffset
    DECLARE @MJAIPromptRuns_ConfigurationID_ExecutionTimeMS int
    DECLARE @MJAIPromptRuns_ConfigurationID_Messages nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ConfigurationID_Result nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ConfigurationID_TokensUsed int
    DECLARE @MJAIPromptRuns_ConfigurationID_TokensPrompt int
    DECLARE @MJAIPromptRuns_ConfigurationID_TokensCompletion int
    DECLARE @MJAIPromptRuns_ConfigurationID_TotalCost decimal(19, 8)
    DECLARE @MJAIPromptRuns_ConfigurationID_Success bit
    DECLARE @MJAIPromptRuns_ConfigurationID_ErrorMessage nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ConfigurationID_ParentID uniqueidentifier
    DECLARE @MJAIPromptRuns_ConfigurationID_RunType nvarchar(20)
    DECLARE @MJAIPromptRuns_ConfigurationID_ExecutionOrder int
    DECLARE @MJAIPromptRuns_ConfigurationID_Cost decimal(19, 8)
    DECLARE @MJAIPromptRuns_ConfigurationID_CostCurrency nvarchar(10)
    DECLARE @MJAIPromptRuns_ConfigurationID_TokensUsedRollup int
    DECLARE @MJAIPromptRuns_ConfigurationID_TokensPromptRollup int
    DECLARE @MJAIPromptRuns_ConfigurationID_TokensCompletionRollup int
    DECLARE @MJAIPromptRuns_ConfigurationID_Temperature decimal(3, 2)
    DECLARE @MJAIPromptRuns_ConfigurationID_TopP decimal(3, 2)
    DECLARE @MJAIPromptRuns_ConfigurationID_TopK int
    DECLARE @MJAIPromptRuns_ConfigurationID_MinP decimal(3, 2)
    DECLARE @MJAIPromptRuns_ConfigurationID_FrequencyPenalty decimal(3, 2)
    DECLARE @MJAIPromptRuns_ConfigurationID_PresencePenalty decimal(3, 2)
    DECLARE @MJAIPromptRuns_ConfigurationID_Seed int
    DECLARE @MJAIPromptRuns_ConfigurationID_StopSequences nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ConfigurationID_ResponseFormat nvarchar(50)
    DECLARE @MJAIPromptRuns_ConfigurationID_LogProbs bit
    DECLARE @MJAIPromptRuns_ConfigurationID_TopLogProbs int
    DECLARE @MJAIPromptRuns_ConfigurationID_DescendantCost decimal(19, 8)
    DECLARE @MJAIPromptRuns_ConfigurationID_ValidationAttemptCount int
    DECLARE @MJAIPromptRuns_ConfigurationID_SuccessfulValidationCount int
    DECLARE @MJAIPromptRuns_ConfigurationID_FinalValidationPassed bit
    DECLARE @MJAIPromptRuns_ConfigurationID_ValidationBehavior nvarchar(50)
    DECLARE @MJAIPromptRuns_ConfigurationID_RetryStrategy nvarchar(50)
    DECLARE @MJAIPromptRuns_ConfigurationID_MaxRetriesConfigured int
    DECLARE @MJAIPromptRuns_ConfigurationID_FinalValidationError nvarchar(500)
    DECLARE @MJAIPromptRuns_ConfigurationID_ValidationErrorCount int
    DECLARE @MJAIPromptRuns_ConfigurationID_CommonValidationError nvarchar(255)
    DECLARE @MJAIPromptRuns_ConfigurationID_FirstAttemptAt datetimeoffset
    DECLARE @MJAIPromptRuns_ConfigurationID_LastAttemptAt datetimeoffset
    DECLARE @MJAIPromptRuns_ConfigurationID_TotalRetryDurationMS int
    DECLARE @MJAIPromptRuns_ConfigurationID_ValidationAttempts nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ConfigurationID_ValidationSummary nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ConfigurationID_FailoverAttempts int
    DECLARE @MJAIPromptRuns_ConfigurationID_FailoverErrors nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ConfigurationID_FailoverDurations nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ConfigurationID_OriginalModelID uniqueidentifier
    DECLARE @MJAIPromptRuns_ConfigurationID_OriginalRequestStartTime datetimeoffset
    DECLARE @MJAIPromptRuns_ConfigurationID_TotalFailoverDuration int
    DECLARE @MJAIPromptRuns_ConfigurationID_RerunFromPromptRunID uniqueidentifier
    DECLARE @MJAIPromptRuns_ConfigurationID_ModelSelection nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ConfigurationID_Status nvarchar(50)
    DECLARE @MJAIPromptRuns_ConfigurationID_Cancelled bit
    DECLARE @MJAIPromptRuns_ConfigurationID_CancellationReason nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ConfigurationID_ModelPowerRank int
    DECLARE @MJAIPromptRuns_ConfigurationID_SelectionStrategy nvarchar(50)
    DECLARE @MJAIPromptRuns_ConfigurationID_CacheHit bit
    DECLARE @MJAIPromptRuns_ConfigurationID_CacheKey nvarchar(500)
    DECLARE @MJAIPromptRuns_ConfigurationID_JudgeID uniqueidentifier
    DECLARE @MJAIPromptRuns_ConfigurationID_JudgeScore float(53)
    DECLARE @MJAIPromptRuns_ConfigurationID_WasSelectedResult bit
    DECLARE @MJAIPromptRuns_ConfigurationID_StreamingEnabled bit
    DECLARE @MJAIPromptRuns_ConfigurationID_FirstTokenTime int
    DECLARE @MJAIPromptRuns_ConfigurationID_ErrorDetails nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ConfigurationID_ChildPromptID uniqueidentifier
    DECLARE @MJAIPromptRuns_ConfigurationID_QueueTime int
    DECLARE @MJAIPromptRuns_ConfigurationID_PromptTime int
    DECLARE @MJAIPromptRuns_ConfigurationID_CompletionTime int
    DECLARE @MJAIPromptRuns_ConfigurationID_ModelSpecificResponseDetails nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ConfigurationID_EffortLevel int
    DECLARE @MJAIPromptRuns_ConfigurationID_RunName nvarchar(255)
    DECLARE @MJAIPromptRuns_ConfigurationID_Comments nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ConfigurationID_TestRunID uniqueidentifier
    DECLARE @MJAIPromptRuns_ConfigurationID_AssistantPrefill nvarchar(MAX)
    DECLARE @MJAIPromptRuns_ConfigurationID_TokensCacheRead int
    DECLARE @MJAIPromptRuns_ConfigurationID_TokensCacheWrite int
    DECLARE @MJAIPromptRuns_ConfigurationID_TokensCacheReadRollup int
    DECLARE @MJAIPromptRuns_ConfigurationID_TokensCacheWriteRollup int
    DECLARE @MJAIPromptRuns_ConfigurationID_InputUnitsUsed decimal(19, 8)
    DECLARE @MJAIPromptRuns_ConfigurationID_OutputUnitsUsed decimal(19, 8)
    DECLARE @MJAIPromptRuns_ConfigurationID_UsageTypeID uniqueidentifier
    DECLARE @MJAIPromptRuns_ConfigurationID_ToolCallingMode nvarchar(25)
    DECLARE @MJAIPromptRuns_ConfigurationID_UserID uniqueidentifier
    DECLARE cascade_update_MJAIPromptRuns_ConfigurationID_cursor CURSOR FOR
        SELECT [ID], [PromptID], [ModelID], [VendorID], [AgentID], [ConfigurationID], [RunAt], [CompletedAt], [ExecutionTimeMS], [Messages], [Result], [TokensUsed], [TokensPrompt], [TokensCompletion], [TotalCost], [Success], [ErrorMessage], [ParentID], [RunType], [ExecutionOrder], [Cost], [CostCurrency], [TokensUsedRollup], [TokensPromptRollup], [TokensCompletionRollup], [Temperature], [TopP], [TopK], [MinP], [FrequencyPenalty], [PresencePenalty], [Seed], [StopSequences], [ResponseFormat], [LogProbs], [TopLogProbs], [DescendantCost], [ValidationAttemptCount], [SuccessfulValidationCount], [FinalValidationPassed], [ValidationBehavior], [RetryStrategy], [MaxRetriesConfigured], [FinalValidationError], [ValidationErrorCount], [CommonValidationError], [FirstAttemptAt], [LastAttemptAt], [TotalRetryDurationMS], [ValidationAttempts], [ValidationSummary], [FailoverAttempts], [FailoverErrors], [FailoverDurations], [OriginalModelID], [OriginalRequestStartTime], [TotalFailoverDuration], [RerunFromPromptRunID], [ModelSelection], [Status], [Cancelled], [CancellationReason], [ModelPowerRank], [SelectionStrategy], [CacheHit], [CacheKey], [JudgeID], [JudgeScore], [WasSelectedResult], [StreamingEnabled], [FirstTokenTime], [ErrorDetails], [ChildPromptID], [QueueTime], [PromptTime], [CompletionTime], [ModelSpecificResponseDetails], [EffortLevel], [RunName], [Comments], [TestRunID], [AssistantPrefill], [TokensCacheRead], [TokensCacheWrite], [TokensCacheReadRollup], [TokensCacheWriteRollup], [InputUnitsUsed], [OutputUnitsUsed], [UsageTypeID], [ToolCallingMode], [UserID]
        FROM [${flyway:defaultSchema}].[AIPromptRun]
        WHERE [ConfigurationID] = @ID

    OPEN cascade_update_MJAIPromptRuns_ConfigurationID_cursor
    FETCH NEXT FROM cascade_update_MJAIPromptRuns_ConfigurationID_cursor INTO @MJAIPromptRuns_ConfigurationIDID, @MJAIPromptRuns_ConfigurationID_PromptID, @MJAIPromptRuns_ConfigurationID_ModelID, @MJAIPromptRuns_ConfigurationID_VendorID, @MJAIPromptRuns_ConfigurationID_AgentID, @MJAIPromptRuns_ConfigurationID_ConfigurationID, @MJAIPromptRuns_ConfigurationID_RunAt, @MJAIPromptRuns_ConfigurationID_CompletedAt, @MJAIPromptRuns_ConfigurationID_ExecutionTimeMS, @MJAIPromptRuns_ConfigurationID_Messages, @MJAIPromptRuns_ConfigurationID_Result, @MJAIPromptRuns_ConfigurationID_TokensUsed, @MJAIPromptRuns_ConfigurationID_TokensPrompt, @MJAIPromptRuns_ConfigurationID_TokensCompletion, @MJAIPromptRuns_ConfigurationID_TotalCost, @MJAIPromptRuns_ConfigurationID_Success, @MJAIPromptRuns_ConfigurationID_ErrorMessage, @MJAIPromptRuns_ConfigurationID_ParentID, @MJAIPromptRuns_ConfigurationID_RunType, @MJAIPromptRuns_ConfigurationID_ExecutionOrder, @MJAIPromptRuns_ConfigurationID_Cost, @MJAIPromptRuns_ConfigurationID_CostCurrency, @MJAIPromptRuns_ConfigurationID_TokensUsedRollup, @MJAIPromptRuns_ConfigurationID_TokensPromptRollup, @MJAIPromptRuns_ConfigurationID_TokensCompletionRollup, @MJAIPromptRuns_ConfigurationID_Temperature, @MJAIPromptRuns_ConfigurationID_TopP, @MJAIPromptRuns_ConfigurationID_TopK, @MJAIPromptRuns_ConfigurationID_MinP, @MJAIPromptRuns_ConfigurationID_FrequencyPenalty, @MJAIPromptRuns_ConfigurationID_PresencePenalty, @MJAIPromptRuns_ConfigurationID_Seed, @MJAIPromptRuns_ConfigurationID_StopSequences, @MJAIPromptRuns_ConfigurationID_ResponseFormat, @MJAIPromptRuns_ConfigurationID_LogProbs, @MJAIPromptRuns_ConfigurationID_TopLogProbs, @MJAIPromptRuns_ConfigurationID_DescendantCost, @MJAIPromptRuns_ConfigurationID_ValidationAttemptCount, @MJAIPromptRuns_ConfigurationID_SuccessfulValidationCount, @MJAIPromptRuns_ConfigurationID_FinalValidationPassed, @MJAIPromptRuns_ConfigurationID_ValidationBehavior, @MJAIPromptRuns_ConfigurationID_RetryStrategy, @MJAIPromptRuns_ConfigurationID_MaxRetriesConfigured, @MJAIPromptRuns_ConfigurationID_FinalValidationError, @MJAIPromptRuns_ConfigurationID_ValidationErrorCount, @MJAIPromptRuns_ConfigurationID_CommonValidationError, @MJAIPromptRuns_ConfigurationID_FirstAttemptAt, @MJAIPromptRuns_ConfigurationID_LastAttemptAt, @MJAIPromptRuns_ConfigurationID_TotalRetryDurationMS, @MJAIPromptRuns_ConfigurationID_ValidationAttempts, @MJAIPromptRuns_ConfigurationID_ValidationSummary, @MJAIPromptRuns_ConfigurationID_FailoverAttempts, @MJAIPromptRuns_ConfigurationID_FailoverErrors, @MJAIPromptRuns_ConfigurationID_FailoverDurations, @MJAIPromptRuns_ConfigurationID_OriginalModelID, @MJAIPromptRuns_ConfigurationID_OriginalRequestStartTime, @MJAIPromptRuns_ConfigurationID_TotalFailoverDuration, @MJAIPromptRuns_ConfigurationID_RerunFromPromptRunID, @MJAIPromptRuns_ConfigurationID_ModelSelection, @MJAIPromptRuns_ConfigurationID_Status, @MJAIPromptRuns_ConfigurationID_Cancelled, @MJAIPromptRuns_ConfigurationID_CancellationReason, @MJAIPromptRuns_ConfigurationID_ModelPowerRank, @MJAIPromptRuns_ConfigurationID_SelectionStrategy, @MJAIPromptRuns_ConfigurationID_CacheHit, @MJAIPromptRuns_ConfigurationID_CacheKey, @MJAIPromptRuns_ConfigurationID_JudgeID, @MJAIPromptRuns_ConfigurationID_JudgeScore, @MJAIPromptRuns_ConfigurationID_WasSelectedResult, @MJAIPromptRuns_ConfigurationID_StreamingEnabled, @MJAIPromptRuns_ConfigurationID_FirstTokenTime, @MJAIPromptRuns_ConfigurationID_ErrorDetails, @MJAIPromptRuns_ConfigurationID_ChildPromptID, @MJAIPromptRuns_ConfigurationID_QueueTime, @MJAIPromptRuns_ConfigurationID_PromptTime, @MJAIPromptRuns_ConfigurationID_CompletionTime, @MJAIPromptRuns_ConfigurationID_ModelSpecificResponseDetails, @MJAIPromptRuns_ConfigurationID_EffortLevel, @MJAIPromptRuns_ConfigurationID_RunName, @MJAIPromptRuns_ConfigurationID_Comments, @MJAIPromptRuns_ConfigurationID_TestRunID, @MJAIPromptRuns_ConfigurationID_AssistantPrefill, @MJAIPromptRuns_ConfigurationID_TokensCacheRead, @MJAIPromptRuns_ConfigurationID_TokensCacheWrite, @MJAIPromptRuns_ConfigurationID_TokensCacheReadRollup, @MJAIPromptRuns_ConfigurationID_TokensCacheWriteRollup, @MJAIPromptRuns_ConfigurationID_InputUnitsUsed, @MJAIPromptRuns_ConfigurationID_OutputUnitsUsed, @MJAIPromptRuns_ConfigurationID_UsageTypeID, @MJAIPromptRuns_ConfigurationID_ToolCallingMode, @MJAIPromptRuns_ConfigurationID_UserID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIPromptRuns_ConfigurationID_ConfigurationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIPromptRun] @ID = @MJAIPromptRuns_ConfigurationIDID, @PromptID = @MJAIPromptRuns_ConfigurationID_PromptID, @ModelID = @MJAIPromptRuns_ConfigurationID_ModelID, @VendorID = @MJAIPromptRuns_ConfigurationID_VendorID, @AgentID = @MJAIPromptRuns_ConfigurationID_AgentID, @ConfigurationID_Clear = 1, @ConfigurationID = @MJAIPromptRuns_ConfigurationID_ConfigurationID, @RunAt = @MJAIPromptRuns_ConfigurationID_RunAt, @CompletedAt = @MJAIPromptRuns_ConfigurationID_CompletedAt, @ExecutionTimeMS = @MJAIPromptRuns_ConfigurationID_ExecutionTimeMS, @Messages = @MJAIPromptRuns_ConfigurationID_Messages, @Result = @MJAIPromptRuns_ConfigurationID_Result, @TokensUsed = @MJAIPromptRuns_ConfigurationID_TokensUsed, @TokensPrompt = @MJAIPromptRuns_ConfigurationID_TokensPrompt, @TokensCompletion = @MJAIPromptRuns_ConfigurationID_TokensCompletion, @TotalCost = @MJAIPromptRuns_ConfigurationID_TotalCost, @Success = @MJAIPromptRuns_ConfigurationID_Success, @ErrorMessage = @MJAIPromptRuns_ConfigurationID_ErrorMessage, @ParentID = @MJAIPromptRuns_ConfigurationID_ParentID, @RunType = @MJAIPromptRuns_ConfigurationID_RunType, @ExecutionOrder = @MJAIPromptRuns_ConfigurationID_ExecutionOrder, @Cost = @MJAIPromptRuns_ConfigurationID_Cost, @CostCurrency = @MJAIPromptRuns_ConfigurationID_CostCurrency, @TokensUsedRollup = @MJAIPromptRuns_ConfigurationID_TokensUsedRollup, @TokensPromptRollup = @MJAIPromptRuns_ConfigurationID_TokensPromptRollup, @TokensCompletionRollup = @MJAIPromptRuns_ConfigurationID_TokensCompletionRollup, @Temperature = @MJAIPromptRuns_ConfigurationID_Temperature, @TopP = @MJAIPromptRuns_ConfigurationID_TopP, @TopK = @MJAIPromptRuns_ConfigurationID_TopK, @MinP = @MJAIPromptRuns_ConfigurationID_MinP, @FrequencyPenalty = @MJAIPromptRuns_ConfigurationID_FrequencyPenalty, @PresencePenalty = @MJAIPromptRuns_ConfigurationID_PresencePenalty, @Seed = @MJAIPromptRuns_ConfigurationID_Seed, @StopSequences = @MJAIPromptRuns_ConfigurationID_StopSequences, @ResponseFormat = @MJAIPromptRuns_ConfigurationID_ResponseFormat, @LogProbs = @MJAIPromptRuns_ConfigurationID_LogProbs, @TopLogProbs = @MJAIPromptRuns_ConfigurationID_TopLogProbs, @DescendantCost = @MJAIPromptRuns_ConfigurationID_DescendantCost, @ValidationAttemptCount = @MJAIPromptRuns_ConfigurationID_ValidationAttemptCount, @SuccessfulValidationCount = @MJAIPromptRuns_ConfigurationID_SuccessfulValidationCount, @FinalValidationPassed = @MJAIPromptRuns_ConfigurationID_FinalValidationPassed, @ValidationBehavior = @MJAIPromptRuns_ConfigurationID_ValidationBehavior, @RetryStrategy = @MJAIPromptRuns_ConfigurationID_RetryStrategy, @MaxRetriesConfigured = @MJAIPromptRuns_ConfigurationID_MaxRetriesConfigured, @FinalValidationError = @MJAIPromptRuns_ConfigurationID_FinalValidationError, @ValidationErrorCount = @MJAIPromptRuns_ConfigurationID_ValidationErrorCount, @CommonValidationError = @MJAIPromptRuns_ConfigurationID_CommonValidationError, @FirstAttemptAt = @MJAIPromptRuns_ConfigurationID_FirstAttemptAt, @LastAttemptAt = @MJAIPromptRuns_ConfigurationID_LastAttemptAt, @TotalRetryDurationMS = @MJAIPromptRuns_ConfigurationID_TotalRetryDurationMS, @ValidationAttempts = @MJAIPromptRuns_ConfigurationID_ValidationAttempts, @ValidationSummary = @MJAIPromptRuns_ConfigurationID_ValidationSummary, @FailoverAttempts = @MJAIPromptRuns_ConfigurationID_FailoverAttempts, @FailoverErrors = @MJAIPromptRuns_ConfigurationID_FailoverErrors, @FailoverDurations = @MJAIPromptRuns_ConfigurationID_FailoverDurations, @OriginalModelID = @MJAIPromptRuns_ConfigurationID_OriginalModelID, @OriginalRequestStartTime = @MJAIPromptRuns_ConfigurationID_OriginalRequestStartTime, @TotalFailoverDuration = @MJAIPromptRuns_ConfigurationID_TotalFailoverDuration, @RerunFromPromptRunID = @MJAIPromptRuns_ConfigurationID_RerunFromPromptRunID, @ModelSelection = @MJAIPromptRuns_ConfigurationID_ModelSelection, @Status = @MJAIPromptRuns_ConfigurationID_Status, @Cancelled = @MJAIPromptRuns_ConfigurationID_Cancelled, @CancellationReason = @MJAIPromptRuns_ConfigurationID_CancellationReason, @ModelPowerRank = @MJAIPromptRuns_ConfigurationID_ModelPowerRank, @SelectionStrategy = @MJAIPromptRuns_ConfigurationID_SelectionStrategy, @CacheHit = @MJAIPromptRuns_ConfigurationID_CacheHit, @CacheKey = @MJAIPromptRuns_ConfigurationID_CacheKey, @JudgeID = @MJAIPromptRuns_ConfigurationID_JudgeID, @JudgeScore = @MJAIPromptRuns_ConfigurationID_JudgeScore, @WasSelectedResult = @MJAIPromptRuns_ConfigurationID_WasSelectedResult, @StreamingEnabled = @MJAIPromptRuns_ConfigurationID_StreamingEnabled, @FirstTokenTime = @MJAIPromptRuns_ConfigurationID_FirstTokenTime, @ErrorDetails = @MJAIPromptRuns_ConfigurationID_ErrorDetails, @ChildPromptID = @MJAIPromptRuns_ConfigurationID_ChildPromptID, @QueueTime = @MJAIPromptRuns_ConfigurationID_QueueTime, @PromptTime = @MJAIPromptRuns_ConfigurationID_PromptTime, @CompletionTime = @MJAIPromptRuns_ConfigurationID_CompletionTime, @ModelSpecificResponseDetails = @MJAIPromptRuns_ConfigurationID_ModelSpecificResponseDetails, @EffortLevel = @MJAIPromptRuns_ConfigurationID_EffortLevel, @RunName = @MJAIPromptRuns_ConfigurationID_RunName, @Comments = @MJAIPromptRuns_ConfigurationID_Comments, @TestRunID = @MJAIPromptRuns_ConfigurationID_TestRunID, @AssistantPrefill = @MJAIPromptRuns_ConfigurationID_AssistantPrefill, @TokensCacheRead = @MJAIPromptRuns_ConfigurationID_TokensCacheRead, @TokensCacheWrite = @MJAIPromptRuns_ConfigurationID_TokensCacheWrite, @TokensCacheReadRollup = @MJAIPromptRuns_ConfigurationID_TokensCacheReadRollup, @TokensCacheWriteRollup = @MJAIPromptRuns_ConfigurationID_TokensCacheWriteRollup, @InputUnitsUsed = @MJAIPromptRuns_ConfigurationID_InputUnitsUsed, @OutputUnitsUsed = @MJAIPromptRuns_ConfigurationID_OutputUnitsUsed, @UsageTypeID = @MJAIPromptRuns_ConfigurationID_UsageTypeID, @ToolCallingMode = @MJAIPromptRuns_ConfigurationID_ToolCallingMode, @UserID = @MJAIPromptRuns_ConfigurationID_UserID

        FETCH NEXT FROM cascade_update_MJAIPromptRuns_ConfigurationID_cursor INTO @MJAIPromptRuns_ConfigurationIDID, @MJAIPromptRuns_ConfigurationID_PromptID, @MJAIPromptRuns_ConfigurationID_ModelID, @MJAIPromptRuns_ConfigurationID_VendorID, @MJAIPromptRuns_ConfigurationID_AgentID, @MJAIPromptRuns_ConfigurationID_ConfigurationID, @MJAIPromptRuns_ConfigurationID_RunAt, @MJAIPromptRuns_ConfigurationID_CompletedAt, @MJAIPromptRuns_ConfigurationID_ExecutionTimeMS, @MJAIPromptRuns_ConfigurationID_Messages, @MJAIPromptRuns_ConfigurationID_Result, @MJAIPromptRuns_ConfigurationID_TokensUsed, @MJAIPromptRuns_ConfigurationID_TokensPrompt, @MJAIPromptRuns_ConfigurationID_TokensCompletion, @MJAIPromptRuns_ConfigurationID_TotalCost, @MJAIPromptRuns_ConfigurationID_Success, @MJAIPromptRuns_ConfigurationID_ErrorMessage, @MJAIPromptRuns_ConfigurationID_ParentID, @MJAIPromptRuns_ConfigurationID_RunType, @MJAIPromptRuns_ConfigurationID_ExecutionOrder, @MJAIPromptRuns_ConfigurationID_Cost, @MJAIPromptRuns_ConfigurationID_CostCurrency, @MJAIPromptRuns_ConfigurationID_TokensUsedRollup, @MJAIPromptRuns_ConfigurationID_TokensPromptRollup, @MJAIPromptRuns_ConfigurationID_TokensCompletionRollup, @MJAIPromptRuns_ConfigurationID_Temperature, @MJAIPromptRuns_ConfigurationID_TopP, @MJAIPromptRuns_ConfigurationID_TopK, @MJAIPromptRuns_ConfigurationID_MinP, @MJAIPromptRuns_ConfigurationID_FrequencyPenalty, @MJAIPromptRuns_ConfigurationID_PresencePenalty, @MJAIPromptRuns_ConfigurationID_Seed, @MJAIPromptRuns_ConfigurationID_StopSequences, @MJAIPromptRuns_ConfigurationID_ResponseFormat, @MJAIPromptRuns_ConfigurationID_LogProbs, @MJAIPromptRuns_ConfigurationID_TopLogProbs, @MJAIPromptRuns_ConfigurationID_DescendantCost, @MJAIPromptRuns_ConfigurationID_ValidationAttemptCount, @MJAIPromptRuns_ConfigurationID_SuccessfulValidationCount, @MJAIPromptRuns_ConfigurationID_FinalValidationPassed, @MJAIPromptRuns_ConfigurationID_ValidationBehavior, @MJAIPromptRuns_ConfigurationID_RetryStrategy, @MJAIPromptRuns_ConfigurationID_MaxRetriesConfigured, @MJAIPromptRuns_ConfigurationID_FinalValidationError, @MJAIPromptRuns_ConfigurationID_ValidationErrorCount, @MJAIPromptRuns_ConfigurationID_CommonValidationError, @MJAIPromptRuns_ConfigurationID_FirstAttemptAt, @MJAIPromptRuns_ConfigurationID_LastAttemptAt, @MJAIPromptRuns_ConfigurationID_TotalRetryDurationMS, @MJAIPromptRuns_ConfigurationID_ValidationAttempts, @MJAIPromptRuns_ConfigurationID_ValidationSummary, @MJAIPromptRuns_ConfigurationID_FailoverAttempts, @MJAIPromptRuns_ConfigurationID_FailoverErrors, @MJAIPromptRuns_ConfigurationID_FailoverDurations, @MJAIPromptRuns_ConfigurationID_OriginalModelID, @MJAIPromptRuns_ConfigurationID_OriginalRequestStartTime, @MJAIPromptRuns_ConfigurationID_TotalFailoverDuration, @MJAIPromptRuns_ConfigurationID_RerunFromPromptRunID, @MJAIPromptRuns_ConfigurationID_ModelSelection, @MJAIPromptRuns_ConfigurationID_Status, @MJAIPromptRuns_ConfigurationID_Cancelled, @MJAIPromptRuns_ConfigurationID_CancellationReason, @MJAIPromptRuns_ConfigurationID_ModelPowerRank, @MJAIPromptRuns_ConfigurationID_SelectionStrategy, @MJAIPromptRuns_ConfigurationID_CacheHit, @MJAIPromptRuns_ConfigurationID_CacheKey, @MJAIPromptRuns_ConfigurationID_JudgeID, @MJAIPromptRuns_ConfigurationID_JudgeScore, @MJAIPromptRuns_ConfigurationID_WasSelectedResult, @MJAIPromptRuns_ConfigurationID_StreamingEnabled, @MJAIPromptRuns_ConfigurationID_FirstTokenTime, @MJAIPromptRuns_ConfigurationID_ErrorDetails, @MJAIPromptRuns_ConfigurationID_ChildPromptID, @MJAIPromptRuns_ConfigurationID_QueueTime, @MJAIPromptRuns_ConfigurationID_PromptTime, @MJAIPromptRuns_ConfigurationID_CompletionTime, @MJAIPromptRuns_ConfigurationID_ModelSpecificResponseDetails, @MJAIPromptRuns_ConfigurationID_EffortLevel, @MJAIPromptRuns_ConfigurationID_RunName, @MJAIPromptRuns_ConfigurationID_Comments, @MJAIPromptRuns_ConfigurationID_TestRunID, @MJAIPromptRuns_ConfigurationID_AssistantPrefill, @MJAIPromptRuns_ConfigurationID_TokensCacheRead, @MJAIPromptRuns_ConfigurationID_TokensCacheWrite, @MJAIPromptRuns_ConfigurationID_TokensCacheReadRollup, @MJAIPromptRuns_ConfigurationID_TokensCacheWriteRollup, @MJAIPromptRuns_ConfigurationID_InputUnitsUsed, @MJAIPromptRuns_ConfigurationID_OutputUnitsUsed, @MJAIPromptRuns_ConfigurationID_UsageTypeID, @MJAIPromptRuns_ConfigurationID_ToolCallingMode, @MJAIPromptRuns_ConfigurationID_UserID
    END

    CLOSE cascade_update_MJAIPromptRuns_ConfigurationID_cursor
    DEALLOCATE cascade_update_MJAIPromptRuns_ConfigurationID_cursor
    
    -- Cascade update on AIResultCache using cursor to call spUpdateAIResultCache
    DECLARE @MJAIResultCache_ConfigurationIDID uniqueidentifier
    DECLARE @MJAIResultCache_ConfigurationID_AIPromptID uniqueidentifier
    DECLARE @MJAIResultCache_ConfigurationID_AIModelID uniqueidentifier
    DECLARE @MJAIResultCache_ConfigurationID_RunAt datetimeoffset
    DECLARE @MJAIResultCache_ConfigurationID_PromptText nvarchar(MAX)
    DECLARE @MJAIResultCache_ConfigurationID_ResultText nvarchar(MAX)
    DECLARE @MJAIResultCache_ConfigurationID_Status nvarchar(50)
    DECLARE @MJAIResultCache_ConfigurationID_ExpiredOn datetimeoffset
    DECLARE @MJAIResultCache_ConfigurationID_VendorID uniqueidentifier
    DECLARE @MJAIResultCache_ConfigurationID_AgentID uniqueidentifier
    DECLARE @MJAIResultCache_ConfigurationID_ConfigurationID uniqueidentifier
    DECLARE @MJAIResultCache_ConfigurationID_PromptEmbedding varbinary(MAX)
    DECLARE @MJAIResultCache_ConfigurationID_PromptRunID uniqueidentifier
    DECLARE cascade_update_MJAIResultCache_ConfigurationID_cursor CURSOR FOR
        SELECT [ID], [AIPromptID], [AIModelID], [RunAt], [PromptText], [ResultText], [Status], [ExpiredOn], [VendorID], [AgentID], [ConfigurationID], [PromptEmbedding], [PromptRunID]
        FROM [${flyway:defaultSchema}].[AIResultCache]
        WHERE [ConfigurationID] = @ID

    OPEN cascade_update_MJAIResultCache_ConfigurationID_cursor
    FETCH NEXT FROM cascade_update_MJAIResultCache_ConfigurationID_cursor INTO @MJAIResultCache_ConfigurationIDID, @MJAIResultCache_ConfigurationID_AIPromptID, @MJAIResultCache_ConfigurationID_AIModelID, @MJAIResultCache_ConfigurationID_RunAt, @MJAIResultCache_ConfigurationID_PromptText, @MJAIResultCache_ConfigurationID_ResultText, @MJAIResultCache_ConfigurationID_Status, @MJAIResultCache_ConfigurationID_ExpiredOn, @MJAIResultCache_ConfigurationID_VendorID, @MJAIResultCache_ConfigurationID_AgentID, @MJAIResultCache_ConfigurationID_ConfigurationID, @MJAIResultCache_ConfigurationID_PromptEmbedding, @MJAIResultCache_ConfigurationID_PromptRunID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJAIResultCache_ConfigurationID_ConfigurationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateAIResultCache] @ID = @MJAIResultCache_ConfigurationIDID, @AIPromptID = @MJAIResultCache_ConfigurationID_AIPromptID, @AIModelID = @MJAIResultCache_ConfigurationID_AIModelID, @RunAt = @MJAIResultCache_ConfigurationID_RunAt, @PromptText = @MJAIResultCache_ConfigurationID_PromptText, @ResultText = @MJAIResultCache_ConfigurationID_ResultText, @Status = @MJAIResultCache_ConfigurationID_Status, @ExpiredOn = @MJAIResultCache_ConfigurationID_ExpiredOn, @VendorID = @MJAIResultCache_ConfigurationID_VendorID, @AgentID = @MJAIResultCache_ConfigurationID_AgentID, @ConfigurationID_Clear = 1, @ConfigurationID = @MJAIResultCache_ConfigurationID_ConfigurationID, @PromptEmbedding = @MJAIResultCache_ConfigurationID_PromptEmbedding, @PromptRunID = @MJAIResultCache_ConfigurationID_PromptRunID

        FETCH NEXT FROM cascade_update_MJAIResultCache_ConfigurationID_cursor INTO @MJAIResultCache_ConfigurationIDID, @MJAIResultCache_ConfigurationID_AIPromptID, @MJAIResultCache_ConfigurationID_AIModelID, @MJAIResultCache_ConfigurationID_RunAt, @MJAIResultCache_ConfigurationID_PromptText, @MJAIResultCache_ConfigurationID_ResultText, @MJAIResultCache_ConfigurationID_Status, @MJAIResultCache_ConfigurationID_ExpiredOn, @MJAIResultCache_ConfigurationID_VendorID, @MJAIResultCache_ConfigurationID_AgentID, @MJAIResultCache_ConfigurationID_ConfigurationID, @MJAIResultCache_ConfigurationID_PromptEmbedding, @MJAIResultCache_ConfigurationID_PromptRunID
    END

    CLOSE cascade_update_MJAIResultCache_ConfigurationID_cursor
    DEALLOCATE cascade_update_MJAIResultCache_ConfigurationID_cursor
    
    -- Cascade update on GraphContradictionSweepVerdict using cursor to call spUpdateGraphContradictionSweepVerdict
    DECLARE @MJGraphContradictionSweepVerdicts_AIConfigurationIDID uniqueidentifier
    DECLARE @MJGraphContradictionSweepVerdicts_AIConfigurationID_GraphID uniqueidentifier
    DECLARE @MJGraphContradictionSweepVerdicts_AIConfigurationID_ConceptAID uniqueidentifier
    DECLARE @MJGraphContradictionSweepVerdicts_AIConfigurationID_ConceptBID uniqueidentifier
    DECLARE @MJGraphContradictionSweepVerdicts_AIConfigurationID_ConceptAFingerprint varchar(64)
    DECLARE @MJGraphContradictionSweepVerdicts_AIConfigurationID_ConceptBFingerprint varchar(64)
    DECLARE @MJGraphContradictionSweepVerdicts_AIConfigurationID_Verdict nvarchar(20)
    DECLARE @MJGraphContradictionSweepVerdicts_AIConfigurationID_Confidence decimal(5, 4)
    DECLARE @MJGraphContradictionSweepVerdicts_AIConfigurationID_AIConfigurationID uniqueidentifier
    DECLARE @MJGraphContradictionSweepVerdicts_AIConfigurationID_PromptRunID uniqueidentifier
    DECLARE @MJGraphContradictionSweepVerdicts_AIConfigurationID_LastEvaluatedAt datetimeoffset
    DECLARE cascade_update_MJGraphContradictionSweepVerdicts_AIConfigurationID_cursor CURSOR FOR
        SELECT [ID], [GraphID], [ConceptAID], [ConceptBID], [ConceptAFingerprint], [ConceptBFingerprint], [Verdict], [Confidence], [AIConfigurationID], [PromptRunID], [LastEvaluatedAt]
        FROM [${flyway:defaultSchema}].[GraphContradictionSweepVerdict]
        WHERE [AIConfigurationID] = @ID

    OPEN cascade_update_MJGraphContradictionSweepVerdicts_AIConfigurationID_cursor
    FETCH NEXT FROM cascade_update_MJGraphContradictionSweepVerdicts_AIConfigurationID_cursor INTO @MJGraphContradictionSweepVerdicts_AIConfigurationIDID, @MJGraphContradictionSweepVerdicts_AIConfigurationID_GraphID, @MJGraphContradictionSweepVerdicts_AIConfigurationID_ConceptAID, @MJGraphContradictionSweepVerdicts_AIConfigurationID_ConceptBID, @MJGraphContradictionSweepVerdicts_AIConfigurationID_ConceptAFingerprint, @MJGraphContradictionSweepVerdicts_AIConfigurationID_ConceptBFingerprint, @MJGraphContradictionSweepVerdicts_AIConfigurationID_Verdict, @MJGraphContradictionSweepVerdicts_AIConfigurationID_Confidence, @MJGraphContradictionSweepVerdicts_AIConfigurationID_AIConfigurationID, @MJGraphContradictionSweepVerdicts_AIConfigurationID_PromptRunID, @MJGraphContradictionSweepVerdicts_AIConfigurationID_LastEvaluatedAt

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJGraphContradictionSweepVerdicts_AIConfigurationID_AIConfigurationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateGraphContradictionSweepVerdict] @ID = @MJGraphContradictionSweepVerdicts_AIConfigurationIDID, @GraphID = @MJGraphContradictionSweepVerdicts_AIConfigurationID_GraphID, @ConceptAID = @MJGraphContradictionSweepVerdicts_AIConfigurationID_ConceptAID, @ConceptBID = @MJGraphContradictionSweepVerdicts_AIConfigurationID_ConceptBID, @ConceptAFingerprint = @MJGraphContradictionSweepVerdicts_AIConfigurationID_ConceptAFingerprint, @ConceptBFingerprint = @MJGraphContradictionSweepVerdicts_AIConfigurationID_ConceptBFingerprint, @Verdict = @MJGraphContradictionSweepVerdicts_AIConfigurationID_Verdict, @Confidence = @MJGraphContradictionSweepVerdicts_AIConfigurationID_Confidence, @AIConfigurationID_Clear = 1, @AIConfigurationID = @MJGraphContradictionSweepVerdicts_AIConfigurationID_AIConfigurationID, @PromptRunID = @MJGraphContradictionSweepVerdicts_AIConfigurationID_PromptRunID, @LastEvaluatedAt = @MJGraphContradictionSweepVerdicts_AIConfigurationID_LastEvaluatedAt

        FETCH NEXT FROM cascade_update_MJGraphContradictionSweepVerdicts_AIConfigurationID_cursor INTO @MJGraphContradictionSweepVerdicts_AIConfigurationIDID, @MJGraphContradictionSweepVerdicts_AIConfigurationID_GraphID, @MJGraphContradictionSweepVerdicts_AIConfigurationID_ConceptAID, @MJGraphContradictionSweepVerdicts_AIConfigurationID_ConceptBID, @MJGraphContradictionSweepVerdicts_AIConfigurationID_ConceptAFingerprint, @MJGraphContradictionSweepVerdicts_AIConfigurationID_ConceptBFingerprint, @MJGraphContradictionSweepVerdicts_AIConfigurationID_Verdict, @MJGraphContradictionSweepVerdicts_AIConfigurationID_Confidence, @MJGraphContradictionSweepVerdicts_AIConfigurationID_AIConfigurationID, @MJGraphContradictionSweepVerdicts_AIConfigurationID_PromptRunID, @MJGraphContradictionSweepVerdicts_AIConfigurationID_LastEvaluatedAt
    END

    CLOSE cascade_update_MJGraphContradictionSweepVerdicts_AIConfigurationID_cursor
    DEALLOCATE cascade_update_MJGraphContradictionSweepVerdicts_AIConfigurationID_cursor
    
    -- WARNING: GraphExtractionEvaluationRun has nullable FK to AIConfiguration but doesn't allow update API - cascade operation will fail
    -- This will cause the delete operation to fail due to referential integrity
    
    -- Cascade update on ScopedPromptConfig using cursor to call spUpdateScopedPromptConfig
    DECLARE @MJScopedPromptConfigs_ConfigurationIDID uniqueidentifier
    DECLARE @MJScopedPromptConfigs_ConfigurationID_PromptID uniqueidentifier
    DECLARE @MJScopedPromptConfigs_ConfigurationID_Description nvarchar(MAX)
    DECLARE @MJScopedPromptConfigs_ConfigurationID_PrimaryScopeEntityID uniqueidentifier
    DECLARE @MJScopedPromptConfigs_ConfigurationID_PrimaryScopeRecordID nvarchar(100)
    DECLARE @MJScopedPromptConfigs_ConfigurationID_SecondaryScopes nvarchar(MAX)
    DECLARE @MJScopedPromptConfigs_ConfigurationID_Status nvarchar(20)
    DECLARE @MJScopedPromptConfigs_ConfigurationID_Priority int
    DECLARE @MJScopedPromptConfigs_ConfigurationID_ModelID uniqueidentifier
    DECLARE @MJScopedPromptConfigs_ConfigurationID_VendorID uniqueidentifier
    DECLARE @MJScopedPromptConfigs_ConfigurationID_ConfigurationID uniqueidentifier
    DECLARE @MJScopedPromptConfigs_ConfigurationID_Temperature decimal(3, 2)
    DECLARE @MJScopedPromptConfigs_ConfigurationID_TopP decimal(3, 2)
    DECLARE @MJScopedPromptConfigs_ConfigurationID_TopK int
    DECLARE @MJScopedPromptConfigs_ConfigurationID_MinP decimal(3, 2)
    DECLARE @MJScopedPromptConfigs_ConfigurationID_FrequencyPenalty decimal(3, 2)
    DECLARE @MJScopedPromptConfigs_ConfigurationID_PresencePenalty decimal(3, 2)
    DECLARE @MJScopedPromptConfigs_ConfigurationID_Seed int
    DECLARE @MJScopedPromptConfigs_ConfigurationID_StopSequences nvarchar(1000)
    DECLARE @MJScopedPromptConfigs_ConfigurationID_ResponseFormat nvarchar(20)
    DECLARE @MJScopedPromptConfigs_ConfigurationID_EffortLevel int
    DECLARE cascade_update_MJScopedPromptConfigs_ConfigurationID_cursor CURSOR FOR
        SELECT [ID], [PromptID], [Description], [PrimaryScopeEntityID], [PrimaryScopeRecordID], [SecondaryScopes], [Status], [Priority], [ModelID], [VendorID], [ConfigurationID], [Temperature], [TopP], [TopK], [MinP], [FrequencyPenalty], [PresencePenalty], [Seed], [StopSequences], [ResponseFormat], [EffortLevel]
        FROM [${flyway:defaultSchema}].[ScopedPromptConfig]
        WHERE [ConfigurationID] = @ID

    OPEN cascade_update_MJScopedPromptConfigs_ConfigurationID_cursor
    FETCH NEXT FROM cascade_update_MJScopedPromptConfigs_ConfigurationID_cursor INTO @MJScopedPromptConfigs_ConfigurationIDID, @MJScopedPromptConfigs_ConfigurationID_PromptID, @MJScopedPromptConfigs_ConfigurationID_Description, @MJScopedPromptConfigs_ConfigurationID_PrimaryScopeEntityID, @MJScopedPromptConfigs_ConfigurationID_PrimaryScopeRecordID, @MJScopedPromptConfigs_ConfigurationID_SecondaryScopes, @MJScopedPromptConfigs_ConfigurationID_Status, @MJScopedPromptConfigs_ConfigurationID_Priority, @MJScopedPromptConfigs_ConfigurationID_ModelID, @MJScopedPromptConfigs_ConfigurationID_VendorID, @MJScopedPromptConfigs_ConfigurationID_ConfigurationID, @MJScopedPromptConfigs_ConfigurationID_Temperature, @MJScopedPromptConfigs_ConfigurationID_TopP, @MJScopedPromptConfigs_ConfigurationID_TopK, @MJScopedPromptConfigs_ConfigurationID_MinP, @MJScopedPromptConfigs_ConfigurationID_FrequencyPenalty, @MJScopedPromptConfigs_ConfigurationID_PresencePenalty, @MJScopedPromptConfigs_ConfigurationID_Seed, @MJScopedPromptConfigs_ConfigurationID_StopSequences, @MJScopedPromptConfigs_ConfigurationID_ResponseFormat, @MJScopedPromptConfigs_ConfigurationID_EffortLevel

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJScopedPromptConfigs_ConfigurationID_ConfigurationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateScopedPromptConfig] @ID = @MJScopedPromptConfigs_ConfigurationIDID, @PromptID = @MJScopedPromptConfigs_ConfigurationID_PromptID, @Description = @MJScopedPromptConfigs_ConfigurationID_Description, @PrimaryScopeEntityID = @MJScopedPromptConfigs_ConfigurationID_PrimaryScopeEntityID, @PrimaryScopeRecordID = @MJScopedPromptConfigs_ConfigurationID_PrimaryScopeRecordID, @SecondaryScopes = @MJScopedPromptConfigs_ConfigurationID_SecondaryScopes, @Status = @MJScopedPromptConfigs_ConfigurationID_Status, @Priority = @MJScopedPromptConfigs_ConfigurationID_Priority, @ModelID = @MJScopedPromptConfigs_ConfigurationID_ModelID, @VendorID = @MJScopedPromptConfigs_ConfigurationID_VendorID, @ConfigurationID_Clear = 1, @ConfigurationID = @MJScopedPromptConfigs_ConfigurationID_ConfigurationID, @Temperature = @MJScopedPromptConfigs_ConfigurationID_Temperature, @TopP = @MJScopedPromptConfigs_ConfigurationID_TopP, @TopK = @MJScopedPromptConfigs_ConfigurationID_TopK, @MinP = @MJScopedPromptConfigs_ConfigurationID_MinP, @FrequencyPenalty = @MJScopedPromptConfigs_ConfigurationID_FrequencyPenalty, @PresencePenalty = @MJScopedPromptConfigs_ConfigurationID_PresencePenalty, @Seed = @MJScopedPromptConfigs_ConfigurationID_Seed, @StopSequences = @MJScopedPromptConfigs_ConfigurationID_StopSequences, @ResponseFormat = @MJScopedPromptConfigs_ConfigurationID_ResponseFormat, @EffortLevel = @MJScopedPromptConfigs_ConfigurationID_EffortLevel

        FETCH NEXT FROM cascade_update_MJScopedPromptConfigs_ConfigurationID_cursor INTO @MJScopedPromptConfigs_ConfigurationIDID, @MJScopedPromptConfigs_ConfigurationID_PromptID, @MJScopedPromptConfigs_ConfigurationID_Description, @MJScopedPromptConfigs_ConfigurationID_PrimaryScopeEntityID, @MJScopedPromptConfigs_ConfigurationID_PrimaryScopeRecordID, @MJScopedPromptConfigs_ConfigurationID_SecondaryScopes, @MJScopedPromptConfigs_ConfigurationID_Status, @MJScopedPromptConfigs_ConfigurationID_Priority, @MJScopedPromptConfigs_ConfigurationID_ModelID, @MJScopedPromptConfigs_ConfigurationID_VendorID, @MJScopedPromptConfigs_ConfigurationID_ConfigurationID, @MJScopedPromptConfigs_ConfigurationID_Temperature, @MJScopedPromptConfigs_ConfigurationID_TopP, @MJScopedPromptConfigs_ConfigurationID_TopK, @MJScopedPromptConfigs_ConfigurationID_MinP, @MJScopedPromptConfigs_ConfigurationID_FrequencyPenalty, @MJScopedPromptConfigs_ConfigurationID_PresencePenalty, @MJScopedPromptConfigs_ConfigurationID_Seed, @MJScopedPromptConfigs_ConfigurationID_StopSequences, @MJScopedPromptConfigs_ConfigurationID_ResponseFormat, @MJScopedPromptConfigs_ConfigurationID_EffortLevel
    END

    CLOSE cascade_update_MJScopedPromptConfigs_ConfigurationID_cursor
    DEALLOCATE cascade_update_MJScopedPromptConfigs_ConfigurationID_cursor
    
    -- Cascade update on UserRoutine using cursor to call spUpdateUserRoutine
    DECLARE @MJUserRoutines_AgentConfigurationIDID uniqueidentifier
    DECLARE @MJUserRoutines_AgentConfigurationID_UserID uniqueidentifier
    DECLARE @MJUserRoutines_AgentConfigurationID_EnvironmentID uniqueidentifier
    DECLARE @MJUserRoutines_AgentConfigurationID_Name nvarchar(255)
    DECLARE @MJUserRoutines_AgentConfigurationID_Description nvarchar(MAX)
    DECLARE @MJUserRoutines_AgentConfigurationID_Status nvarchar(20)
    DECLARE @MJUserRoutines_AgentConfigurationID_RoutineType nvarchar(20)
    DECLARE @MJUserRoutines_AgentConfigurationID_TargetType nvarchar(20)
    DECLARE @MJUserRoutines_AgentConfigurationID_TargetID uniqueidentifier
    DECLARE @MJUserRoutines_AgentConfigurationID_InitialMessage nvarchar(MAX)
    DECLARE @MJUserRoutines_AgentConfigurationID_StartingPayload nvarchar(MAX)
    DECLARE @MJUserRoutines_AgentConfigurationID_RequestedSkillIDs nvarchar(MAX)
    DECLARE @MJUserRoutines_AgentConfigurationID_CronExpression nvarchar(100)
    DECLARE @MJUserRoutines_AgentConfigurationID_StartAt datetimeoffset
    DECLARE @MJUserRoutines_AgentConfigurationID_EndAt datetimeoffset
    DECLARE @MJUserRoutines_AgentConfigurationID_NotificationTemplateID uniqueidentifier
    DECLARE @MJUserRoutines_AgentConfigurationID_Timezone nvarchar(100)
    DECLARE @MJUserRoutines_AgentConfigurationID_NextRunAt datetimeoffset
    DECLARE @MJUserRoutines_AgentConfigurationID_LastRunAt datetimeoffset
    DECLARE @MJUserRoutines_AgentConfigurationID_LastRunStatus nvarchar(20)
    DECLARE @MJUserRoutines_AgentConfigurationID_LastResultHash nvarchar(100)
    DECLARE @MJUserRoutines_AgentConfigurationID_NotifyCondition nvarchar(20)
    DECLARE @MJUserRoutines_AgentConfigurationID_NotifyViaInApp bit
    DECLARE @MJUserRoutines_AgentConfigurationID_NotifyViaEmail bit
    DECLARE @MJUserRoutines_AgentConfigurationID_ConversationID uniqueidentifier
    DECLARE @MJUserRoutines_AgentConfigurationID_ScheduleMode nvarchar(20)
    DECLARE @MJUserRoutines_AgentConfigurationID_WakeConfiguration nvarchar(MAX)
    DECLARE @MJUserRoutines_AgentConfigurationID_LastCheckedAt datetimeoffset
    DECLARE @MJUserRoutines_AgentConfigurationID_AgentConfigurationID uniqueidentifier
    DECLARE cascade_update_MJUserRoutines_AgentConfigurationID_cursor CURSOR FOR
        SELECT [ID], [UserID], [EnvironmentID], [Name], [Description], [Status], [RoutineType], [TargetType], [TargetID], [InitialMessage], [StartingPayload], [RequestedSkillIDs], [CronExpression], [StartAt], [EndAt], [NotificationTemplateID], [Timezone], [NextRunAt], [LastRunAt], [LastRunStatus], [LastResultHash], [NotifyCondition], [NotifyViaInApp], [NotifyViaEmail], [ConversationID], [ScheduleMode], [WakeConfiguration], [LastCheckedAt], [AgentConfigurationID]
        FROM [${flyway:defaultSchema}].[UserRoutine]
        WHERE [AgentConfigurationID] = @ID

    OPEN cascade_update_MJUserRoutines_AgentConfigurationID_cursor
    FETCH NEXT FROM cascade_update_MJUserRoutines_AgentConfigurationID_cursor INTO @MJUserRoutines_AgentConfigurationIDID, @MJUserRoutines_AgentConfigurationID_UserID, @MJUserRoutines_AgentConfigurationID_EnvironmentID, @MJUserRoutines_AgentConfigurationID_Name, @MJUserRoutines_AgentConfigurationID_Description, @MJUserRoutines_AgentConfigurationID_Status, @MJUserRoutines_AgentConfigurationID_RoutineType, @MJUserRoutines_AgentConfigurationID_TargetType, @MJUserRoutines_AgentConfigurationID_TargetID, @MJUserRoutines_AgentConfigurationID_InitialMessage, @MJUserRoutines_AgentConfigurationID_StartingPayload, @MJUserRoutines_AgentConfigurationID_RequestedSkillIDs, @MJUserRoutines_AgentConfigurationID_CronExpression, @MJUserRoutines_AgentConfigurationID_StartAt, @MJUserRoutines_AgentConfigurationID_EndAt, @MJUserRoutines_AgentConfigurationID_NotificationTemplateID, @MJUserRoutines_AgentConfigurationID_Timezone, @MJUserRoutines_AgentConfigurationID_NextRunAt, @MJUserRoutines_AgentConfigurationID_LastRunAt, @MJUserRoutines_AgentConfigurationID_LastRunStatus, @MJUserRoutines_AgentConfigurationID_LastResultHash, @MJUserRoutines_AgentConfigurationID_NotifyCondition, @MJUserRoutines_AgentConfigurationID_NotifyViaInApp, @MJUserRoutines_AgentConfigurationID_NotifyViaEmail, @MJUserRoutines_AgentConfigurationID_ConversationID, @MJUserRoutines_AgentConfigurationID_ScheduleMode, @MJUserRoutines_AgentConfigurationID_WakeConfiguration, @MJUserRoutines_AgentConfigurationID_LastCheckedAt, @MJUserRoutines_AgentConfigurationID_AgentConfigurationID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJUserRoutines_AgentConfigurationID_AgentConfigurationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateUserRoutine] @ID = @MJUserRoutines_AgentConfigurationIDID, @UserID = @MJUserRoutines_AgentConfigurationID_UserID, @EnvironmentID = @MJUserRoutines_AgentConfigurationID_EnvironmentID, @Name = @MJUserRoutines_AgentConfigurationID_Name, @Description = @MJUserRoutines_AgentConfigurationID_Description, @Status = @MJUserRoutines_AgentConfigurationID_Status, @RoutineType = @MJUserRoutines_AgentConfigurationID_RoutineType, @TargetType = @MJUserRoutines_AgentConfigurationID_TargetType, @TargetID = @MJUserRoutines_AgentConfigurationID_TargetID, @InitialMessage = @MJUserRoutines_AgentConfigurationID_InitialMessage, @StartingPayload = @MJUserRoutines_AgentConfigurationID_StartingPayload, @RequestedSkillIDs = @MJUserRoutines_AgentConfigurationID_RequestedSkillIDs, @CronExpression = @MJUserRoutines_AgentConfigurationID_CronExpression, @StartAt = @MJUserRoutines_AgentConfigurationID_StartAt, @EndAt = @MJUserRoutines_AgentConfigurationID_EndAt, @NotificationTemplateID = @MJUserRoutines_AgentConfigurationID_NotificationTemplateID, @Timezone = @MJUserRoutines_AgentConfigurationID_Timezone, @NextRunAt = @MJUserRoutines_AgentConfigurationID_NextRunAt, @LastRunAt = @MJUserRoutines_AgentConfigurationID_LastRunAt, @LastRunStatus = @MJUserRoutines_AgentConfigurationID_LastRunStatus, @LastResultHash = @MJUserRoutines_AgentConfigurationID_LastResultHash, @NotifyCondition = @MJUserRoutines_AgentConfigurationID_NotifyCondition, @NotifyViaInApp = @MJUserRoutines_AgentConfigurationID_NotifyViaInApp, @NotifyViaEmail = @MJUserRoutines_AgentConfigurationID_NotifyViaEmail, @ConversationID = @MJUserRoutines_AgentConfigurationID_ConversationID, @ScheduleMode = @MJUserRoutines_AgentConfigurationID_ScheduleMode, @WakeConfiguration = @MJUserRoutines_AgentConfigurationID_WakeConfiguration, @LastCheckedAt = @MJUserRoutines_AgentConfigurationID_LastCheckedAt, @AgentConfigurationID_Clear = 1, @AgentConfigurationID = @MJUserRoutines_AgentConfigurationID_AgentConfigurationID

        FETCH NEXT FROM cascade_update_MJUserRoutines_AgentConfigurationID_cursor INTO @MJUserRoutines_AgentConfigurationIDID, @MJUserRoutines_AgentConfigurationID_UserID, @MJUserRoutines_AgentConfigurationID_EnvironmentID, @MJUserRoutines_AgentConfigurationID_Name, @MJUserRoutines_AgentConfigurationID_Description, @MJUserRoutines_AgentConfigurationID_Status, @MJUserRoutines_AgentConfigurationID_RoutineType, @MJUserRoutines_AgentConfigurationID_TargetType, @MJUserRoutines_AgentConfigurationID_TargetID, @MJUserRoutines_AgentConfigurationID_InitialMessage, @MJUserRoutines_AgentConfigurationID_StartingPayload, @MJUserRoutines_AgentConfigurationID_RequestedSkillIDs, @MJUserRoutines_AgentConfigurationID_CronExpression, @MJUserRoutines_AgentConfigurationID_StartAt, @MJUserRoutines_AgentConfigurationID_EndAt, @MJUserRoutines_AgentConfigurationID_NotificationTemplateID, @MJUserRoutines_AgentConfigurationID_Timezone, @MJUserRoutines_AgentConfigurationID_NextRunAt, @MJUserRoutines_AgentConfigurationID_LastRunAt, @MJUserRoutines_AgentConfigurationID_LastRunStatus, @MJUserRoutines_AgentConfigurationID_LastResultHash, @MJUserRoutines_AgentConfigurationID_NotifyCondition, @MJUserRoutines_AgentConfigurationID_NotifyViaInApp, @MJUserRoutines_AgentConfigurationID_NotifyViaEmail, @MJUserRoutines_AgentConfigurationID_ConversationID, @MJUserRoutines_AgentConfigurationID_ScheduleMode, @MJUserRoutines_AgentConfigurationID_WakeConfiguration, @MJUserRoutines_AgentConfigurationID_LastCheckedAt, @MJUserRoutines_AgentConfigurationID_AgentConfigurationID
    END

    CLOSE cascade_update_MJUserRoutines_AgentConfigurationID_cursor
    DEALLOCATE cascade_update_MJUserRoutines_AgentConfigurationID_cursor
    

    DELETE FROM
        [${flyway:defaultSchema}].[AIConfiguration]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIConfiguration] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIConfiguration] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIConfiguration] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: AI Configurations */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIConfiguration] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIConfiguration] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIConfiguration] TO [cdp_Developer], [cdp_Integration];

/* SQL text to insert 5 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f563efd1-0863-4ab8-80df-321163976624' OR (EntityID = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND Name = 'Graph')) BEGIN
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
            'f563efd1-0863-4ab8-80df-321163976624',
            '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', -- Entity: MJ: Graph Contradiction Sweep Verdicts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1'),
            'Graph',
            'Graph',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6e89c206-f205-47e7-a603-923403654323' OR (EntityID = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND Name = 'ConceptA')) BEGIN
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
            '6e89c206-f205-47e7-a603-923403654323',
            '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', -- Entity: MJ: Graph Contradiction Sweep Verdicts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1'),
            'ConceptA',
            'Concept A',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '671b60fc-30b7-4a3f-888a-13e95ac4515e' OR (EntityID = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND Name = 'ConceptB')) BEGIN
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
            '671b60fc-30b7-4a3f-888a-13e95ac4515e',
            '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', -- Entity: MJ: Graph Contradiction Sweep Verdicts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1'),
            'ConceptB',
            'Concept B',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a7d13cc7-b17c-48d2-b20c-ec2266993a77' OR (EntityID = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND Name = 'AIConfiguration')) BEGIN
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
            'a7d13cc7-b17c-48d2-b20c-ec2266993a77',
            '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', -- Entity: MJ: Graph Contradiction Sweep Verdicts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1'),
            'AIConfiguration',
            'AI Configuration',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'eb9c4895-7a9e-4466-9a3c-db54168d5e35' OR (EntityID = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND Name = 'PromptRun')) BEGIN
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
            'eb9c4895-7a9e-4466-9a3c-db54168d5e35',
            '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', -- Entity: MJ: Graph Contradiction Sweep Verdicts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1'),
            'PromptRun',
            'Prompt Run',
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

/* SQL text to sync entity indexes (4 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8a70480e-d30e-43d9-90e3-ab981c463d11', '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', 'IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_AIConfigurationID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_AIConfigurationID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '76d28bd2-73fa-45ff-ba6f-7458849b1f7e', ei.[ID], 'C77E3AD0-A147-4384-961A-C3B9C1DDDCC3', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_AIConfigurationID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'b7fba596-d3fb-4a03-a601-e8a4be414008', '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', 'IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_ConceptAID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_ConceptAID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '004bed0d-2d91-409b-8a9d-fbddcf8d52ef', ei.[ID], '6C2162A0-BB4B-4360-BEF3-33F2C76C13E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_ConceptAID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'a31aab10-92a7-4b64-8118-74844447b36b', '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', 'IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_ConceptBID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_ConceptBID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f41a4dc4-8af9-46cd-a714-afebb71b3b40', ei.[ID], 'FBB28C1A-330E-4564-8F3A-5E718F49AD08', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_ConceptBID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'a113c477-9d92-4862-a719-b777b0380e42', '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1', 'IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_PromptRunID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_PromptRunID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '024862dc-cc4b-4115-abf8-328a655392b8', ei.[ID], 'D5457519-1504-43CE-92C1-5481A5A37887', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1A7EC1B7-35E3-46AE-9104-B3F6D99E6EC1' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_GraphContradictionSweepVerdict_PromptRunID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

