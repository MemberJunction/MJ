-- Add ViewTypeID and DisplayState columns to Query so Saved Queries share the same
-- canonical display metadata model as User Views (IDisplayConfiguration + ViewType FK).
--
-- Semantics:
--   * ViewTypeID (nullable FK -> ViewType.ID): default/active ViewType for displaying
--     query results (Grid, Cards, Timeline, Gantt, Map, Chart, Pivot, Graph, Hierarchy, ...).
--     NULL means the system default (Grid).
--   * DisplayState (nullable NVARCHAR(MAX) JSON): canonical IDisplayConfiguration storing
--     universalSettings, enabledViewTypeIds, and per-view-type viewTypeConfigs[] payloads
--     matching UserView.DisplayState 1:1. Query.Configuration remains untouched for
--     AI/semantic/execution policies.
--
-- Hand-written DDL + extended properties below. CodeGen-generated metadata (EntityField rows,
-- base view, CRUD stored procedures, FK index, permission grants) is appended after the blank
-- separator.

ALTER TABLE ${flyway:defaultSchema}.[Query]
ADD [ViewTypeID] UNIQUEIDENTIFIER NULL,
    [DisplayState] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    CONSTRAINT [FK_Query_ViewType] FOREIGN KEY ([ViewTypeID])
        REFERENCES ${flyway:defaultSchema}.[ViewType]([ID]);

-- ── Query extended properties ──

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Foreign key to the query''s default / active ViewType (Grid, Cards, Timeline, Gantt, Map, Cluster, Tag Cloud, Graph, Hierarchy, ...). Mirrors UserView.ViewTypeID. NULL means the system default (Grid). The set of enabled view types and each type''s configuration live in the DisplayState JSON column.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'Query',
    @level2type = N'COLUMN', @level2name = N'ViewTypeID';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'JSON configuration storing canonical display settings (universalSettings, enabledViewTypeIds, and per-view-type viewTypeConfigs[]) for rendering query results across all ViewTypes. Mirrors UserView.DisplayState 1:1. Query.Configuration remains dedicated to AI, semantic, and execution policies.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'Query',
    @level2type = N'COLUMN', @level2name = N'DisplayState';
























































/* =====================================================================================
 * GENERATED CODE — DO NOT EDIT BELOW THIS LINE
 * =====================================================================================
 * Everything below was emitted by MemberJunction CodeGen against MJ_S2_SQL for the
 * columns added above (Query.ViewTypeID, Query.DisplayState, plus virtual Query.ViewType):
 *   - EntityField inserts (with apply-time MAX(Sequence)+1 expressions; base columns before virtual)
 *   - EntityRelationship insert (MJ: View Types -> MJ: Queries via ViewTypeID)
 *   - RelatedEntityNameFieldMap update for Query.ViewTypeID
 *   - Foreign-key index IDX_AUTO_MJ_FKEY_Query_ViewTypeID and EntityIndex/EntityIndexField sync
 *   - Regenerated vwQueries, spCreateQuery, spUpdateQuery, spDeleteQuery and permissions
 *   - Unrelated fresh-install regenerations excluded deliberately.
 * If the hand-written DDL above changes, re-run CodeGen and replace this entire section.
 * ===================================================================================== */

/* SQL text to insert 2 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '22bdb806-5613-4274-b91c-abdbf0864abd' OR (EntityID = '1B248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'ViewTypeID')) BEGIN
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
            '22bdb806-5613-4274-b91c-abdbf0864abd',
            '1B248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: Queries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1B248F34-2837-EF11-86D4-6045BDEE16E6'),
            'ViewTypeID',
            'View Type ID',
            'Foreign key to the query''s default / active ViewType (Grid, Cards, Timeline, Gantt, Map, Cluster, Tag Cloud, Graph, Hierarchy, ...). Mirrors UserView.ViewTypeID. NULL means the system default (Grid). The set of enabled view types and each type''s configuration live in the DisplayState JSON column.',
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
            'E29013E4-93D3-4001-921C-DC1F745F8DD5',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fb170b4d-2dbf-4c98-ab7b-61c9fba94fa9' OR (EntityID = '1B248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'DisplayState')) BEGIN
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
            'fb170b4d-2dbf-4c98-ab7b-61c9fba94fa9',
            '1B248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: Queries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1B248F34-2837-EF11-86D4-6045BDEE16E6'),
            'DisplayState',
            'Display State',
            'JSON configuration storing canonical display settings (universalSettings, enabledViewTypeIds, and per-view-type viewTypeConfigs[]) for rendering query results across all ViewTypes. Mirrors UserView.DisplayState 1:1. Query.Configuration remains dedicated to AI, semantic, and execution policies.',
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

/* SQL text to insert 1 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '67e40120-55a4-4dde-a097-6ef55522ff6a' OR (EntityID = '1B248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'ViewType')) BEGIN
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
            '67e40120-55a4-4dde-a097-6ef55522ff6a',
            '1B248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: Queries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1B248F34-2837-EF11-86D4-6045BDEE16E6'),
            'ViewType',
            'View Type',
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

/* Create Entity Relationship: MJ: View Types -> MJ: Queries (One To Many via ViewTypeID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '0eb04347-8025-4e70-b50b-22715c5f05d2' OR ([EntityID] = 'E29013E4-93D3-4001-921C-DC1F745F8DD5' AND [RelatedEntityID] = '1B248F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityJoinField] = 'ViewTypeID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('0eb04347-8025-4e70-b50b-22715c5f05d2', 'E29013E4-93D3-4001-921C-DC1F745F8DD5', '1B248F34-2837-EF11-86D4-6045BDEE16E6', 'ViewTypeID', 'One To Many', 1, 1, 2, GETUTCDATE(), GETUTCDATE())
   END;

/* SQL text to update entity field related entity name field map for entity field ID 22BDB806-5613-4274-B91C-ABDBF0864ABD */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='22BDB806-5613-4274-B91C-ABDBF0864ABD', @RelatedEntityNameFieldMap='ViewType';

-- Index for foreign key ViewTypeID in table Query
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Query_ViewTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Query]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Query]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ViewTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Query_ViewTypeID ON [${flyway:defaultSchema}].[Query] ([ViewTypeID]);

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'e532dccf-1435-479f-8240-bde0006154be', '1B248F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_AUTO_MJ_FKEY_Query_ViewTypeID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '1B248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_Query_ViewTypeID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bb607e93-6071-4680-becb-d256b47bd233', ei.[ID], '22BDB806-5613-4274-B91C-ABDBF0864ABD', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1B248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_Query_ViewTypeID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

/* Base View SQL for MJ: Queries */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Queries
-- Item: vwQueries
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Queries
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  Query
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwQueries]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwQueries];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwQueries]
AS
SELECT
    q.*,
    MJQueryCategory_CategoryID.[Name] AS [Category],
    MJAIModel_EmbeddingModelID.[Name] AS [EmbeddingModel],
    MJSQLDialect_SQLDialectID.[Name] AS [SQLDialect],
    MJExternalDataSource_ExternalDataSourceID.[Name] AS [ExternalDataSource],
    MJUser_ApprovedByUserID.[Name] AS [ApprovedByUser],
    MJUser_OwnerUserID.[Name] AS [OwnerUser],
    MJViewType_ViewTypeID.[Name] AS [ViewType]
