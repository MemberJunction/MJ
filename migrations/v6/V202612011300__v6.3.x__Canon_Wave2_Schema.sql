-- =============================================================================
-- Canon Wave 2 Schema Migration (EntityIndex / EntityIndexField + GraphLink)
--
--  1. EntityIndex (MJ: Entity Indices): database indexes on each entity's base
--     table (Status = Active) and advisor proposals (Status = Proposed / Rejected),
--     carried over from MJ #6932 (#6801) under Wave 2 Option A.
--  2. EntityIndexField (MJ: Entity Index Fields): ordered key and INCLUDE column
--     or expression entries for each EntityIndex row.
--  3. GraphLink (MJ: Graph Links, D70): polymorphic link from any MJ record
--     (EntityID, RecordID) to a Graph with LinkType (Owns, Scope, References,
--     Source, Other; default References), optional Description, Sequence, and
--     Metadata. Uniqueness per (GraphID, EntityID, RecordID, LinkType) and
--     lookup index on (EntityID, RecordID).
--  4. Update spDeleteEntityWithCoreDependencies for EntityIndex, EntityIndexField,
--     and GraphLink foreign keys.
--
-- Companion PostgreSQL migration:
--   migrations-pg/v6/V202612011300__v6.3.x__Canon_Wave2_Schema.pg.sql
-- =============================================================================


-- ── 1. EntityIndex ──────────────────────────────────────────────────────────────────────
CREATE TABLE [${flyway:defaultSchema}].[EntityIndex] (
    [ID]               UNIQUEIDENTIFIER NOT NULL CONSTRAINT [DF_EntityIndex_ID] DEFAULT (newsequentialid()),
    [EntityID]         UNIQUEIDENTIFIER NOT NULL,
    [Name]             NVARCHAR(255)    COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [IndexType]        NVARCHAR(20)     COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL CONSTRAINT [DF_EntityIndex_IndexType] DEFAULT (N'BTree'),
    [NativeType]       NVARCHAR(100)    COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL CONSTRAINT [DF_EntityIndex_NativeType] DEFAULT (N''),
    [IsUnique]         BIT              NOT NULL CONSTRAINT [DF_EntityIndex_IsUnique] DEFAULT (0),
    [IsPrimaryKey]     BIT              NOT NULL CONSTRAINT [DF_EntityIndex_IsPrimaryKey] DEFAULT (0),
    [IsClustered]      BIT              NOT NULL CONSTRAINT [DF_EntityIndex_IsClustered] DEFAULT (0),
    [FilterDefinition] NVARCHAR(MAX)    COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [HasExpressions]   BIT              NOT NULL CONSTRAINT [DF_EntityIndex_HasExpressions] DEFAULT (0),
    [Source]           NVARCHAR(20)     COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL CONSTRAINT [DF_EntityIndex_Source] DEFAULT (N'Database'),
    [Status]           NVARCHAR(20)     COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL CONSTRAINT [DF_EntityIndex_Status] DEFAULT (N'Active'),
    [Description]      NVARCHAR(MAX)    COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    CONSTRAINT [PK_EntityIndex] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_EntityIndex_Entity] FOREIGN KEY ([EntityID])
        REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [UQ_EntityIndex_EntityID_Name] UNIQUE ([EntityID], [Name]),
    CONSTRAINT [CK_EntityIndex_IndexType] CHECK ([IndexType] IN ('BTree', 'Hash', 'FullText', 'Columnstore', 'GIN', 'GiST', 'BRIN', 'Spatial', 'XML', 'Other')),
    CONSTRAINT [CK_EntityIndex_Source]    CHECK ([Source] IN ('Database', 'CodeGen', 'DBAutoDoc')),
    CONSTRAINT [CK_EntityIndex_Status]    CHECK ([Status] IN ('Active', 'Proposed', 'Rejected'))
);
GO

EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Database indexes on each entity''s base table (Status = Active) and index proposals from advisors such as DBAutoDoc (Status = Proposed or Rejected). Kept in sync with the database catalog by CodeGen.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndex';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'The entity whose base table owns this index.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndex', @level2type = N'COLUMN', @level2name = N'EntityID';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'The index name in the database (or proposed index name when Status is Proposed/Rejected).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndex', @level2type = N'COLUMN', @level2name = N'Name';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Normalized cross-database index type: BTree, Hash, FullText, Columnstore, GIN, GiST, BRIN, Spatial, XML, or Other.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndex', @level2type = N'COLUMN', @level2name = N'IndexType';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Database-native index type or access method name (for example CLUSTERED, NONCLUSTERED, btree, gin).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndex', @level2type = N'COLUMN', @level2name = N'NativeType';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'True when the index enforces uniqueness across its key columns.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndex', @level2type = N'COLUMN', @level2name = N'IsUnique';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'True when this index backs the table''s primary key constraint.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndex', @level2type = N'COLUMN', @level2name = N'IsPrimaryKey';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'True when the index is clustered (SQL Server CLUSTERED / CLUSTERED COLUMNSTORE or PostgreSQL indisclustered).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndex', @level2type = N'COLUMN', @level2name = N'IsClustered';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Predicate expression for a filtered (SQL Server) or partial (PostgreSQL) index; NULL when unfiltered.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndex', @level2type = N'COLUMN', @level2name = N'FilterDefinition';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'True when one or more key parts are expressions rather than plain base-table columns.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndex', @level2type = N'COLUMN', @level2name = N'HasExpressions';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Origin of the index record: Database (discovered in catalog), CodeGen (auto-generated IDX_AUTO_MJ_FKEY_* index), or DBAutoDoc (proposed by DBAutoDoc Index Advisor).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndex', @level2type = N'COLUMN', @level2name = N'Source';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Lifecycle status of the index: Active (exists in database), Proposed (recommended but not yet created), or Rejected (proposal dismissed).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndex', @level2type = N'COLUMN', @level2name = N'Status';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Optional human-readable description or advisor rationale for why this index exists or is proposed.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndex', @level2type = N'COLUMN', @level2name = N'Description';
GO


-- ── 2. EntityIndexField ─────────────────────────────────────────────────────────────────
CREATE TABLE [${flyway:defaultSchema}].[EntityIndexField] (
    [ID]            UNIQUEIDENTIFIER NOT NULL CONSTRAINT [DF_EntityIndexField_ID] DEFAULT (newsequentialid()),
    [EntityIndexID] UNIQUEIDENTIFIER NOT NULL,
    [EntityFieldID] UNIQUEIDENTIFIER NULL,
    [Expression]    NVARCHAR(MAX)    COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Sequence]      INT              NOT NULL,
    [Role]          NVARCHAR(20)     COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL CONSTRAINT [DF_EntityIndexField_Role] DEFAULT (N'Key'),
    [SortDirection] NVARCHAR(10)     COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL CONSTRAINT [DF_EntityIndexField_SortDirection] DEFAULT (N'ASC'),
    CONSTRAINT [PK_EntityIndexField] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_EntityIndexField_EntityIndex] FOREIGN KEY ([EntityIndexID])
        REFERENCES [${flyway:defaultSchema}].[EntityIndex]([ID]) ON DELETE CASCADE,
    CONSTRAINT [FK_EntityIndexField_EntityField] FOREIGN KEY ([EntityFieldID])
        REFERENCES [${flyway:defaultSchema}].[EntityField]([ID]) ON DELETE CASCADE,
    CONSTRAINT [UQ_EntityIndexField_Index_Sequence] UNIQUE ([EntityIndexID], [Sequence]),
    CONSTRAINT [CK_EntityIndexField_Role]          CHECK ([Role] IN ('Key', 'Include')),
    CONSTRAINT [CK_EntityIndexField_SortDirection] CHECK ([SortDirection] IN ('ASC', 'DESC')),
    CONSTRAINT [CK_EntityIndexField_ColumnOrExpression] CHECK ([EntityFieldID] IS NOT NULL OR [Expression] IS NOT NULL)
);
GO

EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Ordered key and INCLUDE column (or expression) entries belonging to an EntityIndex.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndexField';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'The parent EntityIndex row.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndexField', @level2type = N'COLUMN', @level2name = N'EntityIndexID';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'The indexed entity field, or NULL when this key position is an expression.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndexField', @level2type = N'COLUMN', @level2name = N'EntityFieldID';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Expression text for an expression key part when EntityFieldID is NULL (for example lower(email)).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndexField', @level2type = N'COLUMN', @level2name = N'Expression';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'1-based ordinal position within the index (key parts first, followed by INCLUDE columns).', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndexField', @level2type = N'COLUMN', @level2name = N'Sequence';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Whether this entry is a Key column/expression or a non-key Include column.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndexField', @level2type = N'COLUMN', @level2name = N'Role';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Sort direction of a Key column (ASC or DESC). INCLUDE columns default to ASC.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'EntityIndexField', @level2type = N'COLUMN', @level2name = N'SortDirection';
GO


-- ── 3. GraphLink (MJ: Graph Links, D70) ─────────────────────────────────────────────────
CREATE TABLE [${flyway:defaultSchema}].[GraphLink] (
    [ID]          UNIQUEIDENTIFIER NOT NULL CONSTRAINT [DF_GraphLink_ID] DEFAULT (newsequentialid()),
    [GraphID]     UNIQUEIDENTIFIER NOT NULL,
    [EntityID]    UNIQUEIDENTIFIER NOT NULL,
    [RecordID]    NVARCHAR(700)    COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [LinkType]    NVARCHAR(20)     COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL CONSTRAINT [DF_GraphLink_LinkType] DEFAULT (N'References'),
    [Description] NVARCHAR(MAX)    COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Sequence]    INT              NULL,
    [Metadata]    NVARCHAR(MAX)    COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    CONSTRAINT [PK_GraphLink] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_GraphLink_Graph] FOREIGN KEY ([GraphID])
        REFERENCES [${flyway:defaultSchema}].[Graph]([ID]) ON DELETE CASCADE,
    CONSTRAINT [FK_GraphLink_Entity] FOREIGN KEY ([EntityID])
        REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [UQ_GraphLink_Graph_Entity_Record_Type] UNIQUE ([GraphID], [EntityID], [RecordID], [LinkType]),
    CONSTRAINT [CK_GraphLink_LinkType] CHECK ([LinkType] IN ('Owns', 'Scope', 'References', 'Source', 'Other'))
);
GO

CREATE NONCLUSTERED INDEX [IX_GraphLink_Entity_Record]
    ON [${flyway:defaultSchema}].[GraphLink] ([EntityID], [RecordID]);
GO

EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Polymorphic links connecting any MemberJunction record (EntityID, RecordID) to a Graph. Informational link only: grants no permissions and does not alter Canon ranking, visibility, extraction, or matching.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'GraphLink';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'The graph linked to the target record.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'GraphLink', @level2type = N'COLUMN', @level2name = N'GraphID';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'The entity of the linked record.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'GraphLink', @level2type = N'COLUMN', @level2name = N'EntityID';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Primary key value of the linked record (scalar or concatenated composite key string). Polymorphic FK paired with EntityID.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'GraphLink', @level2type = N'COLUMN', @level2name = N'RecordID';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Classification of the link between the record and the graph: Owns, Scope, References, Source, or Other.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'GraphLink', @level2type = N'COLUMN', @level2name = N'LinkType';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Optional human-readable description explaining why the record is linked to this graph.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'GraphLink', @level2type = N'COLUMN', @level2name = N'Description';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Optional display or ordering sequence for links associated with a graph or record.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'GraphLink', @level2type = N'COLUMN', @level2name = N'Sequence';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Optional JSON metadata payload associated with this graph link.', @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'GraphLink', @level2type = N'COLUMN', @level2name = N'Metadata';
GO


-- ── 4. spDeleteEntityWithCoreDependencies update ────────────────────────────────────────
CREATE OR ALTER PROC [${flyway:defaultSchema}].[spDeleteEntityWithCoreDependencies]
  @EntityID uniqueidentifier
AS
BEGIN
SET NOCOUNT ON;
SET XACT_ABORT ON;

-- Own the transaction only when the caller has none (CodeGen calls in autocommit; a migration
-- runner may already hold one, and its rollback then covers this proc too).
DECLARE @OwnsTransaction bit = 0;
IF @@TRANCOUNT = 0
BEGIN
    BEGIN TRANSACTION;
    SET @OwnsTransaction = 1;
END