FROM
    [${flyway:defaultSchema}].[Query] AS q
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[QueryCategory] AS MJQueryCategory_CategoryID
  ON
    [q].[CategoryID] = MJQueryCategory_CategoryID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIModel] AS MJAIModel_EmbeddingModelID
  ON
    [q].[EmbeddingModelID] = MJAIModel_EmbeddingModelID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[SQLDialect] AS MJSQLDialect_SQLDialectID
  ON
    [q].[SQLDialectID] = MJSQLDialect_SQLDialectID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ExternalDataSource] AS MJExternalDataSource_ExternalDataSourceID
  ON
    [q].[ExternalDataSourceID] = MJExternalDataSource_ExternalDataSourceID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_ApprovedByUserID
  ON
    [q].[ApprovedByUserID] = MJUser_ApprovedByUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OwnerUserID
  ON
    [q].[OwnerUserID] = MJUser_OwnerUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ViewType] AS MJViewType_ViewTypeID
  ON
    [q].[ViewTypeID] = MJViewType_ViewTypeID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwQueries] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwQueries] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwQueries] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwQueries] TO [cdp_Developer], [cdp_UI], [cdp_Integration];

/* Base View Permissions SQL for MJ: Queries */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Queries
-- Item: Permissions for vwQueries
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwQueries] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwQueries] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwQueries] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwQueries] TO [cdp_Developer], [cdp_UI], [cdp_Integration];