BEGIN TRY

    -- ── Precondition: refuse to start if something not covered by the policy points at this entity ──
    -- @Handled is the policy's delete and null references. A reference marked block
    -- (Entity.ParentID), a core table added after this migration, or an FK from an app schema is
    -- reported here, before anything is deleted.
    DECLARE @blockers nvarchar(max) = N'', @probe nvarchar(max) = N'';

    DECLARE @Handled TABLE (Pair nvarchar(400) PRIMARY KEY);
    INSERT INTO @Handled (Pair) VALUES
      (N'AccessControlRule.EntityID'), (N'ActionExecutionLog.TargetEntityID'),
      (N'AIAgentContextItem.ItemEntityID'),
      (N'AIAgentExample.PrimaryScopeEntityID'),
      (N'AIAgentLearningCycleProposal.AppliedEntityID'),
      (N'AIAgentLearningCycleProposal.PrimaryScopeEntityID'),
      (N'AIAgentLearningCycleProposalSource.SourceEntityID'),
      (N'AIAgentNote.PrimaryScopeEntityID'),
      (N'AIAgentRun.PrimaryScopeEntityID'), (N'AIAgentSession.LinkedEntityID'),
      (N'ApplicationEntity.EntityID'), (N'ArchiveConfigurationEntity.EntityID'),
      (N'ArchiveRunDetail.EntityID'), (N'Artifact.DelegateEntityID'), (N'AuditLog.EntityID'),
      (N'CalendarEventLink.EntityID'),
      (N'ClusterAnalysis.EntityID'), (N'CompanyIntegrationEntityMap.EntityID'),
      (N'CompanyIntegrationRecordMap.EntityID'), (N'CompanyIntegrationRunDetail.EntityID'),
      (N'ContentSource.EntityID'), (N'Conversation.LinkedEntityID'), (N'DataContextItem.EntityID'),
      (N'DatasetItem.EntityID'), (N'DuplicateRun.EntityID'), (N'EntityAction.EntityID'),
      (N'EntityAction.ScopeEntityID'), (N'EntityAIAction.EntityID'), (N'EntityAIAction.OutputEntityID'),
      (N'EntityAlternateBaseView.EntityID'), (N'EntityCommunicationMessageType.EntityID'),
      (N'EntityDocument.EntityID'), (N'EntityField.EntityID'), (N'EntityField.RelatedEntityID'),
      (N'EntityFormContribution.EntityID'), (N'EntityFormContribution.RelatedEntityID'),
      (N'EntityFormOverride.EntityID'), (N'EntityIndex.EntityID'), (N'EntityOrganicKey.EntityID'),
      (N'EntityOrganicKeyRelatedEntity.RelatedEntityID'), (N'EntityPermission.EntityID'),
      (N'EntityRecordDocument.EntityID'), (N'EntityRelationship.EntityID'),
      (N'EntityRelationship.RelatedEntityID'), (N'EntitySetting.EntityID'),
      (N'EntityUniqueKey.EntityID'), (N'FeatureValue.EntityID'),
      (N'FileEntityRecordLink.EntityID'), (N'FormChromeRule.EntityID'),
      (N'FormChromeRule.RelatedEntityID'), (N'GeneratedCode.LinkedEntityID'),
      (N'GraphEdge.SourceEntityID'), (N'GraphEdge.TargetEntityID'), (N'GraphEdgeTypeEndpoint.EntityID'),
      (N'GraphLink.EntityID'),
      (N'IdentityClaim.EntityID'), (N'IntegrationURLFormat.EntityID'), (N'InteractionLink.EntityID'),
      (N'List.EntityID'), (N'MaterializedResult.GeneratedEntityID'),
      (N'MaterializedResult.SourceEntityID'), (N'MLModelScoringBinding.TargetEntityID'),
      (N'MLScoringRun.ScopeEntityID'), (N'MLTrainingPipeline.TargetEntityID'), (N'ProcessRunDetail.EntityID'), (N'ProcessRun.EntityID'),
      (N'QueryEntity.EntityID'), (N'QueryField.SourceEntityID'),
      (N'RecommendationItem.DestinationEntityID'), (N'Recommendation.SourceEntityID'),
      (N'RecordArtifact.EntityID'),
      (N'RecordChange.EntityID'), (N'RecordCloneLogItem.EntityID'), (N'RecordCloneLog.RootEntityID'),
      (N'RecordGeoCode.EntityID'), (N'RecordLink.SourceEntityID'), (N'RecordLink.TargetEntityID'),
      (N'RecordMergeLog.EntityID'), (N'RecordProcess.EntityID'), (N'RecordProcessWatermark.EntityID'),
      (N'ResourceType.CategoryEntityID'), (N'ResourceType.EntityID'),
      (N'RubricEvaluation.ContextEntityID'), (N'RubricEvaluation.SubjectEntityID'),
      (N'ScopedNotificationConfig.PrimaryScopeEntityID'), (N'ScopedPromptConfig.PrimaryScopeEntityID'),
      (N'ScopedPromptPart.PrimaryScopeEntityID'), (N'SearchScopeEntity.EntityID'),
      (N'SignatureRequest.EntityID'), (N'SystemEvent.EntityID'), (N'TaggedItem.EntityID'),
      (N'TagScope.ScopeEntityID'), (N'TemplateParam.EntityID'), (N'TestRun.TargetLogEntityID'),
      (N'UserApplicationEntity.EntityID'), (N'UserFavorite.EntityID'), (N'User.LinkedEntityID'),
      (N'UserRecordLog.EntityID'), (N'UserViewCategory.EntityID'), (N'UserView.EntityID'),
      (N'VersionLabel.EntityID'), (N'VersionLabelItem.EntityID'),
      (N'CommunicationEndpointPrincipal.EntityID'), (N'CommunicationLog.EntityID'),
      (N'CommunicationPrincipal.EntityID'), (N'CommunicationPrincipalPreference.EntityID'),
      (N'CommunicationSenderType.EntityID'), (N'CommunicationSuppression.EntityID');

    -- FOR XML PATH concatenation is deterministic (the += accumulator idiom is not). Only enabled
    -- NO_ACTION FKs can block the final DELETE; CASCADE / SET NULL / SET DEFAULT and disabled FKs
    -- are cleared or ignored by SQL Server itself.
    SELECT @probe = (
        SELECT DISTINCT
             N' UNION ALL SELECT ''' + REPLACE(SCHEMA_NAME(pt.schema_id) + '.' + pt.name + '.' + pc.name, '''', '''''')
           + N''' WHERE EXISTS (SELECT 1 FROM ' + QUOTENAME(SCHEMA_NAME(pt.schema_id)) + N'.' + QUOTENAME(pt.name)
           + N' WHERE ' + QUOTENAME(pc.name) + N' = @EntityID)'
        FROM sys.foreign_keys fk
        JOIN sys.tables rt ON rt.object_id = fk.referenced_object_id
             AND rt.name = 'Entity' AND SCHEMA_NAME(rt.schema_id) = '${flyway:defaultSchema}'
        JOIN sys.tables pt ON pt.object_id = fk.parent_object_id
        JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
        JOIN sys.columns pc ON pc.object_id = pt.object_id AND pc.column_id = fkc.parent_column_id
        WHERE fk.delete_referential_action = 0
          AND fk.is_disabled = 0
          AND NOT (SCHEMA_NAME(pt.schema_id) = '${flyway:defaultSchema}'
                   AND pt.name + '.' + pc.name IN (SELECT Pair FROM @Handled))
        FOR XML PATH(''), TYPE
    ).value('.', 'nvarchar(max)');

    IF LEN(ISNULL(@probe, N'')) > 0
    BEGIN
        DECLARE @found TABLE (Ref nvarchar(400));
        SET @probe = N'SELECT Ref FROM (SELECT CAST(NULL AS nvarchar(400)) Ref WHERE 1=0' + @probe + N') q;';
        INSERT INTO @found (Ref) EXEC sp_executesql @probe, N'@EntityID uniqueidentifier', @EntityID = @EntityID;

        SELECT @blockers = STUFF((SELECT N', ' + Ref FROM @found ORDER BY Ref FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N'');

        IF @blockers IS NOT NULL AND @blockers <> N''
        BEGIN
            DECLARE @msg nvarchar(2048) = N'Cannot delete entity ' + CAST(@EntityID AS nvarchar(50))
                + N': rows still reference it through foreign keys this procedure does not clear ('
                + LEFT(@blockers, 1600) + N'). Clear them first. Nothing has been deleted.';
            THROW 50000, @msg, 1;
        END
    END

    -- ── Rows this proc deletes that other rows can reference: capture their IDs up front ──
    -- (Taken before any delete, so every child statement below sees the full parent set.)
    DECLARE @EntityFieldIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityFieldIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = @EntityID;

    DECLARE @EntityIndexIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityIndexIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityIndex] WHERE [EntityID] = @EntityID;

    DECLARE @UserViewIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @UserViewIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[UserView] WHERE [EntityID] = @EntityID;

    DECLARE @UserViewCategoryIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @UserViewCategoryIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[UserViewCategory] WHERE [EntityID] = @EntityID;

    DECLARE @UserViewRunIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @UserViewRunIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[UserViewRun] WHERE [UserViewID] IN (SELECT ID FROM @UserViewIDs);

    DECLARE @ListIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ListIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[List] WHERE [EntityID] = @EntityID;

    DECLARE @EntityDocumentIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityDocumentIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityDocument] WHERE [EntityID] = @EntityID;

    DECLARE @EntityRecordDocumentIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityRecordDocumentIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityRecordDocument]
        WHERE [EntityID] = @EntityID OR [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);

    DECLARE @DuplicateRunIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @DuplicateRunIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[DuplicateRun]
        WHERE [EntityID] = @EntityID OR [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);

    DECLARE @DuplicateRunDetailIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @DuplicateRunDetailIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[DuplicateRunDetail]
        WHERE [DuplicateRunID] IN (SELECT ID FROM @DuplicateRunIDs);

    DECLARE @EntityActionIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityActionIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityAction]
        WHERE [EntityID] = @EntityID OR [ScopeEntityID] = @EntityID;

    DECLARE @AlternateBaseViewIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @AlternateBaseViewIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityAlternateBaseView] WHERE [EntityID] = @EntityID;

    DECLARE @MessageTypeIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @MessageTypeIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityCommunicationMessageType] WHERE [EntityID] = @EntityID;

    -- Communications V2: rows keyed to a record of this entity
    DECLARE @CommsPrincipalIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @CommsPrincipalIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CommunicationPrincipal] WHERE [EntityID] = @EntityID;

    DECLARE @CommsPreferenceIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @CommsPreferenceIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CommunicationPrincipalPreference] WHERE [EntityID] = @EntityID;

    DECLARE @CommsSuppressionIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    -- Only principal-only suppressions go with the entity. A suppression that also names an endpoint
    -- (a hard bounce or spam complaint recorded against a principal) keeps blocking that address.
    INSERT INTO @CommsSuppressionIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CommunicationSuppression]
        WHERE [EntityID] = @EntityID AND [CommunicationEndpointID] IS NULL;

    DECLARE @OrganicKeyIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @OrganicKeyIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityOrganicKey] WHERE [EntityID] = @EntityID;

    DECLARE @IntegrationEntityMapIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @IntegrationEntityMapIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CompanyIntegrationEntityMap] WHERE [EntityID] = @EntityID;

    DECLARE @IntegrationRunDetailIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @IntegrationRunDetailIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CompanyIntegrationRunDetail] WHERE [EntityID] = @EntityID;

    DECLARE @PipelineIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @PipelineIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingPipeline] WHERE [TargetEntityID] = @EntityID;

    DECLARE @MLModelIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @MLModelIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[MLModel] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs);

    DECLARE @ProcessRunDetailIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ProcessRunDetailIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[ProcessRunDetail] WHERE [EntityID] = @EntityID;

    DECLARE @RecommendationIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RecommendationIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[Recommendation] WHERE [SourceEntityID] = @EntityID;

    DECLARE @RecordCloneLogIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RecordCloneLogIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[RecordCloneLog] WHERE [RootEntityID] = @EntityID;

    DECLARE @RecordMergeLogIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RecordMergeLogIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[RecordMergeLog] WHERE [EntityID] = @EntityID;

    DECLARE @RecordProcessIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RecordProcessIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[RecordProcess] WHERE [EntityID] = @EntityID;

    DECLARE @RubricEvaluationIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RubricEvaluationIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[RubricEvaluation] WHERE [SubjectEntityID] = @EntityID;

    DECLARE @ResourceTypeIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ResourceTypeIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[ResourceType] WHERE [EntityID] = @EntityID;

    DECLARE @AgentNoteIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @AgentNoteIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[AIAgentNote] WHERE [PrimaryScopeEntityID] = @EntityID;

    DECLARE @AgentExampleIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @AgentExampleIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[AIAgentExample] WHERE [PrimaryScopeEntityID] = @EntityID;

    DECLARE @ScopedPromptPartIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ScopedPromptPartIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[ScopedPromptPart] WHERE [PrimaryScopeEntityID] = @EntityID;

    DECLARE @GraphEdgeIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @GraphEdgeIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[GraphEdge]
        WHERE [SourceEntityID] = @EntityID OR [TargetEntityID] = @EntityID;

    DECLARE @ProposalIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ProposalIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[AIAgentLearningCycleProposal]
        WHERE [PrimaryScopeEntityID] = @EntityID;

    -- RecordChange can be large, so its doomed set stays a subquery instead of a table variable.

    -- ── Nullable references to this entity: cleared, the rows survive ──
    UPDATE [${flyway:defaultSchema}].[ActionExecutionLog] SET [TargetEntityID] = NULL WHERE [TargetEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] SET [AppliedEntityID] = NULL, [AppliedRecordID] = NULL WHERE [AppliedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[AIAgentRun] SET [PrimaryScopeEntityID] = NULL WHERE [PrimaryScopeEntityID] = @EntityID;
    -- CK_AIAgentSession_LinkBinding / CK_Conversation_LinkBinding / CK_Artifact_DelegateBinding: both columns or neither
    UPDATE [${flyway:defaultSchema}].[AIAgentSession] SET [LinkedEntityID] = NULL, [LinkedRecordID] = NULL WHERE [LinkedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[Artifact] SET [DelegateEntityID] = NULL, [DelegateRecordID] = NULL WHERE [DelegateEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[AuditLog] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[ClusterAnalysis] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- CK_CommunicationLog_PrincipalPair: EntityID and RecordID are set together or not at all
    UPDATE [${flyway:defaultSchema}].[CommunicationLog] SET [EntityID] = NULL, [RecordID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[CommunicationSenderType] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[ContentSource] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- CK_Conversation_LinkBinding / CK_Conversation_AnchorLinkBinding: clear LinkedRecordID and anchor columns with LinkedEntityID
    UPDATE [${flyway:defaultSchema}].[Conversation] SET [LinkedEntityID] = NULL, [LinkedRecordID] = NULL, [AnchorType] = NULL, [AnchorKey] = NULL, [AnchorMetadata] = NULL WHERE [LinkedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[DataContextItem] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- Other entities' fields that point AT this entity (#3561)
    UPDATE [${flyway:defaultSchema}].[EntityField] SET [RelatedEntityID] = NULL WHERE [RelatedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[GeneratedCode] SET [LinkedEntityID] = NULL WHERE [LinkedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[IdentityClaim] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[MaterializedResult] SET [GeneratedEntityID] = NULL WHERE [GeneratedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[MaterializedResult] SET [SourceEntityID] = NULL WHERE [SourceEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[MLModelScoringBinding] SET [TargetEntityID] = NULL WHERE [TargetEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[ProcessRun] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[QueryField] SET [SourceEntityID] = NULL WHERE [SourceEntityID] = @EntityID;
    -- ResourceType references Entity twice; EntityID is a delete (below), CategoryEntityID is cleared (#4483)
    UPDATE [${flyway:defaultSchema}].[ResourceType] SET [CategoryEntityID] = NULL WHERE [CategoryEntityID] = @EntityID;
    -- CK_RubricEvaluation_ContextPair: both columns or neither
    UPDATE [${flyway:defaultSchema}].[RubricEvaluation] SET [ContextEntityID] = NULL, [ContextRecordID] = NULL WHERE [ContextEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[SignatureRequest] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- SystemEvent has a physical FK but no entity, so generated metadata does not list it
    UPDATE [${flyway:defaultSchema}].[SystemEvent] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[TemplateParam] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[TestRun] SET [TargetLogEntityID] = NULL WHERE [TargetLogEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[User] SET [LinkedEntityID] = NULL WHERE [LinkedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[VersionLabel] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;

    -- ── Nullable references to rows deleted below: cleared first ──
    UPDATE [${flyway:defaultSchema}].[AIAgentNote] SET [ConsolidatedIntoNoteID] = NULL WHERE [ConsolidatedIntoNoteID] IN (SELECT ID FROM @AgentNoteIDs);
    UPDATE [${flyway:defaultSchema}].[AIAgentNote] SET [OriginProposalID] = NULL WHERE [OriginProposalID] IN (SELECT ID FROM @ProposalIDs);
    UPDATE [${flyway:defaultSchema}].[AISkill] SET [OriginProposalID] = NULL WHERE [OriginProposalID] IN (SELECT ID FROM @ProposalIDs);
    UPDATE [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] SET [SupersedesProposalID] = NULL WHERE [SupersedesProposalID] IN (SELECT ID FROM @ProposalIDs);
    UPDATE [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] SET [AppliedNoteID] = NULL WHERE [AppliedNoteID] IN (SELECT ID FROM @AgentNoteIDs);
    UPDATE [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] SET [AppliedGraphEdgeID] = NULL WHERE [AppliedGraphEdgeID] IN (SELECT ID FROM @GraphEdgeIDs);
    UPDATE [${flyway:defaultSchema}].[ErrorLog] SET [CompanyIntegrationRunDetailID] = NULL WHERE [CompanyIntegrationRunDetailID] IN (SELECT ID FROM @IntegrationRunDetailIDs);
    UPDATE [${flyway:defaultSchema}].[ActionExecutionLog] SET [EntityActionID] = NULL WHERE [EntityActionID] IN (SELECT ID FROM @EntityActionIDs);
    UPDATE [${flyway:defaultSchema}].[EntityCommunicationMessageType] SET [CommunicationPrincipalID] = NULL WHERE [CommunicationPrincipalID] IN (SELECT ID FROM @CommsPrincipalIDs);
    UPDATE [${flyway:defaultSchema}].[EntityAlternateBaseView] SET [ParentID] = NULL WHERE [ParentID] IN (SELECT ID FROM @AlternateBaseViewIDs);
    UPDATE [${flyway:defaultSchema}].[QueryEntity] SET [AlternateBaseViewID] = NULL WHERE [AlternateBaseViewID] IN (SELECT ID FROM @AlternateBaseViewIDs);
    UPDATE [${flyway:defaultSchema}].[ContentSource] SET [EntityDocumentID] = NULL WHERE [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);
    UPDATE [${flyway:defaultSchema}].[ContentItem] SET [EntityRecordDocumentID] = NULL WHERE [EntityRecordDocumentID] IN (SELECT ID FROM @EntityRecordDocumentIDs);
    UPDATE [${flyway:defaultSchema}].[DuplicateRun] SET [SourceListID] = NULL WHERE [SourceListID] IN (SELECT ID FROM @ListIDs);
    UPDATE [${flyway:defaultSchema}].[RecordProcess] SET [ScopeListID] = NULL WHERE [ScopeListID] IN (SELECT ID FROM @ListIDs);
    UPDATE [${flyway:defaultSchema}].[MLTrainingRun] SET [ResultingModelID] = NULL WHERE [ResultingModelID] IN (SELECT ID FROM @MLModelIDs);
    UPDATE [${flyway:defaultSchema}].[FeatureValue] SET [ProcessRunDetailID] = NULL WHERE [ProcessRunDetailID] IN (SELECT ID FROM @ProcessRunDetailIDs);
    UPDATE [${flyway:defaultSchema}].[RecordChange] SET [RestoredFromID] = NULL
        WHERE [RestoredFromID] IN (SELECT ID FROM [${flyway:defaultSchema}].[RecordChange] WHERE [EntityID] = @EntityID);
    UPDATE [${flyway:defaultSchema}].[DuplicateRunDetailMatch] SET [RecordMergeLogID] = NULL WHERE [RecordMergeLogID] IN (SELECT ID FROM @RecordMergeLogIDs);
    UPDATE [${flyway:defaultSchema}].[FeatureValueCache] SET [RecordProcessID] = NULL WHERE [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    UPDATE [${flyway:defaultSchema}].[MLModelScoringBinding] SET [RecordProcessID] = NULL WHERE [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    UPDATE [${flyway:defaultSchema}].[ProcessRun] SET [RecordProcessID] = NULL WHERE [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    UPDATE [${flyway:defaultSchema}].[MagicLinkInvite] SET [ResourceTypeID] = NULL WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    UPDATE [${flyway:defaultSchema}].[UserNotification] SET [ResourceTypeID] = NULL WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    UPDATE [${flyway:defaultSchema}].[RubricEvaluation] SET [SupersedesEvaluationID] = NULL WHERE [SupersedesEvaluationID] IN (SELECT ID FROM @RubricEvaluationIDs);
    UPDATE [${flyway:defaultSchema}].[UserView] SET [CategoryID] = NULL WHERE [CategoryID] IN (SELECT ID FROM @UserViewCategoryIDs);
    UPDATE [${flyway:defaultSchema}].[UserViewCategory] SET [ParentID] = NULL WHERE [ParentID] IN (SELECT ID FROM @UserViewCategoryIDs);
    UPDATE [${flyway:defaultSchema}].[DataContextItem] SET [ViewID] = NULL WHERE [ViewID] IN (SELECT ID FROM @UserViewIDs);
    UPDATE [${flyway:defaultSchema}].[EntityRelationship] SET [DisplayUserViewID] = NULL WHERE [DisplayUserViewID] IN (SELECT ID FROM @UserViewIDs);
    UPDATE [${flyway:defaultSchema}].[List] SET [SourceViewID] = NULL WHERE [SourceViewID] IN (SELECT ID FROM @UserViewIDs);
    UPDATE [${flyway:defaultSchema}].[RecordProcess] SET [ScopeViewID] = NULL WHERE [ScopeViewID] IN (SELECT ID FROM @UserViewIDs);

    -- ── Deletes, children before parents ──

    -- Entity fields and indexes: values, permissions, and index fields first; EntityField rows go last, just before Entity
    DELETE FROM [${flyway:defaultSchema}].[EntityFieldValue] WHERE [EntityFieldID] IN (SELECT ID FROM @EntityFieldIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityFieldPermission] WHERE [EntityFieldID] IN (SELECT ID FROM @EntityFieldIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityIndexField]
        WHERE [EntityFieldID] IN (SELECT ID FROM @EntityFieldIDs)
           OR [EntityIndexID] IN (SELECT ID FROM @EntityIndexIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityIndex] WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[QueryField] SET [SourceEntityFieldID] = NULL WHERE [SourceEntityFieldID] IN (SELECT ID FROM @EntityFieldIDs);

    -- Saved-view run history
    DELETE FROM [${flyway:defaultSchema}].[UserViewRunDetail] WHERE [UserViewRunID] IN (SELECT ID FROM @UserViewRunIDs);
    DELETE FROM [${flyway:defaultSchema}].[UserViewRun] WHERE [UserViewID] IN (SELECT ID FROM @UserViewIDs);

    -- Lists
    DELETE FROM [${flyway:defaultSchema}].[ListDetail] WHERE [ListID] IN (SELECT ID FROM @ListIDs);
    DELETE FROM [${flyway:defaultSchema}].[ListInvitation] WHERE [ListID] IN (SELECT ID FROM @ListIDs);
    DELETE FROM [${flyway:defaultSchema}].[ListShare] WHERE [ListID] IN (SELECT ID FROM @ListIDs);
    DELETE FROM [${flyway:defaultSchema}].[List] WHERE [EntityID] = @EntityID;

    -- Duplicate detection (a run is tied to the entity directly or through its entity document)
    DELETE FROM [${flyway:defaultSchema}].[DuplicateRunDetailMatch] WHERE [DuplicateRunDetailID] IN (SELECT ID FROM @DuplicateRunDetailIDs);
    DELETE FROM [${flyway:defaultSchema}].[DuplicateRunDetail] WHERE [DuplicateRunID] IN (SELECT ID FROM @DuplicateRunIDs);
    DELETE FROM [${flyway:defaultSchema}].[DuplicateRun] WHERE [EntityID] = @EntityID OR [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);

    -- Entity documents
    DELETE FROM [${flyway:defaultSchema}].[EntityDocumentRun] WHERE [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityDocumentSetting] WHERE [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityRecordDocument] WHERE [EntityID] = @EntityID OR [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityDocument] WHERE [EntityID] = @EntityID;

    -- Entity actions (on this entity, or scoped to one of its records)
    DELETE FROM [${flyway:defaultSchema}].[EntityActionFilter] WHERE [EntityActionID] IN (SELECT ID FROM @EntityActionIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityActionInvocation] WHERE [EntityActionID] IN (SELECT ID FROM @EntityActionIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityActionParam] WHERE [EntityActionID] IN (SELECT ID FROM @EntityActionIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityAction] WHERE [EntityID] = @EntityID OR [ScopeEntityID] = @EntityID;

    -- Communication message types
    DELETE FROM [${flyway:defaultSchema}].[EntityCommunicationField] WHERE [EntityCommunicationMessageTypeID] IN (SELECT ID FROM @MessageTypeIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityCommunicationMessageType] WHERE [EntityID] = @EntityID;

    -- Communications V2. Preferences and principal-only suppressions record a choice made by a
    -- record of this entity, so they go with it, and so do the consent audit rows that point at
    -- them (an audit row must reference exactly one of the two: CK_CommunicationConsentAuditLog_OneSubject).
    -- A suppression that also names an endpoint is kept, with its principal link cleared, so the
    -- address stays blocked; its consent audit rows are kept with it.
    -- trgCommunicationConsentAuditLog_AppendOnly refuses audit deletes unless this session key is set.
    EXEC sp_set_session_context @key = N'MJ.CommsAuditErase', @value = 1;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationConsentAuditLog]
        WHERE [CommunicationPrincipalPreferenceID] IN (SELECT ID FROM @CommsPreferenceIDs)
           OR [CommunicationSuppressionID] IN (SELECT ID FROM @CommsSuppressionIDs);
    EXEC sp_set_session_context @key = N'MJ.CommsAuditErase', @value = NULL;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationPrincipalPreference] WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[CommunicationSuppression] SET [EntityID] = NULL, [RecordID] = NULL
        WHERE [EntityID] = @EntityID AND [CommunicationEndpointID] IS NOT NULL;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationSuppression] WHERE [EntityID] = @EntityID AND [CommunicationEndpointID] IS NULL;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationEndpointPrincipal] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationPrincipal] WHERE [EntityID] = @EntityID;

    -- Organic keys
    DELETE FROM [${flyway:defaultSchema}].[EntityOrganicKeyRelatedEntity] WHERE [RelatedEntityID] = @EntityID OR [EntityOrganicKeyID] IN (SELECT ID FROM @OrganicKeyIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityOrganicKey] WHERE [EntityID] = @EntityID;

    -- Company integrations
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationFieldMap] WHERE [EntityMapID] IN (SELECT ID FROM @IntegrationEntityMapIDs);
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationSyncWatermark] WHERE [EntityMapID] IN (SELECT ID FROM @IntegrationEntityMapIDs);
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationEntityMap] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationRecordMap] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationRunDetail] WHERE [EntityID] = @EntityID;

    -- ML pipelines targeting this entity, their models, runs and scoring bindings
    UPDATE [${flyway:defaultSchema}].[MLModelPublishRecord] SET [SignOffID] = NULL WHERE [SignOffID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLModelPublishRecord] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs) OR ([ModelID] IS NULL AND [TrainingRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs))));
    UPDATE [${flyway:defaultSchema}].[MLModelPublishRecord] SET [ReplacesModelID] = NULL WHERE [ReplacesModelID] IN (SELECT ID FROM @MLModelIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLModelPublishRecord] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs) OR ([ModelID] IS NULL AND [TrainingRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs)));
    UPDATE [${flyway:defaultSchema}].[MLModelPublishRecord] SET [TrainingRunID] = NULL WHERE [TrainingRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    UPDATE [${flyway:defaultSchema}].[MLModel] SET [TrainingRunID] = NULL WHERE [TrainingRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    UPDATE [${flyway:defaultSchema}].[MLModel] SET [TrainingSnapshotID] = NULL WHERE [TrainingSnapshotID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingSnapshot] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [Source] = N'Model' AND [MLModelID] IN (SELECT ID FROM @MLModelIDs);
    UPDATE [${flyway:defaultSchema}].[FeatureValue] SET [MLModelID] = NULL WHERE [MLModelID] IN (SELECT ID FROM @MLModelIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLOutputBinding] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs);
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [MLScoringRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLScoringRun] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs));
    DELETE FROM [${flyway:defaultSchema}].[MLScoringRun] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs);
    UPDATE [${flyway:defaultSchema}].[MLScoringRun] SET [MLModelScoringBindingID] = NULL WHERE [MLModelScoringBindingID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLModelScoringBinding] WHERE [MLTrainingPipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[MLMonitoringResult] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs);
    UPDATE [${flyway:defaultSchema}].[MLMonitoringResult] SET [ChallengerRunID] = NULL WHERE [ChallengerRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [MLModelScoringBindingID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLModelScoringBinding] WHERE [MLTrainingPipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[MLModelScoringBinding] WHERE [MLTrainingPipelineID] IN (SELECT ID FROM @PipelineIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLModel] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs);
    UPDATE [${flyway:defaultSchema}].[MLTrainingRun] SET [TrainingSnapshotID] = NULL WHERE [TrainingSnapshotID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingSnapshot] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[MLTrainingSnapshot] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLTrainingPipeline] WHERE [TargetEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [MLScoringRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLScoringRun] WHERE [ScopeEntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[MLScoringRun] WHERE [ScopeEntityID] = @EntityID;

    -- Record processes and feature values
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [EntityID] = @EntityID OR [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    DELETE FROM [${flyway:defaultSchema}].[FeaturePipelineVersion] WHERE [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    DELETE FROM [${flyway:defaultSchema}].[RecordProcessWatermark] WHERE [EntityID] = @EntityID OR [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    DELETE FROM [${flyway:defaultSchema}].[RecordProcess] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ProcessRunDetail] WHERE [EntityID] = @EntityID;

    -- Recommendations
    DELETE FROM [${flyway:defaultSchema}].[RecommendationItem] WHERE [DestinationEntityID] = @EntityID OR [RecommendationID] IN (SELECT ID FROM @RecommendationIDs);
    DELETE FROM [${flyway:defaultSchema}].[Recommendation] WHERE [SourceEntityID] = @EntityID;

    -- Record history: version labels, changes, clone and merge logs
    DELETE FROM [${flyway:defaultSchema}].[VersionLabelItem] WHERE [EntityID] = @EntityID
        OR [RecordChangeID] IN (SELECT ID FROM [${flyway:defaultSchema}].[RecordChange] WHERE [EntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[RecordChange] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordCloneLogItem] WHERE [EntityID] = @EntityID OR [RecordCloneLogID] IN (SELECT ID FROM @RecordCloneLogIDs);
    DELETE FROM [${flyway:defaultSchema}].[RecordCloneLog] WHERE [RootEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordMergeDeletionLog] WHERE [RecordMergeLogID] IN (SELECT ID FROM @RecordMergeLogIDs);
    DELETE FROM [${flyway:defaultSchema}].[RecordMergeLog] WHERE [EntityID] = @EntityID;

    -- Rubric evaluations of this entity's records
    DELETE FROM [${flyway:defaultSchema}].[RubricEvaluationScore] WHERE [EvaluationID] IN (SELECT ID FROM @RubricEvaluationIDs);
    DELETE FROM [${flyway:defaultSchema}].[RubricEvaluation] WHERE [SubjectEntityID] = @EntityID;

    -- Resource types for this entity, with their links, permissions and workspace items
    DELETE FROM [${flyway:defaultSchema}].[ResourceLink] WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    DELETE FROM [${flyway:defaultSchema}].[ResourcePermission] WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    DELETE FROM [${flyway:defaultSchema}].[WorkspaceItem] WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    DELETE FROM [${flyway:defaultSchema}].[ResourceType] WHERE [EntityID] = @EntityID;

    -- AI memory context items, proposal sources, note sources, and scoped learning proposals
    DELETE FROM [${flyway:defaultSchema}].[AIAgentContextItem]
        WHERE [ItemEntityID] = @EntityID
           OR [AgentNoteID] IN (SELECT ID FROM @AgentNoteIDs)
           OR [AgentExampleID] IN (SELECT ID FROM @AgentExampleIDs)
           OR [ScopedPromptPartID] IN (SELECT ID FROM @ScopedPromptPartIDs);
    DELETE FROM [${flyway:defaultSchema}].[AIAgentLearningCycleProposalSource]
        WHERE [SourceEntityID] = @EntityID
           OR [ProposalID] IN (SELECT ID FROM @ProposalIDs)
           OR [SourceNoteID] IN (SELECT ID FROM @AgentNoteIDs)
           OR [SourceGraphEdgeID] IN (SELECT ID FROM @GraphEdgeIDs);
    DELETE FROM [${flyway:defaultSchema}].[AIAgentNoteSource]
        WHERE [NoteID] IN (SELECT ID FROM @AgentNoteIDs)
           OR [SourceNoteID] IN (SELECT ID FROM @AgentNoteIDs);
    DELETE FROM [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] WHERE [PrimaryScopeEntityID] = @EntityID;

    -- Scope columns whose NULL means "global": delete rather than widen the scope
    DELETE FROM [${flyway:defaultSchema}].[AIAgentNote] WHERE [PrimaryScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[AIAgentExample] WHERE [PrimaryScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ScopedNotificationConfig] WHERE [PrimaryScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ScopedPromptConfig] WHERE [PrimaryScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ScopedPromptPart] WHERE [PrimaryScopeEntityID] = @EntityID;

    -- Datasets: bump the parent so cached datasets refresh, then drop the item
    UPDATE [${flyway:defaultSchema}].[Dataset] SET [__mj_UpdatedAt] = GETUTCDATE()
        WHERE [ID] IN (SELECT [DatasetID] FROM [${flyway:defaultSchema}].[DatasetItem] WHERE [EntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[DatasetItem] WHERE [EntityID] = @EntityID;

    -- Saved views, then their categories (UserView.CategoryID was cleared above)
    DELETE FROM [${flyway:defaultSchema}].[UserView] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserViewCategory] WHERE [EntityID] = @EntityID;

    -- Rows with no dependents of their own
    DELETE FROM [${flyway:defaultSchema}].[AccessControlRule] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ArchiveConfigurationEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ArchiveRunDetail] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[CalendarEventLink] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityAIAction] WHERE [EntityID] = @EntityID OR [OutputEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityAlternateBaseView] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityFormContribution] WHERE [EntityID] = @EntityID OR [RelatedEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityFormOverride] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityPermission] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [EntityID] = @EntityID OR [RelatedEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntitySetting] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityUniqueKey] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[FileEntityRecordLink] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[FormChromeRule] WHERE [EntityID] = @EntityID OR [RelatedEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[GraphEdge] WHERE [SourceEntityID] = @EntityID OR [TargetEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[GraphEdgeTypeEndpoint] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[GraphLink] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[IntegrationURLFormat] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[InteractionLink] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[QueryEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordArtifact] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordGeoCode] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordLink] WHERE [SourceEntityID] = @EntityID OR [TargetEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[SearchScopeEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[TaggedItem] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[TagScope] WHERE [ScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserApplicationEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserFavorite] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserRecordLog] WHERE [EntityID] = @EntityID;

    -- The entity's own fields, then the entity
    DELETE FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[Entity] WHERE [ID] = @EntityID;

    IF @OwnsTransaction = 1 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    -- Never leave the audit-erase key set on a pooled connection.
    EXEC sp_set_session_context @key = N'MJ.CommsAuditErase', @value = NULL;
    IF @OwnsTransaction = 1 AND @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH
END
GO



















































-- =============================================================================
-- GENERATED BY MemberJunction CodeGen — DO NOT EDIT BY HAND
-- =============================================================================

/* SQL generated to create new entity MJ: Entity Index Fields */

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
         '6d1a3aff-b596-41e3-8b55-3bc3beab3887',
         'MJ: Entity Index Fields',
         'Entity Index Fields',
         'Ordered key and INCLUDE column (or expression) entries belonging to an EntityIndex.',
         NULL,
         'EntityIndexField',
         'vwEntityIndexFields',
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

/* SQL generated to add entity MJ: Entity Index Fields to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '6d1a3aff-b596-41e3-8b55-3bc3beab3887', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: Entity Index Fields for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('6d1a3aff-b596-41e3-8b55-3bc3beab3887' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('6d1a3aff-b596-41e3-8b55-3bc3beab3887' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Entity Index Fields for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('6d1a3aff-b596-41e3-8b55-3bc3beab3887' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('6d1a3aff-b596-41e3-8b55-3bc3beab3887' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Entity Index Fields for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('6d1a3aff-b596-41e3-8b55-3bc3beab3887' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('6d1a3aff-b596-41e3-8b55-3bc3beab3887' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Graph Links */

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
         '7caceb65-9239-4708-9304-95cfa929fb16',
         'MJ: Graph Links',
         'Graph Links',
         'Polymorphic links connecting any MemberJunction record (EntityID, RecordID) to a Graph. Informational link only: grants no permissions and does not alter Canon ranking, visibility, extraction, or matching.',
         NULL,
         'GraphLink',
         'vwGraphLinks',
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

/* SQL generated to add entity MJ: Graph Links to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '7caceb65-9239-4708-9304-95cfa929fb16', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: Graph Links for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('7caceb65-9239-4708-9304-95cfa929fb16' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('7caceb65-9239-4708-9304-95cfa929fb16' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Graph Links for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('7caceb65-9239-4708-9304-95cfa929fb16' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('7caceb65-9239-4708-9304-95cfa929fb16' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Graph Links for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('7caceb65-9239-4708-9304-95cfa929fb16' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('7caceb65-9239-4708-9304-95cfa929fb16' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Entity Indices */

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
         'dce12709-8356-4eae-8ea7-edbd436e56d8',
         'MJ: Entity Indices',
         'Entity Indices',
         'Database indexes on each entity''s base table (Status = Active) and index proposals from advisors such as DBAutoDoc (Status = Proposed or Rejected). Kept in sync with the database catalog by CodeGen.',
         NULL,
         'EntityIndex',
         'vwEntityIndices',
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

/* SQL generated to add entity MJ: Entity Indices to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'dce12709-8356-4eae-8ea7-edbd436e56d8', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: Entity Indices for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('dce12709-8356-4eae-8ea7-edbd436e56d8' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('dce12709-8356-4eae-8ea7-edbd436e56d8' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Entity Indices for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('dce12709-8356-4eae-8ea7-edbd436e56d8' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('dce12709-8356-4eae-8ea7-edbd436e56d8' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Entity Indices for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('dce12709-8356-4eae-8ea7-edbd436e56d8' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('dce12709-8356-4eae-8ea7-edbd436e56d8' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.EntityIndexField */
ALTER TABLE [${flyway:defaultSchema}].[EntityIndexField] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.EntityIndexField */
UPDATE [${flyway:defaultSchema}].[EntityIndexField] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.EntityIndexField */
ALTER TABLE [${flyway:defaultSchema}].[EntityIndexField] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.EntityIndexField */
ALTER TABLE [${flyway:defaultSchema}].[EntityIndexField] ADD CONSTRAINT [DF___mj_EntityIndexField___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.EntityIndexField */
ALTER TABLE [${flyway:defaultSchema}].[EntityIndexField] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.EntityIndexField */
UPDATE [${flyway:defaultSchema}].[EntityIndexField] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.EntityIndexField */
ALTER TABLE [${flyway:defaultSchema}].[EntityIndexField] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.EntityIndexField */
ALTER TABLE [${flyway:defaultSchema}].[EntityIndexField] ADD CONSTRAINT [DF___mj_EntityIndexField___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.GraphLink */
ALTER TABLE [${flyway:defaultSchema}].[GraphLink] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.GraphLink */
UPDATE [${flyway:defaultSchema}].[GraphLink] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.GraphLink */
ALTER TABLE [${flyway:defaultSchema}].[GraphLink] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.GraphLink */
ALTER TABLE [${flyway:defaultSchema}].[GraphLink] ADD CONSTRAINT [DF___mj_GraphLink___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.GraphLink */
ALTER TABLE [${flyway:defaultSchema}].[GraphLink] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.GraphLink */
UPDATE [${flyway:defaultSchema}].[GraphLink] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.GraphLink */
ALTER TABLE [${flyway:defaultSchema}].[GraphLink] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.GraphLink */
ALTER TABLE [${flyway:defaultSchema}].[GraphLink] ADD CONSTRAINT [DF___mj_GraphLink___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.EntityIndex */
ALTER TABLE [${flyway:defaultSchema}].[EntityIndex] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.EntityIndex */
UPDATE [${flyway:defaultSchema}].[EntityIndex] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.EntityIndex */
ALTER TABLE [${flyway:defaultSchema}].[EntityIndex] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.EntityIndex */
ALTER TABLE [${flyway:defaultSchema}].[EntityIndex] ADD CONSTRAINT [DF___mj_EntityIndex___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.EntityIndex */
ALTER TABLE [${flyway:defaultSchema}].[EntityIndex] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.EntityIndex */
UPDATE [${flyway:defaultSchema}].[EntityIndex] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.EntityIndex */
ALTER TABLE [${flyway:defaultSchema}].[EntityIndex] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.EntityIndex */
ALTER TABLE [${flyway:defaultSchema}].[EntityIndex] ADD CONSTRAINT [DF___mj_EntityIndex___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to insert 34 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8a99cd10-544d-4bd2-bb4b-5e011a249974' OR (EntityID = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887' AND Name = 'ID')) BEGIN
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
            '8a99cd10-544d-4bd2-bb4b-5e011a249974',
            '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887', -- Entity: MJ: Entity Index Fields
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9c4b24a9-76c9-421b-a35d-5d6125877e25' OR (EntityID = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887' AND Name = 'EntityIndexID')) BEGIN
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
            '9c4b24a9-76c9-421b-a35d-5d6125877e25',
            '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887', -- Entity: MJ: Entity Index Fields
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887'),
            'EntityIndexID',
            'Entity Index ID',
            'The parent EntityIndex row.',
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
            'DCE12709-8356-4EAE-8EA7-EDBD436E56D8',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8f7b7986-b5de-420c-a40d-469e2a8d0619' OR (EntityID = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887' AND Name = 'EntityFieldID')) BEGIN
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
            '8f7b7986-b5de-420c-a40d-469e2a8d0619',
            '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887', -- Entity: MJ: Entity Index Fields
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887'),
            'EntityFieldID',
            'Entity Field ID',
            'The indexed entity field, or NULL when this key position is an expression.',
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
            'DF238F34-2837-EF11-86D4-6045BDEE16E6',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd5e55125-05b3-4c30-aa5b-06ea02a2b71b' OR (EntityID = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887' AND Name = 'Expression')) BEGIN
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
            'd5e55125-05b3-4c30-aa5b-06ea02a2b71b',
            '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887', -- Entity: MJ: Entity Index Fields
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887'),
            'Expression',
            'Expression',
            'Expression text for an expression key part when EntityFieldID is NULL (for example lower(email)).',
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '28e3c3fa-e8a3-4f5f-912a-bde056075c46' OR (EntityID = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887' AND Name = 'Sequence')) BEGIN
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
            '28e3c3fa-e8a3-4f5f-912a-bde056075c46',
            '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887', -- Entity: MJ: Entity Index Fields
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887'),
            'Sequence',
            'Sequence',
            '1-based ordinal position within the index (key parts first, followed by INCLUDE columns).',
            'int',
            4,
            10,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4bfeb72e-3f49-40fc-ab02-c96d6be7d2ce' OR (EntityID = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887' AND Name = 'Role')) BEGIN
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
            '4bfeb72e-3f49-40fc-ab02-c96d6be7d2ce',
            '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887', -- Entity: MJ: Entity Index Fields
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887'),
            'Role',
            'Role',
            'Whether this entry is a Key column/expression or a non-key Include column.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Key',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4c126441-c92e-4271-bb9d-7e2df983206f' OR (EntityID = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887' AND Name = 'SortDirection')) BEGIN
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
            '4c126441-c92e-4271-bb9d-7e2df983206f',
            '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887', -- Entity: MJ: Entity Index Fields
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887'),
            'SortDirection',
            'Sort Direction',
            'Sort direction of a Key column (ASC or DESC). INCLUDE columns default to ASC.',
            'nvarchar',
            20,
            0,
            0,
            0,
            'ASC',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b1f94f5d-181e-4604-866d-199ce3af55e4' OR (EntityID = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887' AND Name = '__mj_CreatedAt')) BEGIN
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
            'b1f94f5d-181e-4604-866d-199ce3af55e4',
            '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887', -- Entity: MJ: Entity Index Fields
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0d0f3a02-6216-4d70-982f-afb200219d13' OR (EntityID = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '0d0f3a02-6216-4d70-982f-afb200219d13',
            '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887', -- Entity: MJ: Entity Index Fields
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6b522afb-77e0-4f9d-a2bf-6050fe5b9a0b' OR (EntityID = '7CACEB65-9239-4708-9304-95CFA929FB16' AND Name = 'ID')) BEGIN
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
            '6b522afb-77e0-4f9d-a2bf-6050fe5b9a0b',
            '7CACEB65-9239-4708-9304-95CFA929FB16', -- Entity: MJ: Graph Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7CACEB65-9239-4708-9304-95CFA929FB16'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '997f8b21-bcf9-4a02-9c66-33a6f2093c8b' OR (EntityID = '7CACEB65-9239-4708-9304-95CFA929FB16' AND Name = 'GraphID')) BEGIN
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
            '997f8b21-bcf9-4a02-9c66-33a6f2093c8b',
            '7CACEB65-9239-4708-9304-95CFA929FB16', -- Entity: MJ: Graph Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7CACEB65-9239-4708-9304-95CFA929FB16'),
            'GraphID',
            'Graph ID',
            'The graph linked to the target record.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ff920c27-a4a0-4a4c-bb52-c654b30ae234' OR (EntityID = '7CACEB65-9239-4708-9304-95CFA929FB16' AND Name = 'EntityID')) BEGIN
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
            'ff920c27-a4a0-4a4c-bb52-c654b30ae234',
            '7CACEB65-9239-4708-9304-95CFA929FB16', -- Entity: MJ: Graph Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7CACEB65-9239-4708-9304-95CFA929FB16'),
            'EntityID',
            'Entity ID',
            'The entity of the linked record.',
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
            'E0238F34-2837-EF11-86D4-6045BDEE16E6',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2c728153-4215-44a6-ae14-2987e68fbd9d' OR (EntityID = '7CACEB65-9239-4708-9304-95CFA929FB16' AND Name = 'RecordID')) BEGIN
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
            '2c728153-4215-44a6-ae14-2987e68fbd9d',
            '7CACEB65-9239-4708-9304-95CFA929FB16', -- Entity: MJ: Graph Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7CACEB65-9239-4708-9304-95CFA929FB16'),
            'RecordID',
            'Record ID',
            'Primary key value of the linked record (scalar or concatenated composite key string). Polymorphic FK paired with EntityID.',
            'nvarchar',
            1400,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '763b100f-f9d8-49ca-abec-dc7af5b95695' OR (EntityID = '7CACEB65-9239-4708-9304-95CFA929FB16' AND Name = 'LinkType')) BEGIN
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
            '763b100f-f9d8-49ca-abec-dc7af5b95695',
            '7CACEB65-9239-4708-9304-95CFA929FB16', -- Entity: MJ: Graph Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7CACEB65-9239-4708-9304-95CFA929FB16'),
            'LinkType',
            'Link Type',
            'Classification of the link between the record and the graph: Owns, Scope, References, Source, or Other.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'References',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c7f85d67-f9b8-4125-b269-bff15c9d752d' OR (EntityID = '7CACEB65-9239-4708-9304-95CFA929FB16' AND Name = 'Description')) BEGIN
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
            'c7f85d67-f9b8-4125-b269-bff15c9d752d',
            '7CACEB65-9239-4708-9304-95CFA929FB16', -- Entity: MJ: Graph Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7CACEB65-9239-4708-9304-95CFA929FB16'),
            'Description',
            'Description',
            'Optional human-readable description explaining why the record is linked to this graph.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6e1a8f31-94df-40c4-983f-e6fb06e2a16e' OR (EntityID = '7CACEB65-9239-4708-9304-95CFA929FB16' AND Name = 'Sequence')) BEGIN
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
            '6e1a8f31-94df-40c4-983f-e6fb06e2a16e',
            '7CACEB65-9239-4708-9304-95CFA929FB16', -- Entity: MJ: Graph Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7CACEB65-9239-4708-9304-95CFA929FB16'),
            'Sequence',
            'Sequence',
            'Optional display or ordering sequence for links associated with a graph or record.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5e0ebedc-74f5-45ce-a0a4-675be44f6afc' OR (EntityID = '7CACEB65-9239-4708-9304-95CFA929FB16' AND Name = 'Metadata')) BEGIN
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
            '5e0ebedc-74f5-45ce-a0a4-675be44f6afc',
            '7CACEB65-9239-4708-9304-95CFA929FB16', -- Entity: MJ: Graph Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7CACEB65-9239-4708-9304-95CFA929FB16'),
            'Metadata',
            'Metadata',
            'Optional JSON metadata payload associated with this graph link.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3e901956-f9b0-4937-9a11-b070942392af' OR (EntityID = '7CACEB65-9239-4708-9304-95CFA929FB16' AND Name = '__mj_CreatedAt')) BEGIN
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
            '3e901956-f9b0-4937-9a11-b070942392af',
            '7CACEB65-9239-4708-9304-95CFA929FB16', -- Entity: MJ: Graph Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7CACEB65-9239-4708-9304-95CFA929FB16'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b2e38b47-7868-4963-99b2-2582c07c125a' OR (EntityID = '7CACEB65-9239-4708-9304-95CFA929FB16' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'b2e38b47-7868-4963-99b2-2582c07c125a',
            '7CACEB65-9239-4708-9304-95CFA929FB16', -- Entity: MJ: Graph Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7CACEB65-9239-4708-9304-95CFA929FB16'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '65a864de-d4c9-4dd7-92a6-6f8e4d7d3401' OR (EntityID = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8' AND Name = 'ID')) BEGIN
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
            '65a864de-d4c9-4dd7-92a6-6f8e4d7d3401',
            'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', -- Entity: MJ: Entity Indices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fa792afa-2a3b-4920-b0f2-d9fee99c1d64' OR (EntityID = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8' AND Name = 'EntityID')) BEGIN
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
            'fa792afa-2a3b-4920-b0f2-d9fee99c1d64',
            'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', -- Entity: MJ: Entity Indices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8'),
            'EntityID',
            'Entity ID',
            'The entity whose base table owns this index.',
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
            'E0238F34-2837-EF11-86D4-6045BDEE16E6',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '63b0481b-55b1-400d-88b3-0c5cc32444e7' OR (EntityID = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8' AND Name = 'Name')) BEGIN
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
            '63b0481b-55b1-400d-88b3-0c5cc32444e7',
            'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', -- Entity: MJ: Entity Indices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8'),
            'Name',
            'Name',
            'The index name in the database (or proposed index name when Status is Proposed/Rejected).',
            'nvarchar',
            510,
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
            1,
            1,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5c9f6fa4-4368-4ba4-a640-0cfd31ebb0dc' OR (EntityID = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8' AND Name = 'IndexType')) BEGIN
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
            '5c9f6fa4-4368-4ba4-a640-0cfd31ebb0dc',
            'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', -- Entity: MJ: Entity Indices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8'),
            'IndexType',
            'Index Type',
            'Normalized cross-database index type: BTree, Hash, FullText, Columnstore, GIN, GiST, BRIN, Spatial, XML, or Other.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'BTree',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8f56be72-11d7-4e8d-8e08-94f3805efba3' OR (EntityID = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8' AND Name = 'NativeType')) BEGIN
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
            '8f56be72-11d7-4e8d-8e08-94f3805efba3',
            'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', -- Entity: MJ: Entity Indices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8'),
            'NativeType',
            'Native Type',
            'Database-native index type or access method name (for example CLUSTERED, NONCLUSTERED, btree, gin).',
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd632983e-723e-4461-ba84-47152fe37cea' OR (EntityID = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8' AND Name = 'IsUnique')) BEGIN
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
            'd632983e-723e-4461-ba84-47152fe37cea',
            'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', -- Entity: MJ: Entity Indices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8'),
            'IsUnique',
            'Is Unique',
            'True when the index enforces uniqueness across its key columns.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '54cb3195-7525-4f8a-b4eb-01943222e1ef' OR (EntityID = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8' AND Name = 'IsPrimaryKey')) BEGIN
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
            '54cb3195-7525-4f8a-b4eb-01943222e1ef',
            'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', -- Entity: MJ: Entity Indices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8'),
            'IsPrimaryKey',
            'Is Primary Key',
            'True when this index backs the table''s primary key constraint.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a2d78e1d-3508-4025-86bb-98dd207e0991' OR (EntityID = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8' AND Name = 'IsClustered')) BEGIN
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
            'a2d78e1d-3508-4025-86bb-98dd207e0991',
            'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', -- Entity: MJ: Entity Indices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8'),
            'IsClustered',
            'Is Clustered',
            'True when the index is clustered (SQL Server CLUSTERED / CLUSTERED COLUMNSTORE or PostgreSQL indisclustered).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '63791d8e-d830-4455-9275-e3ad2dc7ca96' OR (EntityID = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8' AND Name = 'FilterDefinition')) BEGIN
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
            '63791d8e-d830-4455-9275-e3ad2dc7ca96',
            'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', -- Entity: MJ: Entity Indices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8'),
            'FilterDefinition',
            'Filter Definition',
            'Predicate expression for a filtered (SQL Server) or partial (PostgreSQL) index; NULL when unfiltered.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9a96ee03-ad70-4be3-a22f-7ec59c8842b0' OR (EntityID = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8' AND Name = 'HasExpressions')) BEGIN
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
            '9a96ee03-ad70-4be3-a22f-7ec59c8842b0',
            'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', -- Entity: MJ: Entity Indices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8'),
            'HasExpressions',
            'Has Expressions',
            'True when one or more key parts are expressions rather than plain base-table columns.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd9a7b380-f115-4941-83ca-10d8c94f15a9' OR (EntityID = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8' AND Name = 'Source')) BEGIN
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
            'd9a7b380-f115-4941-83ca-10d8c94f15a9',
            'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', -- Entity: MJ: Entity Indices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8'),
            'Source',
            'Source',
            'Origin of the index record: Database (discovered in catalog), CodeGen (auto-generated IDX_AUTO_MJ_FKEY_* index), or DBAutoDoc (proposed by DBAutoDoc Index Advisor).',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Database',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd891b590-689c-4211-9f02-3376db997352' OR (EntityID = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8' AND Name = 'Status')) BEGIN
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
            'd891b590-689c-4211-9f02-3376db997352',
            'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', -- Entity: MJ: Entity Indices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8'),
            'Status',
            'Status',
            'Lifecycle status of the index: Active (exists in database), Proposed (recommended but not yet created), or Rejected (proposal dismissed).',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Active',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8c87336c-e86b-493c-a91c-107ae6e81b0d' OR (EntityID = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8' AND Name = 'Description')) BEGIN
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
            '8c87336c-e86b-493c-a91c-107ae6e81b0d',
            'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', -- Entity: MJ: Entity Indices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8'),
            'Description',
            'Description',
            'Optional human-readable description or advisor rationale for why this index exists or is proposed.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '73eeccb8-820a-418c-9040-734a04521887' OR (EntityID = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8' AND Name = '__mj_CreatedAt')) BEGIN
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
            '73eeccb8-820a-418c-9040-734a04521887',
            'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', -- Entity: MJ: Entity Indices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9163cf6e-8af7-4d6e-a07c-e41aa3bce277' OR (EntityID = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '9163cf6e-8af7-4d6e-a07c-e41aa3bce277',
            'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', -- Entity: MJ: Entity Indices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8'),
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

/* SQL text to sync entity unique keys (3 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('22a4344e-c5a3-45b4-bcd1-6d77ed093b05', '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887', 'UQ_EntityIndexField_Index_Sequence', 'EntityIndexID,Sequence', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('21d5d5de-e227-4e96-a7d7-3e68e0892691', '7CACEB65-9239-4708-9304-95CFA929FB16', 'UQ_GraphLink_Graph_Entity_Record_Type', 'GraphID,EntityID,RecordID,LinkType', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('2e95bd65-fc12-4acb-a574-6b162db7473a', 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', 'UQ_EntityIndex_EntityID_Name', 'EntityID,Name', NULL);

/* SQL text to sync 10 entity field value row(s) for entity field ID 5C9F6FA4-4368-4BA4-A640-0CFD31EBB0DC */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('686e864c-840a-4a87-aac2-f6df2e07a4bc', '5C9F6FA4-4368-4BA4-A640-0CFD31EBB0DC', 1, 'BRIN', 'BRIN', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('55140068-2b64-4f9c-a0d3-b4784697192a', '5C9F6FA4-4368-4BA4-A640-0CFD31EBB0DC', 2, 'BTree', 'BTree', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('7de3f557-87b6-4c1c-9bb3-6955e701cb4f', '5C9F6FA4-4368-4BA4-A640-0CFD31EBB0DC', 3, 'Columnstore', 'Columnstore', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e6e782c0-a5cc-4502-b8e1-6fa998fa1830', '5C9F6FA4-4368-4BA4-A640-0CFD31EBB0DC', 4, 'FullText', 'FullText', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('f031e663-afda-40f6-b277-0381336d5e5e', '5C9F6FA4-4368-4BA4-A640-0CFD31EBB0DC', 5, 'GIN', 'GIN', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('47a65f43-5a4b-4db9-b484-7a230692eced', '5C9F6FA4-4368-4BA4-A640-0CFD31EBB0DC', 6, 'GiST', 'GiST', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('fc6f9618-2b9c-41b4-bcc5-41442a4eaddf', '5C9F6FA4-4368-4BA4-A640-0CFD31EBB0DC', 7, 'Hash', 'Hash', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('11ab3982-e73e-4b5f-851a-6948eb223ef0', '5C9F6FA4-4368-4BA4-A640-0CFD31EBB0DC', 8, 'Other', 'Other', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('1bf8a808-f484-4140-861d-7624e23e7d3e', '5C9F6FA4-4368-4BA4-A640-0CFD31EBB0DC', 9, 'Spatial', 'Spatial', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('92af061f-c7ca-4ac3-872c-138a402c6b82', '5C9F6FA4-4368-4BA4-A640-0CFD31EBB0DC', 10, 'XML', 'XML', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 5C9F6FA4-4368-4BA4-A640-0CFD31EBB0DC */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='5C9F6FA4-4368-4BA4-A640-0CFD31EBB0DC';

/* SQL text to sync 3 entity field value row(s) for entity field ID D9A7B380-F115-4941-83CA-10D8C94F15A9 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ecfc0f6d-421c-4524-b0dd-3a92e737838d', 'D9A7B380-F115-4941-83CA-10D8C94F15A9', 1, 'CodeGen', 'CodeGen', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c72c41d2-1041-4075-9b4b-ffdc0dd550cf', 'D9A7B380-F115-4941-83CA-10D8C94F15A9', 2, 'DBAutoDoc', 'DBAutoDoc', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('759e0b13-7f8c-4946-afb6-d32ed9dde776', 'D9A7B380-F115-4941-83CA-10D8C94F15A9', 3, 'Database', 'Database', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID D9A7B380-F115-4941-83CA-10D8C94F15A9 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='D9A7B380-F115-4941-83CA-10D8C94F15A9';

/* SQL text to sync 3 entity field value row(s) for entity field ID D891B590-689C-4211-9F02-3376DB997352 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e8ffbf6a-2618-46b3-92e9-a9ff373ae186', 'D891B590-689C-4211-9F02-3376DB997352', 1, 'Active', 'Active', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('094dbcce-636e-4e8b-9073-e30ce20c9953', 'D891B590-689C-4211-9F02-3376DB997352', 2, 'Proposed', 'Proposed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8aa090ef-c015-48b3-a89f-a063295f8261', 'D891B590-689C-4211-9F02-3376DB997352', 3, 'Rejected', 'Rejected', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID D891B590-689C-4211-9F02-3376DB997352 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='D891B590-689C-4211-9F02-3376DB997352';

/* SQL text to sync 2 entity field value row(s) for entity field ID 4BFEB72E-3F49-40FC-AB02-C96D6BE7D2CE */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('f704836d-6d6d-4690-a7ec-0fff477a9056', '4BFEB72E-3F49-40FC-AB02-C96D6BE7D2CE', 1, 'Include', 'Include', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('275f11a6-5f52-48c6-a715-344458b6d43b', '4BFEB72E-3F49-40FC-AB02-C96D6BE7D2CE', 2, 'Key', 'Key', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 4BFEB72E-3F49-40FC-AB02-C96D6BE7D2CE */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='4BFEB72E-3F49-40FC-AB02-C96D6BE7D2CE';

/* SQL text to sync 2 entity field value row(s) for entity field ID 4C126441-C92E-4271-BB9D-7E2DF983206F */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('cc783e53-3e03-4eea-b35b-e77dbb7e6668', '4C126441-C92E-4271-BB9D-7E2DF983206F', 1, 'ASC', 'ASC', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8af7e97c-c832-43c1-92a8-7489d0cbd352', '4C126441-C92E-4271-BB9D-7E2DF983206F', 2, 'DESC', 'DESC', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 4C126441-C92E-4271-BB9D-7E2DF983206F */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='4C126441-C92E-4271-BB9D-7E2DF983206F';

/* SQL text to sync 5 entity field value row(s) for entity field ID 763B100F-F9D8-49CA-ABEC-DC7AF5B95695 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('25571ac6-2431-4e5f-9686-a8999c4cb421', '763B100F-F9D8-49CA-ABEC-DC7AF5B95695', 1, 'Other', 'Other', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ae90d03a-d4ba-4017-9cbc-c46268d9e42a', '763B100F-F9D8-49CA-ABEC-DC7AF5B95695', 2, 'Owns', 'Owns', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('0d17e40f-d5e8-422c-bd7e-fc75191d61f6', '763B100F-F9D8-49CA-ABEC-DC7AF5B95695', 3, 'References', 'References', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('be5c6196-3102-4634-b8f7-f4757b879fba', '763B100F-F9D8-49CA-ABEC-DC7AF5B95695', 4, 'Scope', 'Scope', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d5017aae-f1c2-4d0c-aa85-dcf49673c7e5', '763B100F-F9D8-49CA-ABEC-DC7AF5B95695', 5, 'Source', 'Source', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 763B100F-F9D8-49CA-ABEC-DC7AF5B95695 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='763B100F-F9D8-49CA-ABEC-DC7AF5B95695';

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


/* Create Entity Relationship: MJ: Entity Fields -> MJ: Entity Index Fields (One To Many via EntityFieldID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '714b6710-f564-490e-a5dc-9c0c2f18792c' OR ([EntityID] = 'DF238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887' AND [RelatedEntityJoinField] = 'EntityFieldID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('714b6710-f564-490e-a5dc-9c0c2f18792c', 'DF238F34-2837-EF11-86D4-6045BDEE16E6', '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887', 'EntityFieldID', 'One To Many', 1, 1, 4, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Entities -> MJ: Graph Links (One To Many via EntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'db9cb40c-714d-4b9c-83c4-821d51ff3cac' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '7CACEB65-9239-4708-9304-95CFA929FB16' AND [RelatedEntityJoinField] = 'EntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('db9cb40c-714d-4b9c-83c4-821d51ff3cac', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '7CACEB65-9239-4708-9304-95CFA929FB16', 'EntityID', 'One To Many', 1, 1, 107, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Entities -> MJ: Entity Indices (One To Many via EntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '6075feba-9b49-4b00-b719-db4cb6d9370a' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8' AND [RelatedEntityJoinField] = 'EntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('6075feba-9b49-4b00-b719-db4cb6d9370a', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', 'EntityID', 'One To Many', 1, 1, 108, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Graphs -> MJ: Graph Links (One To Many via GraphID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'f3819b6e-e825-4d33-9bae-5e6efd68e984' OR ([EntityID] = '1A487757-9198-4346-85CE-8A5374E82FE9' AND [RelatedEntityID] = '7CACEB65-9239-4708-9304-95CFA929FB16' AND [RelatedEntityJoinField] = 'GraphID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('f3819b6e-e825-4d33-9bae-5e6efd68e984', '1A487757-9198-4346-85CE-8A5374E82FE9', '7CACEB65-9239-4708-9304-95CFA929FB16', 'GraphID', 'One To Many', 1, 1, 9, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Entity Indices -> MJ: Entity Index Fields (One To Many via EntityIndexID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '116190a9-5e96-4dfd-980d-b7763f892c3d' OR ([EntityID] = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8' AND [RelatedEntityID] = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887' AND [RelatedEntityJoinField] = 'EntityIndexID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('116190a9-5e96-4dfd-980d-b7763f892c3d', 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887', 'EntityIndexID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;

/* SQL text to update entity field related entity name field map for entity field ID 9C4B24A9-76C9-421B-A35D-5D6125877E25 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='9C4B24A9-76C9-421B-A35D-5D6125877E25', @RelatedEntityNameFieldMap='EntityIndex';

/* SQL text to update entity field related entity name field map for entity field ID FA792AFA-2A3B-4920-B0F2-D9FEE99C1D64 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='FA792AFA-2A3B-4920-B0F2-D9FEE99C1D64', @RelatedEntityNameFieldMap='Entity';

/* SQL text to update entity field related entity name field map for entity field ID 8F7B7986-B5DE-420C-A40D-469E2A8D0619 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='8F7B7986-B5DE-420C-A40D-469E2A8D0619', @RelatedEntityNameFieldMap='EntityField';

/* Index for Foreign Keys for EntityIndexField */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Index Fields
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key EntityIndexID in table EntityIndexField
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_EntityIndexField_EntityIndexID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityIndexField]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityIndexField]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityIndexID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_EntityIndexField_EntityIndexID ON [${flyway:defaultSchema}].[EntityIndexField] ([EntityIndexID]);

-- Index for foreign key EntityFieldID in table EntityIndexField
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_EntityIndexField_EntityFieldID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityIndexField]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityIndexField]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityFieldID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_EntityIndexField_EntityFieldID ON [${flyway:defaultSchema}].[EntityIndexField] ([EntityFieldID]);

/* Base View SQL for MJ: Entity Index Fields */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Index Fields
-- Item: vwEntityIndexFields
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Entity Index Fields
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  EntityIndexField
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwEntityIndexFields]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwEntityIndexFields];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwEntityIndexFields]
AS
SELECT
    e.*,
    MJEntityIndex_EntityIndexID.[Name] AS [EntityIndex],
    MJEntityField_EntityFieldID.[Name] AS [EntityField]
FROM
    [${flyway:defaultSchema}].[EntityIndexField] AS e
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[EntityIndex] AS MJEntityIndex_EntityIndexID
  ON
    [e].[EntityIndexID] = MJEntityIndex_EntityIndexID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[EntityField] AS MJEntityField_EntityFieldID
  ON
    [e].[EntityFieldID] = MJEntityField_EntityFieldID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwEntityIndexFields] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Entity Index Fields */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Index Fields