/* spCreate SQL for MJ: Queries */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Queries
-- Item: spCreateQuery
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR Query
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateQuery]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateQuery];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateQuery]
    @ID uniqueidentifier = NULL,
    @Name nvarchar(255),
    @CategoryID_Clear bit = 0,
    @CategoryID uniqueidentifier = NULL,
    @UserQuestion_Clear bit = 0,
    @UserQuestion nvarchar(MAX) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @SQL_Clear bit = 0,
    @SQL nvarchar(MAX) = NULL,
    @TechnicalDescription_Clear bit = 0,
    @TechnicalDescription nvarchar(MAX) = NULL,
    @OriginalSQL_Clear bit = 0,
    @OriginalSQL nvarchar(MAX) = NULL,
    @Feedback_Clear bit = 0,
    @Feedback nvarchar(MAX) = NULL,
    @Status nvarchar(15) = NULL,
    @QualityRank_Clear bit = 0,
    @QualityRank int = NULL,
    @ExecutionCostRank_Clear bit = 0,
    @ExecutionCostRank int = NULL,
    @UsesTemplate_Clear bit = 0,
    @UsesTemplate bit = NULL,
    @AuditQueryRuns bit = NULL,
    @CacheEnabled bit = NULL,
    @CacheTTLMinutes_Clear bit = 0,
    @CacheTTLMinutes int = NULL,
    @CacheMaxSize_Clear bit = 0,
    @CacheMaxSize int = NULL,
    @EmbeddingVector_Clear bit = 0,
    @EmbeddingVector nvarchar(MAX) = NULL,
    @EmbeddingModelID_Clear bit = 0,
    @EmbeddingModelID uniqueidentifier = NULL,
    @CacheValidationSQL_Clear bit = 0,
    @CacheValidationSQL nvarchar(MAX) = NULL,
    @SQLDialectID uniqueidentifier = NULL,
    @Reusable bit = NULL,
    @ExternalDataSourceID_Clear bit = 0,
    @ExternalDataSourceID uniqueidentifier = NULL,
    @IsMaterialized bit = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @EmbeddingVectorBinary_Clear bit = 0,
    @EmbeddingVectorBinary varbinary(MAX) = NULL,
    @ApprovalComments_Clear bit = 0,
    @ApprovalComments nvarchar(MAX) = NULL,
    @ApprovedByUserID_Clear bit = 0,
    @ApprovedByUserID uniqueidentifier = NULL,
    @ApprovedAt_Clear bit = 0,
    @ApprovedAt datetimeoffset = NULL,
    @ApprovedFingerprint_Clear bit = 0,
    @ApprovedFingerprint nvarchar(100) = NULL,
    @ExtractedSQLHash_Clear bit = 0,
    @ExtractedSQLHash nvarchar(64) = NULL,
    @ExtractionStatus_Clear bit = 0,
    @ExtractionStatus nvarchar(20) = NULL,
    @ExtractionMessage_Clear bit = 0,
    @ExtractionMessage nvarchar(MAX) = NULL,
    @DefinitionFingerprint_Clear bit = 0,
    @DefinitionFingerprint nvarchar(100) = NULL,
    @OwnerUserID uniqueidentifier = NULL,
    @ViewTypeID_Clear bit = 0,
    @ViewTypeID uniqueidentifier = NULL,
    @DisplayState_Clear bit = 0,
    @DisplayState nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[Query]
            (
                [ID],
                [Name],
                [CategoryID],
                [UserQuestion],
                [Description],
                [SQL],
                [TechnicalDescription],
                [OriginalSQL],
                [Feedback],
                [Status],
                [QualityRank],
                [ExecutionCostRank],
                [UsesTemplate],
                [AuditQueryRuns],
                [CacheEnabled],
                [CacheTTLMinutes],
                [CacheMaxSize],
                [EmbeddingVector],
                [EmbeddingModelID],
                [CacheValidationSQL],
                [SQLDialectID],
                [Reusable],
                [ExternalDataSourceID],
                [IsMaterialized],
                [Configuration],
                [EmbeddingVectorBinary],
                [ApprovalComments],
                [ApprovedByUserID],
                [ApprovedAt],
                [ApprovedFingerprint],
                [ExtractedSQLHash],
                [ExtractionStatus],
                [ExtractionMessage],
                [DefinitionFingerprint],
                [OwnerUserID],
                [ViewTypeID],
                [DisplayState]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Name,
                CASE WHEN @CategoryID_Clear = 1 THEN NULL ELSE ISNULL(@CategoryID, NULL) END,
                CASE WHEN @UserQuestion_Clear = 1 THEN NULL ELSE ISNULL(@UserQuestion, NULL) END,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @SQL_Clear = 1 THEN NULL ELSE ISNULL(@SQL, NULL) END,
                CASE WHEN @TechnicalDescription_Clear = 1 THEN NULL ELSE ISNULL(@TechnicalDescription, NULL) END,
                CASE WHEN @OriginalSQL_Clear = 1 THEN NULL ELSE ISNULL(@OriginalSQL, NULL) END,
                CASE WHEN @Feedback_Clear = 1 THEN NULL ELSE ISNULL(@Feedback, NULL) END,
                ISNULL(@Status, 'Pending'),
                CASE WHEN @QualityRank_Clear = 1 THEN NULL ELSE ISNULL(@QualityRank, 0) END,
                CASE WHEN @ExecutionCostRank_Clear = 1 THEN NULL ELSE ISNULL(@ExecutionCostRank, NULL) END,
                CASE WHEN @UsesTemplate_Clear = 1 THEN NULL ELSE ISNULL(@UsesTemplate, 0) END,
                ISNULL(@AuditQueryRuns, 0),
                ISNULL(@CacheEnabled, 0),
                CASE WHEN @CacheTTLMinutes_Clear = 1 THEN NULL ELSE ISNULL(@CacheTTLMinutes, NULL) END,
                CASE WHEN @CacheMaxSize_Clear = 1 THEN NULL ELSE ISNULL(@CacheMaxSize, NULL) END,
                CASE WHEN @EmbeddingVector_Clear = 1 THEN NULL ELSE ISNULL(@EmbeddingVector, NULL) END,
                CASE WHEN @EmbeddingModelID_Clear = 1 THEN NULL ELSE ISNULL(@EmbeddingModelID, NULL) END,
                CASE WHEN @CacheValidationSQL_Clear = 1 THEN NULL ELSE ISNULL(@CacheValidationSQL, NULL) END,
                CASE WHEN @SQLDialectID = '00000000-0000-0000-0000-000000000000' THEN '1F203987-A37B-4BC1-85B3-BA50DC33C3E0' ELSE ISNULL(@SQLDialectID, '1F203987-A37B-4BC1-85B3-BA50DC33C3E0') END,
                ISNULL(@Reusable, 0),
                CASE WHEN @ExternalDataSourceID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalDataSourceID, NULL) END,
                ISNULL(@IsMaterialized, 0),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @EmbeddingVectorBinary_Clear = 1 THEN NULL ELSE ISNULL(@EmbeddingVectorBinary, NULL) END,
                CASE WHEN @ApprovalComments_Clear = 1 THEN NULL ELSE ISNULL(@ApprovalComments, NULL) END,
                CASE WHEN @ApprovedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@ApprovedByUserID, NULL) END,
                CASE WHEN @ApprovedAt_Clear = 1 THEN NULL ELSE ISNULL(@ApprovedAt, NULL) END,
                CASE WHEN @ApprovedFingerprint_Clear = 1 THEN NULL ELSE ISNULL(@ApprovedFingerprint, NULL) END,
                CASE WHEN @ExtractedSQLHash_Clear = 1 THEN NULL ELSE ISNULL(@ExtractedSQLHash, NULL) END,
                CASE WHEN @ExtractionStatus_Clear = 1 THEN NULL ELSE ISNULL(@ExtractionStatus, NULL) END,
                CASE WHEN @ExtractionMessage_Clear = 1 THEN NULL ELSE ISNULL(@ExtractionMessage, NULL) END,
                CASE WHEN @DefinitionFingerprint_Clear = 1 THEN NULL ELSE ISNULL(@DefinitionFingerprint, NULL) END,
                CASE WHEN @OwnerUserID = '00000000-0000-0000-0000-000000000000' THEN 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E' ELSE ISNULL(@OwnerUserID, 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E') END,
                CASE WHEN @ViewTypeID_Clear = 1 THEN NULL ELSE ISNULL(@ViewTypeID, NULL) END,
                CASE WHEN @DisplayState_Clear = 1 THEN NULL ELSE ISNULL(@DisplayState, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[Query]
            (
                [Name],
                [CategoryID],
                [UserQuestion],
                [Description],
                [SQL],
                [TechnicalDescription],
                [OriginalSQL],
                [Feedback],
                [Status],
                [QualityRank],
                [ExecutionCostRank],
                [UsesTemplate],
                [AuditQueryRuns],
                [CacheEnabled],
                [CacheTTLMinutes],
                [CacheMaxSize],
                [EmbeddingVector],
                [EmbeddingModelID],
                [CacheValidationSQL],
                [SQLDialectID],
                [Reusable],
                [ExternalDataSourceID],
                [IsMaterialized],
                [Configuration],
                [EmbeddingVectorBinary],
                [ApprovalComments],
                [ApprovedByUserID],
                [ApprovedAt],
                [ApprovedFingerprint],
                [ExtractedSQLHash],
                [ExtractionStatus],
                [ExtractionMessage],
                [DefinitionFingerprint],
                [OwnerUserID],
                [ViewTypeID],
                [DisplayState]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Name,
                CASE WHEN @CategoryID_Clear = 1 THEN NULL ELSE ISNULL(@CategoryID, NULL) END,
                CASE WHEN @UserQuestion_Clear = 1 THEN NULL ELSE ISNULL(@UserQuestion, NULL) END,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @SQL_Clear = 1 THEN NULL ELSE ISNULL(@SQL, NULL) END,
                CASE WHEN @TechnicalDescription_Clear = 1 THEN NULL ELSE ISNULL(@TechnicalDescription, NULL) END,
                CASE WHEN @OriginalSQL_Clear = 1 THEN NULL ELSE ISNULL(@OriginalSQL, NULL) END,
                CASE WHEN @Feedback_Clear = 1 THEN NULL ELSE ISNULL(@Feedback, NULL) END,
                ISNULL(@Status, 'Pending'),
                CASE WHEN @QualityRank_Clear = 1 THEN NULL ELSE ISNULL(@QualityRank, 0) END,
                CASE WHEN @ExecutionCostRank_Clear = 1 THEN NULL ELSE ISNULL(@ExecutionCostRank, NULL) END,
                CASE WHEN @UsesTemplate_Clear = 1 THEN NULL ELSE ISNULL(@UsesTemplate, 0) END,
                ISNULL(@AuditQueryRuns, 0),
                ISNULL(@CacheEnabled, 0),
                CASE WHEN @CacheTTLMinutes_Clear = 1 THEN NULL ELSE ISNULL(@CacheTTLMinutes, NULL) END,
                CASE WHEN @CacheMaxSize_Clear = 1 THEN NULL ELSE ISNULL(@CacheMaxSize, NULL) END,
                CASE WHEN @EmbeddingVector_Clear = 1 THEN NULL ELSE ISNULL(@EmbeddingVector, NULL) END,
                CASE WHEN @EmbeddingModelID_Clear = 1 THEN NULL ELSE ISNULL(@EmbeddingModelID, NULL) END,
                CASE WHEN @CacheValidationSQL_Clear = 1 THEN NULL ELSE ISNULL(@CacheValidationSQL, NULL) END,
                CASE WHEN @SQLDialectID = '00000000-0000-0000-0000-000000000000' THEN '1F203987-A37B-4BC1-85B3-BA50DC33C3E0' ELSE ISNULL(@SQLDialectID, '1F203987-A37B-4BC1-85B3-BA50DC33C3E0') END,
                ISNULL(@Reusable, 0),
                CASE WHEN @ExternalDataSourceID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalDataSourceID, NULL) END,
                ISNULL(@IsMaterialized, 0),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @EmbeddingVectorBinary_Clear = 1 THEN NULL ELSE ISNULL(@EmbeddingVectorBinary, NULL) END,
                CASE WHEN @ApprovalComments_Clear = 1 THEN NULL ELSE ISNULL(@ApprovalComments, NULL) END,
                CASE WHEN @ApprovedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@ApprovedByUserID, NULL) END,
                CASE WHEN @ApprovedAt_Clear = 1 THEN NULL ELSE ISNULL(@ApprovedAt, NULL) END,
                CASE WHEN @ApprovedFingerprint_Clear = 1 THEN NULL ELSE ISNULL(@ApprovedFingerprint, NULL) END,
                CASE WHEN @ExtractedSQLHash_Clear = 1 THEN NULL ELSE ISNULL(@ExtractedSQLHash, NULL) END,
                CASE WHEN @ExtractionStatus_Clear = 1 THEN NULL ELSE ISNULL(@ExtractionStatus, NULL) END,
                CASE WHEN @ExtractionMessage_Clear = 1 THEN NULL ELSE ISNULL(@ExtractionMessage, NULL) END,
                CASE WHEN @DefinitionFingerprint_Clear = 1 THEN NULL ELSE ISNULL(@DefinitionFingerprint, NULL) END,
                CASE WHEN @OwnerUserID = '00000000-0000-0000-0000-000000000000' THEN 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E' ELSE ISNULL(@OwnerUserID, 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E') END,
                CASE WHEN @ViewTypeID_Clear = 1 THEN NULL ELSE ISNULL(@ViewTypeID, NULL) END,
                CASE WHEN @DisplayState_Clear = 1 THEN NULL ELSE ISNULL(@DisplayState, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwQueries] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateQuery] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateQuery] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateQuery] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateQuery] TO [cdp_Developer], [cdp_UI], [cdp_Integration];