-- Item: Permissions for vwEntityIndexFields
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwEntityIndexFields] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Entity Index Fields */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Index Fields
-- Item: spCreateEntityIndexField
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR EntityIndexField
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateEntityIndexField]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateEntityIndexField];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateEntityIndexField]
    @ID uniqueidentifier = NULL,
    @EntityIndexID uniqueidentifier,
    @EntityFieldID_Clear bit = 0,
    @EntityFieldID uniqueidentifier = NULL,
    @Expression_Clear bit = 0,
    @Expression nvarchar(MAX) = NULL,
    @Sequence int,
    @Role nvarchar(20) = NULL,
    @SortDirection nvarchar(10) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[EntityIndexField]
            (
                [ID],
                [EntityIndexID],
                [EntityFieldID],
                [Expression],
                [Sequence],
                [Role],
                [SortDirection]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @EntityIndexID,
                CASE WHEN @EntityFieldID_Clear = 1 THEN NULL ELSE ISNULL(@EntityFieldID, NULL) END,
                CASE WHEN @Expression_Clear = 1 THEN NULL ELSE ISNULL(@Expression, NULL) END,
                @Sequence,
                ISNULL(@Role, 'Key'),
                ISNULL(@SortDirection, 'ASC')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[EntityIndexField]
            (
                [EntityIndexID],
                [EntityFieldID],
                [Expression],
                [Sequence],
                [Role],
                [SortDirection]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @EntityIndexID,
                CASE WHEN @EntityFieldID_Clear = 1 THEN NULL ELSE ISNULL(@EntityFieldID, NULL) END,
                CASE WHEN @Expression_Clear = 1 THEN NULL ELSE ISNULL(@Expression, NULL) END,
                @Sequence,
                ISNULL(@Role, 'Key'),
                ISNULL(@SortDirection, 'ASC')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwEntityIndexFields] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityIndexField] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Entity Index Fields */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityIndexField] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Entity Index Fields */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Index Fields