/* spCreate Permissions for MJ: Queries */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateQuery] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateQuery] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateQuery] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateQuery] TO [cdp_Developer], [cdp_UI], [cdp_Integration];

/* spUpdate SQL for MJ: Queries */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Queries
-- Item: spUpdateQuery
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR Query
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateQuery]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateQuery];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateQuery]
    @ID uniqueidentifier,
    @Name nvarchar(255) = NULL,
    @CategoryID_Clear bit = 0,
    @CategoryID uniqueidentifier = NULL,
    @UserQuestion_Clear bit = 0,
    @UserQuestion nvarchar(MAX) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @SQL_Clear bit = 0,
    @SQL nvarchar(MAX) = NULL,
    @TechnicalDescription_Clear bit = 0,
    @TechnicalDescription nvarchar(MAX) = NULL,
    @OriginalSQL_Clear bit = 0,
    @OriginalSQL nvarchar(MAX) = NULL,
    @Feedback_Clear bit = 0,
    @Feedback nvarchar(MAX) = NULL,
    @Status nvarchar(15) = NULL,
    @QualityRank_Clear bit = 0,
    @QualityRank int = NULL,
    @ExecutionCostRank_Clear bit = 0,
    @ExecutionCostRank int = NULL,
    @UsesTemplate_Clear bit = 0,
    @UsesTemplate bit = NULL,
    @AuditQueryRuns bit = NULL,
    @CacheEnabled bit = NULL,
    @CacheTTLMinutes_Clear bit = 0,
    @CacheTTLMinutes int = NULL,
    @CacheMaxSize_Clear bit = 0,
    @CacheMaxSize int = NULL,
    @EmbeddingVector_Clear bit = 0,
    @EmbeddingVector nvarchar(MAX) = NULL,
    @EmbeddingModelID_Clear bit = 0,
    @EmbeddingModelID uniqueidentifier = NULL,
    @CacheValidationSQL_Clear bit = 0,
    @CacheValidationSQL nvarchar(MAX) = NULL,
    @SQLDialectID uniqueidentifier = NULL,
    @Reusable bit = NULL,
    @ExternalDataSourceID_Clear bit = 0,
    @ExternalDataSourceID uniqueidentifier = NULL,
    @IsMaterialized bit = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @EmbeddingVectorBinary_Clear bit = 0,
    @EmbeddingVectorBinary varbinary(MAX) = NULL,
    @ApprovalComments_Clear bit = 0,
    @ApprovalComments nvarchar(MAX) = NULL,
    @ApprovedByUserID_Clear bit = 0,
    @ApprovedByUserID uniqueidentifier = NULL,
    @ApprovedAt_Clear bit = 0,
    @ApprovedAt datetimeoffset = NULL,
    @ApprovedFingerprint_Clear bit = 0,
    @ApprovedFingerprint nvarchar(100) = NULL,
    @ExtractedSQLHash_Clear bit = 0,
    @ExtractedSQLHash nvarchar(64) = NULL,
    @ExtractionStatus_Clear bit = 0,
    @ExtractionStatus nvarchar(20) = NULL,
    @ExtractionMessage_Clear bit = 0,
    @ExtractionMessage nvarchar(MAX) = NULL,
    @DefinitionFingerprint_Clear bit = 0,
    @DefinitionFingerprint nvarchar(100) = NULL,
    @OwnerUserID uniqueidentifier = NULL,
    @ViewTypeID_Clear bit = 0,
    @ViewTypeID uniqueidentifier = NULL,
    @DisplayState_Clear bit = 0,
    @DisplayState nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[Query]
    SET
        [Name] = ISNULL(@Name, [Name]),
        [CategoryID] = CASE WHEN @CategoryID_Clear = 1 THEN NULL ELSE ISNULL(@CategoryID, [CategoryID]) END,
        [UserQuestion] = CASE WHEN @UserQuestion_Clear = 1 THEN NULL ELSE ISNULL(@UserQuestion, [UserQuestion]) END,
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [SQL] = CASE WHEN @SQL_Clear = 1 THEN NULL ELSE ISNULL(@SQL, [SQL]) END,
        [TechnicalDescription] = CASE WHEN @TechnicalDescription_Clear = 1 THEN NULL ELSE ISNULL(@TechnicalDescription, [TechnicalDescription]) END,
        [OriginalSQL] = CASE WHEN @OriginalSQL_Clear = 1 THEN NULL ELSE ISNULL(@OriginalSQL, [OriginalSQL]) END,
        [Feedback] = CASE WHEN @Feedback_Clear = 1 THEN NULL ELSE ISNULL(@Feedback, [Feedback]) END,
        [Status] = ISNULL(@Status, [Status]),
        [QualityRank] = CASE WHEN @QualityRank_Clear = 1 THEN NULL ELSE ISNULL(@QualityRank, [QualityRank]) END,
        [ExecutionCostRank] = CASE WHEN @ExecutionCostRank_Clear = 1 THEN NULL ELSE ISNULL(@ExecutionCostRank, [ExecutionCostRank]) END,
        [UsesTemplate] = CASE WHEN @UsesTemplate_Clear = 1 THEN NULL ELSE ISNULL(@UsesTemplate, [UsesTemplate]) END,
        [AuditQueryRuns] = ISNULL(@AuditQueryRuns, [AuditQueryRuns]),
        [CacheEnabled] = ISNULL(@CacheEnabled, [CacheEnabled]),
        [CacheTTLMinutes] = CASE WHEN @CacheTTLMinutes_Clear = 1 THEN NULL ELSE ISNULL(@CacheTTLMinutes, [CacheTTLMinutes]) END,
        [CacheMaxSize] = CASE WHEN @CacheMaxSize_Clear = 1 THEN NULL ELSE ISNULL(@CacheMaxSize, [CacheMaxSize]) END,
        [EmbeddingVector] = CASE WHEN @EmbeddingVector_Clear = 1 THEN NULL ELSE ISNULL(@EmbeddingVector, [EmbeddingVector]) END,
        [EmbeddingModelID] = CASE WHEN @EmbeddingModelID_Clear = 1 THEN NULL ELSE ISNULL(@EmbeddingModelID, [EmbeddingModelID]) END,
        [CacheValidationSQL] = CASE WHEN @CacheValidationSQL_Clear = 1 THEN NULL ELSE ISNULL(@CacheValidationSQL, [CacheValidationSQL]) END,
        [SQLDialectID] = ISNULL(@SQLDialectID, [SQLDialectID]),
        [Reusable] = ISNULL(@Reusable, [Reusable]),
        [ExternalDataSourceID] = CASE WHEN @ExternalDataSourceID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalDataSourceID, [ExternalDataSourceID]) END,
        [IsMaterialized] = ISNULL(@IsMaterialized, [IsMaterialized]),
        [Configuration] = CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, [Configuration]) END,
        [EmbeddingVectorBinary] = CASE WHEN @EmbeddingVectorBinary_Clear = 1 THEN NULL ELSE ISNULL(@EmbeddingVectorBinary, [EmbeddingVectorBinary]) END,
        [ApprovalComments] = CASE WHEN @ApprovalComments_Clear = 1 THEN NULL ELSE ISNULL(@ApprovalComments, [ApprovalComments]) END,
        [ApprovedByUserID] = CASE WHEN @ApprovedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@ApprovedByUserID, [ApprovedByUserID]) END,
        [ApprovedAt] = CASE WHEN @ApprovedAt_Clear = 1 THEN NULL ELSE ISNULL(@ApprovedAt, [ApprovedAt]) END,
        [ApprovedFingerprint] = CASE WHEN @ApprovedFingerprint_Clear = 1 THEN NULL ELSE ISNULL(@ApprovedFingerprint, [ApprovedFingerprint]) END,
        [ExtractedSQLHash] = CASE WHEN @ExtractedSQLHash_Clear = 1 THEN NULL ELSE ISNULL(@ExtractedSQLHash, [ExtractedSQLHash]) END,
        [ExtractionStatus] = CASE WHEN @ExtractionStatus_Clear = 1 THEN NULL ELSE ISNULL(@ExtractionStatus, [ExtractionStatus]) END,
        [ExtractionMessage] = CASE WHEN @ExtractionMessage_Clear = 1 THEN NULL ELSE ISNULL(@ExtractionMessage, [ExtractionMessage]) END,
        [DefinitionFingerprint] = CASE WHEN @DefinitionFingerprint_Clear = 1 THEN NULL ELSE ISNULL(@DefinitionFingerprint, [DefinitionFingerprint]) END,
        [OwnerUserID] = ISNULL(@OwnerUserID, [OwnerUserID]),
        [ViewTypeID] = CASE WHEN @ViewTypeID_Clear = 1 THEN NULL ELSE ISNULL(@ViewTypeID, [ViewTypeID]) END,
        [DisplayState] = CASE WHEN @DisplayState_Clear = 1 THEN NULL ELSE ISNULL(@DisplayState, [DisplayState]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwQueries] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwQueries]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateQuery] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateQuery] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateQuery] TO [cdp_Developer], [cdp_UI], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Query table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateQuery]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateQuery];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateQuery
ON [${flyway:defaultSchema}].[Query]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[Query]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[Query] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Queries */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateQuery] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateQuery] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateQuery] TO [cdp_Developer], [cdp_UI], [cdp_Integration];

/* spDelete SQL for MJ: Queries */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Queries
-- Item: spDeleteQuery
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR Query
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteQuery]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteQuery];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteQuery]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    -- Cascade update on DataContextItem using cursor to call spUpdateDataContextItem
    DECLARE @MJDataContextItems_QueryIDID uniqueidentifier
    DECLARE @MJDataContextItems_QueryID_DataContextID uniqueidentifier
    DECLARE @MJDataContextItems_QueryID_Type nvarchar(50)
    DECLARE @MJDataContextItems_QueryID_ViewID uniqueidentifier
    DECLARE @MJDataContextItems_QueryID_QueryID uniqueidentifier
    DECLARE @MJDataContextItems_QueryID_EntityID uniqueidentifier
    DECLARE @MJDataContextItems_QueryID_RecordID nvarchar(450)
    DECLARE @MJDataContextItems_QueryID_SQL nvarchar(MAX)
    DECLARE @MJDataContextItems_QueryID_DataJSON nvarchar(MAX)
    DECLARE @MJDataContextItems_QueryID_LastRefreshedAt datetimeoffset
    DECLARE @MJDataContextItems_QueryID_Description nvarchar(MAX)
    DECLARE @MJDataContextItems_QueryID_CodeName nvarchar(255)
    DECLARE cascade_update_MJDataContextItems_QueryID_cursor CURSOR FOR
        SELECT [ID], [DataContextID], [Type], [ViewID], [QueryID], [EntityID], [RecordID], [SQL], [DataJSON], [LastRefreshedAt], [Description], [CodeName]
        FROM [${flyway:defaultSchema}].[DataContextItem]
        WHERE [QueryID] = @ID

    OPEN cascade_update_MJDataContextItems_QueryID_cursor
    FETCH NEXT FROM cascade_update_MJDataContextItems_QueryID_cursor INTO @MJDataContextItems_QueryIDID, @MJDataContextItems_QueryID_DataContextID, @MJDataContextItems_QueryID_Type, @MJDataContextItems_QueryID_ViewID, @MJDataContextItems_QueryID_QueryID, @MJDataContextItems_QueryID_EntityID, @MJDataContextItems_QueryID_RecordID, @MJDataContextItems_QueryID_SQL, @MJDataContextItems_QueryID_DataJSON, @MJDataContextItems_QueryID_LastRefreshedAt, @MJDataContextItems_QueryID_Description, @MJDataContextItems_QueryID_CodeName

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJDataContextItems_QueryID_QueryID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateDataContextItem] @ID = @MJDataContextItems_QueryIDID, @DataContextID = @MJDataContextItems_QueryID_DataContextID, @Type = @MJDataContextItems_QueryID_Type, @ViewID = @MJDataContextItems_QueryID_ViewID, @QueryID_Clear = 1, @QueryID = @MJDataContextItems_QueryID_QueryID, @EntityID = @MJDataContextItems_QueryID_EntityID, @RecordID = @MJDataContextItems_QueryID_RecordID, @SQL = @MJDataContextItems_QueryID_SQL, @DataJSON = @MJDataContextItems_QueryID_DataJSON, @LastRefreshedAt = @MJDataContextItems_QueryID_LastRefreshedAt, @Description = @MJDataContextItems_QueryID_Description, @CodeName = @MJDataContextItems_QueryID_CodeName

        FETCH NEXT FROM cascade_update_MJDataContextItems_QueryID_cursor INTO @MJDataContextItems_QueryIDID, @MJDataContextItems_QueryID_DataContextID, @MJDataContextItems_QueryID_Type, @MJDataContextItems_QueryID_ViewID, @MJDataContextItems_QueryID_QueryID, @MJDataContextItems_QueryID_EntityID, @MJDataContextItems_QueryID_RecordID, @MJDataContextItems_QueryID_SQL, @MJDataContextItems_QueryID_DataJSON, @MJDataContextItems_QueryID_LastRefreshedAt, @MJDataContextItems_QueryID_Description, @MJDataContextItems_QueryID_CodeName
    END

    CLOSE cascade_update_MJDataContextItems_QueryID_cursor
    DEALLOCATE cascade_update_MJDataContextItems_QueryID_cursor
    
    -- WARNING: GraphMetricTriggerEvent has nullable FK to Query but doesn't allow update API - cascade operation will fail
    -- This will cause the delete operation to fail due to referential integrity
    
    -- Cascade update on GraphMetricTrigger using cursor to call spUpdateGraphMetricTrigger
    DECLARE @MJGraphMetricTriggers_QueryIDID uniqueidentifier
    DECLARE @MJGraphMetricTriggers_QueryID_GraphID uniqueidentifier
    DECLARE @MJGraphMetricTriggers_QueryID_GraphConceptID uniqueidentifier
    DECLARE @MJGraphMetricTriggers_QueryID_QueryID uniqueidentifier
    DECLARE @MJGraphMetricTriggers_QueryID_RunAsUserID uniqueidentifier
    DECLARE @MJGraphMetricTriggers_QueryID_Name nvarchar(255)
    DECLARE @MJGraphMetricTriggers_QueryID_Description nvarchar(MAX)
    DECLARE @MJGraphMetricTriggers_QueryID_ValueFieldName nvarchar(255)
    DECLARE @MJGraphMetricTriggers_QueryID_ComparisonOperator nvarchar(30)
    DECLARE @MJGraphMetricTriggers_QueryID_ThresholdValue decimal(28, 6)
    DECLARE @MJGraphMetricTriggers_QueryID_UpperThresholdValue decimal(28, 6)
    DECLARE @MJGraphMetricTriggers_QueryID_Severity nvarchar(20)
    DECLARE @MJGraphMetricTriggers_QueryID_CooldownMinutes int
    DECLARE @MJGraphMetricTriggers_QueryID_IsActive bit
    DECLARE @MJGraphMetricTriggers_QueryID_ActionID uniqueidentifier
    DECLARE @MJGraphMetricTriggers_QueryID_NotifyUserID uniqueidentifier
    DECLARE @MJGraphMetricTriggers_QueryID_NotifyRoleID uniqueidentifier
    DECLARE @MJGraphMetricTriggers_QueryID_QueryParameters nvarchar(MAX)
    DECLARE cascade_update_MJGraphMetricTriggers_QueryID_cursor CURSOR FOR
        SELECT [ID], [GraphID], [GraphConceptID], [QueryID], [RunAsUserID], [Name], [Description], [ValueFieldName], [ComparisonOperator], [ThresholdValue], [UpperThresholdValue], [Severity], [CooldownMinutes], [IsActive], [ActionID], [NotifyUserID], [NotifyRoleID], [QueryParameters]
        FROM [${flyway:defaultSchema}].[GraphMetricTrigger]
        WHERE [QueryID] = @ID

    OPEN cascade_update_MJGraphMetricTriggers_QueryID_cursor
    FETCH NEXT FROM cascade_update_MJGraphMetricTriggers_QueryID_cursor INTO @MJGraphMetricTriggers_QueryIDID, @MJGraphMetricTriggers_QueryID_GraphID, @MJGraphMetricTriggers_QueryID_GraphConceptID, @MJGraphMetricTriggers_QueryID_QueryID, @MJGraphMetricTriggers_QueryID_RunAsUserID, @MJGraphMetricTriggers_QueryID_Name, @MJGraphMetricTriggers_QueryID_Description, @MJGraphMetricTriggers_QueryID_ValueFieldName, @MJGraphMetricTriggers_QueryID_ComparisonOperator, @MJGraphMetricTriggers_QueryID_ThresholdValue, @MJGraphMetricTriggers_QueryID_UpperThresholdValue, @MJGraphMetricTriggers_QueryID_Severity, @MJGraphMetricTriggers_QueryID_CooldownMinutes, @MJGraphMetricTriggers_QueryID_IsActive, @MJGraphMetricTriggers_QueryID_ActionID, @MJGraphMetricTriggers_QueryID_NotifyUserID, @MJGraphMetricTriggers_QueryID_NotifyRoleID, @MJGraphMetricTriggers_QueryID_QueryParameters

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJGraphMetricTriggers_QueryID_QueryID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateGraphMetricTrigger] @ID = @MJGraphMetricTriggers_QueryIDID, @GraphID = @MJGraphMetricTriggers_QueryID_GraphID, @GraphConceptID = @MJGraphMetricTriggers_QueryID_GraphConceptID, @QueryID_Clear = 1, @QueryID = @MJGraphMetricTriggers_QueryID_QueryID, @RunAsUserID = @MJGraphMetricTriggers_QueryID_RunAsUserID, @Name = @MJGraphMetricTriggers_QueryID_Name, @Description = @MJGraphMetricTriggers_QueryID_Description, @ValueFieldName = @MJGraphMetricTriggers_QueryID_ValueFieldName, @ComparisonOperator = @MJGraphMetricTriggers_QueryID_ComparisonOperator, @ThresholdValue = @MJGraphMetricTriggers_QueryID_ThresholdValue, @UpperThresholdValue = @MJGraphMetricTriggers_QueryID_UpperThresholdValue, @Severity = @MJGraphMetricTriggers_QueryID_Severity, @CooldownMinutes = @MJGraphMetricTriggers_QueryID_CooldownMinutes, @IsActive = @MJGraphMetricTriggers_QueryID_IsActive, @ActionID = @MJGraphMetricTriggers_QueryID_ActionID, @NotifyUserID = @MJGraphMetricTriggers_QueryID_NotifyUserID, @NotifyRoleID = @MJGraphMetricTriggers_QueryID_NotifyRoleID, @QueryParameters = @MJGraphMetricTriggers_QueryID_QueryParameters

        FETCH NEXT FROM cascade_update_MJGraphMetricTriggers_QueryID_cursor INTO @MJGraphMetricTriggers_QueryIDID, @MJGraphMetricTriggers_QueryID_GraphID, @MJGraphMetricTriggers_QueryID_GraphConceptID, @MJGraphMetricTriggers_QueryID_QueryID, @MJGraphMetricTriggers_QueryID_RunAsUserID, @MJGraphMetricTriggers_QueryID_Name, @MJGraphMetricTriggers_QueryID_Description, @MJGraphMetricTriggers_QueryID_ValueFieldName, @MJGraphMetricTriggers_QueryID_ComparisonOperator, @MJGraphMetricTriggers_QueryID_ThresholdValue, @MJGraphMetricTriggers_QueryID_UpperThresholdValue, @MJGraphMetricTriggers_QueryID_Severity, @MJGraphMetricTriggers_QueryID_CooldownMinutes, @MJGraphMetricTriggers_QueryID_IsActive, @MJGraphMetricTriggers_QueryID_ActionID, @MJGraphMetricTriggers_QueryID_NotifyUserID, @MJGraphMetricTriggers_QueryID_NotifyRoleID, @MJGraphMetricTriggers_QueryID_QueryParameters
    END

    CLOSE cascade_update_MJGraphMetricTriggers_QueryID_cursor
    DEALLOCATE cascade_update_MJGraphMetricTriggers_QueryID_cursor
    
    -- Cascade update on List using cursor to call spUpdateList
    DECLARE @MJLists_SourceQueryIDID uniqueidentifier
    DECLARE @MJLists_SourceQueryID_Name nvarchar(100)
    DECLARE @MJLists_SourceQueryID_Description nvarchar(MAX)
    DECLARE @MJLists_SourceQueryID_EntityID uniqueidentifier
    DECLARE @MJLists_SourceQueryID_UserID uniqueidentifier
    DECLARE @MJLists_SourceQueryID_CategoryID uniqueidentifier
    DECLARE @MJLists_SourceQueryID_ExternalSystemRecordID nvarchar(100)
    DECLARE @MJLists_SourceQueryID_CompanyIntegrationID uniqueidentifier
    DECLARE @MJLists_SourceQueryID_SourceViewID uniqueidentifier
    DECLARE @MJLists_SourceQueryID_SourceFilterSnapshot nvarchar(MAX)
    DECLARE @MJLists_SourceQueryID_LastRefreshedAt datetimeoffset
    DECLARE @MJLists_SourceQueryID_LastRefreshedByUserID uniqueidentifier
    DECLARE @MJLists_SourceQueryID_RefreshMode nvarchar(20)
    DECLARE @MJLists_SourceQueryID_UseSnapshot bit
    DECLARE @MJLists_SourceQueryID_SourceQueryID uniqueidentifier
    DECLARE @MJLists_SourceQueryID_SourceQueryParameters nvarchar(MAX)
    DECLARE @MJLists_SourceQueryID_SourceQueryKeyField nvarchar(255)
    DECLARE @MJLists_SourceQueryID_SourceFingerprint nvarchar(100)
    DECLARE @MJLists_SourceQueryID_AutoRefresh bit
    DECLARE @MJLists_SourceQueryID_RefreshRoutineID uniqueidentifier
    DECLARE cascade_update_MJLists_SourceQueryID_cursor CURSOR FOR
        SELECT [ID], [Name], [Description], [EntityID], [UserID], [CategoryID], [ExternalSystemRecordID], [CompanyIntegrationID], [SourceViewID], [SourceFilterSnapshot], [LastRefreshedAt], [LastRefreshedByUserID], [RefreshMode], [UseSnapshot], [SourceQueryID], [SourceQueryParameters], [SourceQueryKeyField], [SourceFingerprint], [AutoRefresh], [RefreshRoutineID]
        FROM [${flyway:defaultSchema}].[List]
        WHERE [SourceQueryID] = @ID

    OPEN cascade_update_MJLists_SourceQueryID_cursor
    FETCH NEXT FROM cascade_update_MJLists_SourceQueryID_cursor INTO @MJLists_SourceQueryIDID, @MJLists_SourceQueryID_Name, @MJLists_SourceQueryID_Description, @MJLists_SourceQueryID_EntityID, @MJLists_SourceQueryID_UserID, @MJLists_SourceQueryID_CategoryID, @MJLists_SourceQueryID_ExternalSystemRecordID, @MJLists_SourceQueryID_CompanyIntegrationID, @MJLists_SourceQueryID_SourceViewID, @MJLists_SourceQueryID_SourceFilterSnapshot, @MJLists_SourceQueryID_LastRefreshedAt, @MJLists_SourceQueryID_LastRefreshedByUserID, @MJLists_SourceQueryID_RefreshMode, @MJLists_SourceQueryID_UseSnapshot, @MJLists_SourceQueryID_SourceQueryID, @MJLists_SourceQueryID_SourceQueryParameters, @MJLists_SourceQueryID_SourceQueryKeyField, @MJLists_SourceQueryID_SourceFingerprint, @MJLists_SourceQueryID_AutoRefresh, @MJLists_SourceQueryID_RefreshRoutineID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJLists_SourceQueryID_SourceQueryID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateList] @ID = @MJLists_SourceQueryIDID, @Name = @MJLists_SourceQueryID_Name, @Description = @MJLists_SourceQueryID_Description, @EntityID = @MJLists_SourceQueryID_EntityID, @UserID = @MJLists_SourceQueryID_UserID, @CategoryID = @MJLists_SourceQueryID_CategoryID, @ExternalSystemRecordID = @MJLists_SourceQueryID_ExternalSystemRecordID, @CompanyIntegrationID = @MJLists_SourceQueryID_CompanyIntegrationID, @SourceViewID = @MJLists_SourceQueryID_SourceViewID, @SourceFilterSnapshot = @MJLists_SourceQueryID_SourceFilterSnapshot, @LastRefreshedAt = @MJLists_SourceQueryID_LastRefreshedAt, @LastRefreshedByUserID = @MJLists_SourceQueryID_LastRefreshedByUserID, @RefreshMode = @MJLists_SourceQueryID_RefreshMode, @UseSnapshot = @MJLists_SourceQueryID_UseSnapshot, @SourceQueryID_Clear = 1, @SourceQueryID = @MJLists_SourceQueryID_SourceQueryID, @SourceQueryParameters = @MJLists_SourceQueryID_SourceQueryParameters, @SourceQueryKeyField = @MJLists_SourceQueryID_SourceQueryKeyField, @SourceFingerprint = @MJLists_SourceQueryID_SourceFingerprint, @AutoRefresh = @MJLists_SourceQueryID_AutoRefresh, @RefreshRoutineID = @MJLists_SourceQueryID_RefreshRoutineID

        FETCH NEXT FROM cascade_update_MJLists_SourceQueryID_cursor INTO @MJLists_SourceQueryIDID, @MJLists_SourceQueryID_Name, @MJLists_SourceQueryID_Description, @MJLists_SourceQueryID_EntityID, @MJLists_SourceQueryID_UserID, @MJLists_SourceQueryID_CategoryID, @MJLists_SourceQueryID_ExternalSystemRecordID, @MJLists_SourceQueryID_CompanyIntegrationID, @MJLists_SourceQueryID_SourceViewID, @MJLists_SourceQueryID_SourceFilterSnapshot, @MJLists_SourceQueryID_LastRefreshedAt, @MJLists_SourceQueryID_LastRefreshedByUserID, @MJLists_SourceQueryID_RefreshMode, @MJLists_SourceQueryID_UseSnapshot, @MJLists_SourceQueryID_SourceQueryID, @MJLists_SourceQueryID_SourceQueryParameters, @MJLists_SourceQueryID_SourceQueryKeyField, @MJLists_SourceQueryID_SourceFingerprint, @MJLists_SourceQueryID_AutoRefresh, @MJLists_SourceQueryID_RefreshRoutineID
    END

    CLOSE cascade_update_MJLists_SourceQueryID_cursor
    DEALLOCATE cascade_update_MJLists_SourceQueryID_cursor
    
    -- Cascade delete from MaterializedResultQuery using cursor to call spDeleteMaterializedResultQuery
    DECLARE @MJMaterializedResultQueries_QueryIDID uniqueidentifier
    DECLARE cascade_delete_MJMaterializedResultQueries_QueryID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[MaterializedResultQuery]
        WHERE [QueryID] = @ID
    
    OPEN cascade_delete_MJMaterializedResultQueries_QueryID_cursor
    FETCH NEXT FROM cascade_delete_MJMaterializedResultQueries_QueryID_cursor INTO @MJMaterializedResultQueries_QueryIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteMaterializedResultQuery] @ID = @MJMaterializedResultQueries_QueryIDID
        
        FETCH NEXT FROM cascade_delete_MJMaterializedResultQueries_QueryID_cursor INTO @MJMaterializedResultQueries_QueryIDID
    END
    
    CLOSE cascade_delete_MJMaterializedResultQueries_QueryID_cursor
    DEALLOCATE cascade_delete_MJMaterializedResultQueries_QueryID_cursor
    
    -- Cascade delete from QueryDependency using cursor to call spDeleteQueryDependency
    DECLARE @MJQueryDependencies_QueryIDID uniqueidentifier
    DECLARE cascade_delete_MJQueryDependencies_QueryID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[QueryDependency]
        WHERE [QueryID] = @ID
    
    OPEN cascade_delete_MJQueryDependencies_QueryID_cursor
    FETCH NEXT FROM cascade_delete_MJQueryDependencies_QueryID_cursor INTO @MJQueryDependencies_QueryIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteQueryDependency] @ID = @MJQueryDependencies_QueryIDID
        
        FETCH NEXT FROM cascade_delete_MJQueryDependencies_QueryID_cursor INTO @MJQueryDependencies_QueryIDID
    END
    
    CLOSE cascade_delete_MJQueryDependencies_QueryID_cursor
    DEALLOCATE cascade_delete_MJQueryDependencies_QueryID_cursor
    
    -- Cascade delete from QueryDependency using cursor to call spDeleteQueryDependency
    DECLARE @MJQueryDependencies_DependsOnQueryIDID uniqueidentifier
    DECLARE cascade_delete_MJQueryDependencies_DependsOnQueryID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[QueryDependency]
        WHERE [DependsOnQueryID] = @ID
    
    OPEN cascade_delete_MJQueryDependencies_DependsOnQueryID_cursor
    FETCH NEXT FROM cascade_delete_MJQueryDependencies_DependsOnQueryID_cursor INTO @MJQueryDependencies_DependsOnQueryIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteQueryDependency] @ID = @MJQueryDependencies_DependsOnQueryIDID
        
        FETCH NEXT FROM cascade_delete_MJQueryDependencies_DependsOnQueryID_cursor INTO @MJQueryDependencies_DependsOnQueryIDID
    END
    
    CLOSE cascade_delete_MJQueryDependencies_DependsOnQueryID_cursor
    DEALLOCATE cascade_delete_MJQueryDependencies_DependsOnQueryID_cursor
    
    -- Cascade delete from QueryEntity using cursor to call spDeleteQueryEntity
    DECLARE @MJQueryEntities_QueryIDID uniqueidentifier
    DECLARE cascade_delete_MJQueryEntities_QueryID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[QueryEntity]
        WHERE [QueryID] = @ID
    
    OPEN cascade_delete_MJQueryEntities_QueryID_cursor
    FETCH NEXT FROM cascade_delete_MJQueryEntities_QueryID_cursor INTO @MJQueryEntities_QueryIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteQueryEntity] @ID = @MJQueryEntities_QueryIDID
        
        FETCH NEXT FROM cascade_delete_MJQueryEntities_QueryID_cursor INTO @MJQueryEntities_QueryIDID
    END
    
    CLOSE cascade_delete_MJQueryEntities_QueryID_cursor
    DEALLOCATE cascade_delete_MJQueryEntities_QueryID_cursor
    
    -- Cascade delete from QueryField using cursor to call spDeleteQueryField
    DECLARE @MJQueryFields_QueryIDID uniqueidentifier
    DECLARE cascade_delete_MJQueryFields_QueryID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[QueryField]
        WHERE [QueryID] = @ID
    
    OPEN cascade_delete_MJQueryFields_QueryID_cursor
    FETCH NEXT FROM cascade_delete_MJQueryFields_QueryID_cursor INTO @MJQueryFields_QueryIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteQueryField] @ID = @MJQueryFields_QueryIDID
        
        FETCH NEXT FROM cascade_delete_MJQueryFields_QueryID_cursor INTO @MJQueryFields_QueryIDID
    END
    
    CLOSE cascade_delete_MJQueryFields_QueryID_cursor
    DEALLOCATE cascade_delete_MJQueryFields_QueryID_cursor
    
    -- Cascade delete from QueryParameter using cursor to call spDeleteQueryParameter
    DECLARE @MJQueryParameters_QueryIDID uniqueidentifier
    DECLARE cascade_delete_MJQueryParameters_QueryID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[QueryParameter]
        WHERE [QueryID] = @ID
    
    OPEN cascade_delete_MJQueryParameters_QueryID_cursor
    FETCH NEXT FROM cascade_delete_MJQueryParameters_QueryID_cursor INTO @MJQueryParameters_QueryIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteQueryParameter] @ID = @MJQueryParameters_QueryIDID
        
        FETCH NEXT FROM cascade_delete_MJQueryParameters_QueryID_cursor INTO @MJQueryParameters_QueryIDID
    END
    
    CLOSE cascade_delete_MJQueryParameters_QueryID_cursor
    DEALLOCATE cascade_delete_MJQueryParameters_QueryID_cursor
    
    -- Cascade delete from QueryPermission using cursor to call spDeleteQueryPermission
    DECLARE @MJQueryPermissions_QueryIDID uniqueidentifier
    DECLARE cascade_delete_MJQueryPermissions_QueryID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[QueryPermission]
        WHERE [QueryID] = @ID
    
    OPEN cascade_delete_MJQueryPermissions_QueryID_cursor
    FETCH NEXT FROM cascade_delete_MJQueryPermissions_QueryID_cursor INTO @MJQueryPermissions_QueryIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteQueryPermission] @ID = @MJQueryPermissions_QueryIDID
        
        FETCH NEXT FROM cascade_delete_MJQueryPermissions_QueryID_cursor INTO @MJQueryPermissions_QueryIDID
    END
    
    CLOSE cascade_delete_MJQueryPermissions_QueryID_cursor
    DEALLOCATE cascade_delete_MJQueryPermissions_QueryID_cursor
    
    -- Cascade delete from QuerySQL using cursor to call spDeleteQuerySQL
    DECLARE @MJQuerySQLs_QueryIDID uniqueidentifier
    DECLARE cascade_delete_MJQuerySQLs_QueryID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[QuerySQL]
        WHERE [QueryID] = @ID
    
    OPEN cascade_delete_MJQuerySQLs_QueryID_cursor
    FETCH NEXT FROM cascade_delete_MJQuerySQLs_QueryID_cursor INTO @MJQuerySQLs_QueryIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteQuerySQL] @ID = @MJQuerySQLs_QueryIDID
        
        FETCH NEXT FROM cascade_delete_MJQuerySQLs_QueryID_cursor INTO @MJQuerySQLs_QueryIDID
    END
    
    CLOSE cascade_delete_MJQuerySQLs_QueryID_cursor
    DEALLOCATE cascade_delete_MJQuerySQLs_QueryID_cursor
    

    DELETE FROM
        [${flyway:defaultSchema}].[Query]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteQuery] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteQuery] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteQuery] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteQuery] TO [cdp_Developer], [cdp_UI], [cdp_Integration];

/* spDelete Permissions for MJ: Queries */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteQuery] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteQuery] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteQuery] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteQuery] TO [cdp_Developer], [cdp_UI], [cdp_Integration];