-- Item: spUpdateEntityIndexField
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR EntityIndexField
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateEntityIndexField]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateEntityIndexField];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateEntityIndexField]
    @ID uniqueidentifier,
    @EntityIndexID uniqueidentifier = NULL,
    @EntityFieldID_Clear bit = 0,
    @EntityFieldID uniqueidentifier = NULL,
    @Expression_Clear bit = 0,
    @Expression nvarchar(MAX) = NULL,
    @Sequence int = NULL,
    @Role nvarchar(20) = NULL,
    @SortDirection nvarchar(10) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[EntityIndexField]
    SET
        [EntityIndexID] = ISNULL(@EntityIndexID, [EntityIndexID]),
        [EntityFieldID] = CASE WHEN @EntityFieldID_Clear = 1 THEN NULL ELSE ISNULL(@EntityFieldID, [EntityFieldID]) END,
        [Expression] = CASE WHEN @Expression_Clear = 1 THEN NULL ELSE ISNULL(@Expression, [Expression]) END,
        [Sequence] = ISNULL(@Sequence, [Sequence]),
        [Role] = ISNULL(@Role, [Role]),
        [SortDirection] = ISNULL(@SortDirection, [SortDirection]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwEntityIndexFields] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwEntityIndexFields]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityIndexField] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the EntityIndexField table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateEntityIndexField]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateEntityIndexField];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateEntityIndexField
ON [${flyway:defaultSchema}].[EntityIndexField]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[EntityIndexField]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[EntityIndexField] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Entity Index Fields */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityIndexField] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Entity Index Fields */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Index Fields
-- Item: spDeleteEntityIndexField
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR EntityIndexField
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteEntityIndexField]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteEntityIndexField];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteEntityIndexField]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[EntityIndexField]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityIndexField] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Entity Index Fields */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityIndexField] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for EntityIndex */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Indices
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key EntityID in table EntityIndex
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_EntityIndex_EntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityIndex]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[EntityIndex]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_EntityIndex_EntityID ON [${flyway:defaultSchema}].[EntityIndex] ([EntityID]);

/* Base View SQL for MJ: Entity Indices */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Indices
-- Item: vwEntityIndices
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Entity Indices
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  EntityIndex
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwEntityIndices]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwEntityIndices];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwEntityIndices]
AS
SELECT
    e.*,
    MJEntity_EntityID.[Name] AS [Entity]
FROM
    [${flyway:defaultSchema}].[EntityIndex] AS e
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_EntityID
  ON
    [e].[EntityID] = MJEntity_EntityID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwEntityIndices] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Entity Indices */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Indices
-- Item: Permissions for vwEntityIndices
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwEntityIndices] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Entity Indices */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Indices
-- Item: spCreateEntityIndex
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR EntityIndex
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateEntityIndex]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateEntityIndex];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateEntityIndex]
    @ID uniqueidentifier = NULL,
    @EntityID uniqueidentifier,
    @Name nvarchar(255),
    @IndexType nvarchar(20) = NULL,
    @NativeType nvarchar(100),
    @IsUnique bit = NULL,
    @IsPrimaryKey bit = NULL,
    @IsClustered bit = NULL,
    @FilterDefinition_Clear bit = 0,
    @FilterDefinition nvarchar(MAX) = NULL,
    @HasExpressions bit = NULL,
    @Source nvarchar(20) = NULL,
    @Status nvarchar(20) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[EntityIndex]
            (
                [ID],
                [EntityID],
                [Name],
                [IndexType],
                [NativeType],
                [IsUnique],
                [IsPrimaryKey],
                [IsClustered],
                [FilterDefinition],
                [HasExpressions],
                [Source],
                [Status],
                [Description]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @EntityID,
                @Name,
                ISNULL(@IndexType, 'BTree'),
                @NativeType,
                ISNULL(@IsUnique, 0),
                ISNULL(@IsPrimaryKey, 0),
                ISNULL(@IsClustered, 0),
                CASE WHEN @FilterDefinition_Clear = 1 THEN NULL ELSE ISNULL(@FilterDefinition, NULL) END,
                ISNULL(@HasExpressions, 0),
                ISNULL(@Source, 'Database'),
                ISNULL(@Status, 'Active'),
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[EntityIndex]
            (
                [EntityID],
                [Name],
                [IndexType],
                [NativeType],
                [IsUnique],
                [IsPrimaryKey],
                [IsClustered],
                [FilterDefinition],
                [HasExpressions],
                [Source],
                [Status],
                [Description]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @EntityID,
                @Name,
                ISNULL(@IndexType, 'BTree'),
                @NativeType,
                ISNULL(@IsUnique, 0),
                ISNULL(@IsPrimaryKey, 0),
                ISNULL(@IsClustered, 0),
                CASE WHEN @FilterDefinition_Clear = 1 THEN NULL ELSE ISNULL(@FilterDefinition, NULL) END,
                ISNULL(@HasExpressions, 0),
                ISNULL(@Source, 'Database'),
                ISNULL(@Status, 'Active'),
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwEntityIndices] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityIndex] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Entity Indices */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateEntityIndex] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Entity Indices */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Indices
-- Item: spUpdateEntityIndex
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR EntityIndex
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateEntityIndex]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateEntityIndex];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateEntityIndex]
    @ID uniqueidentifier,
    @EntityID uniqueidentifier = NULL,
    @Name nvarchar(255) = NULL,
    @IndexType nvarchar(20) = NULL,
    @NativeType nvarchar(100) = NULL,
    @IsUnique bit = NULL,
    @IsPrimaryKey bit = NULL,
    @IsClustered bit = NULL,
    @FilterDefinition_Clear bit = 0,
    @FilterDefinition nvarchar(MAX) = NULL,
    @HasExpressions bit = NULL,
    @Source nvarchar(20) = NULL,
    @Status nvarchar(20) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[EntityIndex]
    SET
        [EntityID] = ISNULL(@EntityID, [EntityID]),
        [Name] = ISNULL(@Name, [Name]),
        [IndexType] = ISNULL(@IndexType, [IndexType]),
        [NativeType] = ISNULL(@NativeType, [NativeType]),
        [IsUnique] = ISNULL(@IsUnique, [IsUnique]),
        [IsPrimaryKey] = ISNULL(@IsPrimaryKey, [IsPrimaryKey]),
        [IsClustered] = ISNULL(@IsClustered, [IsClustered]),
        [FilterDefinition] = CASE WHEN @FilterDefinition_Clear = 1 THEN NULL ELSE ISNULL(@FilterDefinition, [FilterDefinition]) END,
        [HasExpressions] = ISNULL(@HasExpressions, [HasExpressions]),
        [Source] = ISNULL(@Source, [Source]),
        [Status] = ISNULL(@Status, [Status]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwEntityIndices] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwEntityIndices]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityIndex] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the EntityIndex table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateEntityIndex]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateEntityIndex];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateEntityIndex
ON [${flyway:defaultSchema}].[EntityIndex]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[EntityIndex]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[EntityIndex] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Entity Indices */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateEntityIndex] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Entity Indices */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Entity Indices
-- Item: spDeleteEntityIndex
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR EntityIndex
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteEntityIndex]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteEntityIndex];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteEntityIndex]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[EntityIndex]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityIndex] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Entity Indices */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteEntityIndex] TO [cdp_Developer], [cdp_Integration];

/* SQL text to update entity field related entity name field map for entity field ID 997F8B21-BCF9-4A02-9C66-33A6F2093C8B */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='997F8B21-BCF9-4A02-9C66-33A6F2093C8B', @RelatedEntityNameFieldMap='Graph';

/* SQL text to update entity field related entity name field map for entity field ID FF920C27-A4A0-4A4C-BB52-C654B30AE234 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='FF920C27-A4A0-4A4C-BB52-C654B30AE234', @RelatedEntityNameFieldMap='Entity';

/* Index for Foreign Keys for GraphLink */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Graph Links
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key GraphID in table GraphLink
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_GraphLink_GraphID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[GraphLink]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[GraphLink]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_GraphLink_GraphID ON [${flyway:defaultSchema}].[GraphLink] ([GraphID]);

-- Index for foreign key EntityID in table GraphLink
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_GraphLink_EntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[GraphLink]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[GraphLink]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_GraphLink_EntityID ON [${flyway:defaultSchema}].[GraphLink] ([EntityID]);

/* Base View SQL for MJ: Graph Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Graph Links
-- Item: vwGraphLinks
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Graph Links
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  GraphLink
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwGraphLinks]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwGraphLinks];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwGraphLinks]
AS
SELECT
    g.*,
    MJGraph_GraphID.[Name] AS [Graph],
    MJEntity_EntityID.[Name] AS [Entity]
FROM
    [${flyway:defaultSchema}].[GraphLink] AS g
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Graph] AS MJGraph_GraphID
  ON
    [g].[GraphID] = MJGraph_GraphID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_EntityID
  ON
    [g].[EntityID] = MJEntity_EntityID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwGraphLinks] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Graph Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Graph Links
-- Item: Permissions for vwGraphLinks
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwGraphLinks] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Graph Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Graph Links
-- Item: spCreateGraphLink
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR GraphLink
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateGraphLink]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateGraphLink];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateGraphLink]
    @ID uniqueidentifier = NULL,
    @GraphID uniqueidentifier,
    @EntityID uniqueidentifier,
    @RecordID nvarchar(700),
    @LinkType nvarchar(20) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @Sequence_Clear bit = 0,
    @Sequence int = NULL,
    @Metadata_Clear bit = 0,
    @Metadata nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[GraphLink]
            (
                [ID],
                [GraphID],
                [EntityID],
                [RecordID],
                [LinkType],
                [Description],
                [Sequence],
                [Metadata]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @GraphID,
                @EntityID,
                @RecordID,
                ISNULL(@LinkType, 'References'),
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @Sequence_Clear = 1 THEN NULL ELSE ISNULL(@Sequence, NULL) END,
                CASE WHEN @Metadata_Clear = 1 THEN NULL ELSE ISNULL(@Metadata, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[GraphLink]
            (
                [GraphID],
                [EntityID],
                [RecordID],
                [LinkType],
                [Description],
                [Sequence],
                [Metadata]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @GraphID,
                @EntityID,
                @RecordID,
                ISNULL(@LinkType, 'References'),
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @Sequence_Clear = 1 THEN NULL ELSE ISNULL(@Sequence, NULL) END,
                CASE WHEN @Metadata_Clear = 1 THEN NULL ELSE ISNULL(@Metadata, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwGraphLinks] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateGraphLink] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Graph Links */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateGraphLink] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Graph Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Graph Links
-- Item: spUpdateGraphLink
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR GraphLink
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateGraphLink]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateGraphLink];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateGraphLink]
    @ID uniqueidentifier,
    @GraphID uniqueidentifier = NULL,
    @EntityID uniqueidentifier = NULL,
    @RecordID nvarchar(700) = NULL,
    @LinkType nvarchar(20) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @Sequence_Clear bit = 0,
    @Sequence int = NULL,
    @Metadata_Clear bit = 0,
    @Metadata nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[GraphLink]
    SET
        [GraphID] = ISNULL(@GraphID, [GraphID]),
        [EntityID] = ISNULL(@EntityID, [EntityID]),
        [RecordID] = ISNULL(@RecordID, [RecordID]),
        [LinkType] = ISNULL(@LinkType, [LinkType]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [Sequence] = CASE WHEN @Sequence_Clear = 1 THEN NULL ELSE ISNULL(@Sequence, [Sequence]) END,
        [Metadata] = CASE WHEN @Metadata_Clear = 1 THEN NULL ELSE ISNULL(@Metadata, [Metadata]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwGraphLinks] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwGraphLinks]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateGraphLink] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the GraphLink table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateGraphLink]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateGraphLink];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateGraphLink
ON [${flyway:defaultSchema}].[GraphLink]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[GraphLink]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[GraphLink] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Graph Links */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateGraphLink] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Graph Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Graph Links
-- Item: spDeleteGraphLink
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR GraphLink
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteGraphLink]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteGraphLink];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteGraphLink]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[GraphLink]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteGraphLink] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Graph Links */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteGraphLink] TO [cdp_Developer], [cdp_Integration];

/* SQL text to insert 5 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e71f0b8e-56b4-4f85-bd42-3d5457cfcb79' OR (EntityID = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887' AND Name = 'EntityIndex')) BEGIN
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
            'e71f0b8e-56b4-4f85-bd42-3d5457cfcb79',
            '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887', -- Entity: MJ: Entity Index Fields
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887'),
            'EntityIndex',
            'Entity Index',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '86c2d726-ce94-4172-bf0b-17df1d868fca' OR (EntityID = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887' AND Name = 'EntityField')) BEGIN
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
            '86c2d726-ce94-4172-bf0b-17df1d868fca',
            '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887', -- Entity: MJ: Entity Index Fields
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887'),
            'EntityField',
            'Entity Field',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7f6b7937-33d8-4811-86be-a9f4983fb31f' OR (EntityID = '7CACEB65-9239-4708-9304-95CFA929FB16' AND Name = 'Graph')) BEGIN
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
            '7f6b7937-33d8-4811-86be-a9f4983fb31f',
            '7CACEB65-9239-4708-9304-95CFA929FB16', -- Entity: MJ: Graph Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7CACEB65-9239-4708-9304-95CFA929FB16'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'dc44e8b7-c5d0-43f8-8a24-2a67082e26f7' OR (EntityID = '7CACEB65-9239-4708-9304-95CFA929FB16' AND Name = 'Entity')) BEGIN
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
            'dc44e8b7-c5d0-43f8-8a24-2a67082e26f7',
            '7CACEB65-9239-4708-9304-95CFA929FB16', -- Entity: MJ: Graph Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7CACEB65-9239-4708-9304-95CFA929FB16'),
            'Entity',
            'Entity',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ad4168ec-2b7d-4782-ad34-a127dd8def91' OR (EntityID = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8' AND Name = 'Entity')) BEGIN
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
            'ad4168ec-2b7d-4782-ad34-a127dd8def91',
            'DCE12709-8356-4EAE-8EA7-EDBD436E56D8', -- Entity: MJ: Entity Indices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DCE12709-8356-4EAE-8EA7-EDBD436E56D8'),
            'Entity',
            'Entity',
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
GO
-- ===================== Native SQL Server EntityIndex Catalog Seed (Finding 261) =====================
-- Exception granted for this file only (Canon Wave 2 Review Finding 261):
--   EntityIndex and EntityIndexField rows describe per-host catalog facts (including host-specific
--   system-generated PK/UQ names and Open App / client schemas) rather than build-machine state.
--   Both this T-SQL block and its PostgreSQL mirror populate Active index metadata at apply time
--   from the host's own catalog for every registered non-virtual entity in [${flyway:defaultSchema}].[Entity]
--   (covering the core schema, Open App, and client tables alike). Idempotent via NOT EXISTS guards.
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] (
    [EntityID],
    [Name],
    [IndexType],
    [NativeType],
    [IsUnique],
    [IsPrimaryKey],
    [IsClustered],
    [FilterDefinition],
    [HasExpressions],
    [Source],
    [Status]
)
SELECT
    e.[ID] AS [EntityID],
    i.name AS [Name],
    CASE UPPER(LTRIM(RTRIM(i.type_desc)))
        WHEN N'CLUSTERED' THEN N'BTree'
        WHEN N'NONCLUSTERED' THEN N'BTree'
        WHEN N'BTREE' THEN N'BTree'
        WHEN N'NONCLUSTERED HASH' THEN N'Hash'
        WHEN N'HASH' THEN N'Hash'
        WHEN N'CLUSTERED COLUMNSTORE' THEN N'Columnstore'
        WHEN N'NONCLUSTERED COLUMNSTORE' THEN N'Columnstore'
        WHEN N'COLUMNSTORE' THEN N'Columnstore'
        WHEN N'SPATIAL' THEN N'Spatial'
        WHEN N'XML' THEN N'XML'
        ELSE CASE WHEN UPPER(i.type_desc) LIKE N'%COLUMNSTORE%' THEN N'Columnstore' ELSE N'Other' END
    END AS [IndexType],
    i.type_desc AS [NativeType],
    i.is_unique AS [IsUnique],
    i.is_primary_key AS [IsPrimaryKey],
    CAST(CASE WHEN i.type IN (1, 5) THEN 1 ELSE 0 END AS BIT) AS [IsClustered],
    NULLIF(LTRIM(RTRIM(i.filter_definition)), N'') AS [FilterDefinition],
    CAST(0 AS BIT) AS [HasExpressions],
    CASE
        WHEN UPPER(i.name) LIKE N'IDX_AUTO_MJ_FKEY_%'
          OR UPPER(i.name) LIKE N'IDX_AUTO_MJ_SOFTPK_%'
          OR UPPER(i.name) LIKE N'IDX_FTS_%' THEN N'CodeGen'
        ELSE N'Database'
    END AS [Source],
    N'Active' AS [Status]
FROM sys.indexes i
INNER JOIN sys.tables t ON t.object_id = i.object_id
INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
INNER JOIN [${flyway:defaultSchema}].[Entity] e
    ON LOWER(e.[SchemaName]) = LOWER(s.name)
   AND LOWER(e.[BaseTable]) = LOWER(t.name)
   AND COALESCE(e.[VirtualEntity], 0) = 0
WHERE i.type > 0
  AND i.is_hypothetical = 0
  AND i.is_disabled = 0
  AND NOT EXISTS (
      SELECT 1
      FROM [${flyway:defaultSchema}].[EntityIndex] existing
      WHERE existing.[EntityID] = e.[ID]
        AND existing.[Name] = i.name
  );
GO

INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] (
    [EntityIndexID],
    [EntityFieldID],
    [Expression],
    [Sequence],
    [Role],
    [SortDirection]
)
SELECT
    sub.[EntityIndexID],
    sub.[EntityFieldID],
    sub.[Expression],
    sub.[Sequence],
    sub.[Role],
    sub.[SortDirection]
FROM (
    SELECT
        ei.[ID] AS [EntityIndexID],
        ef.[ID] AS [EntityFieldID],
        CAST(NULL AS NVARCHAR(MAX)) AS [Expression],
        ROW_NUMBER() OVER (
            PARTITION BY ei.[ID]
            ORDER BY
                ISNULL(ic.is_included_column, 0),
                CASE
                    WHEN ISNULL(ic.is_included_column, 0) = 0 THEN ISNULL(ic.key_ordinal, 0)
                    ELSE ISNULL(ic.index_column_id, 0)
                END,
                ISNULL(ic.index_column_id, 0)
        ) AS [Sequence],
        CASE WHEN ic.is_included_column = 1 THEN N'Include' ELSE N'Key' END AS [Role],
        CASE
            WHEN ic.is_included_column = 1 THEN N'ASC'
            WHEN ic.is_descending_key = 1 THEN N'DESC'
            ELSE N'ASC'
        END AS [SortDirection]
    FROM sys.indexes i
    INNER JOIN sys.tables t ON t.object_id = i.object_id
    INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
    INNER JOIN [${flyway:defaultSchema}].[Entity] e
        ON LOWER(e.[SchemaName]) = LOWER(s.name)
       AND LOWER(e.[BaseTable]) = LOWER(t.name)
       AND COALESCE(e.[VirtualEntity], 0) = 0
    INNER JOIN [${flyway:defaultSchema}].[EntityIndex] ei
        ON ei.[EntityID] = e.[ID]
       AND ei.[Name] = i.name
    INNER JOIN sys.index_columns ic
        ON ic.object_id = i.object_id
       AND ic.index_id = i.index_id
    INNER JOIN sys.columns c
        ON c.object_id = ic.object_id
       AND c.column_id = ic.column_id
    INNER JOIN [${flyway:defaultSchema}].[EntityField] ef
        ON ef.[EntityID] = e.[ID]
       AND LOWER(ef.[Name]) = LOWER(c.name)
    WHERE i.type > 0
      AND i.is_hypothetical = 0
      AND i.is_disabled = 0
) sub
WHERE NOT EXISTS (
    SELECT 1
    FROM [${flyway:defaultSchema}].[EntityIndexField] existing
    WHERE existing.[EntityIndexID] = sub.[EntityIndexID]
      AND existing.[Sequence] = sub.[Sequence]
);
GO
