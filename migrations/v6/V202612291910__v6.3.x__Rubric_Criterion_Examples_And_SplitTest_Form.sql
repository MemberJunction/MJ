-- ============================================================================
-- MJ Core — Rubric Criterion Graded Examples + SplitTest TargetKind 'Form'
-- ============================================================================
-- 1. Creates [RubricCriterionExample] (MJ: Rubric Criterion Examples) so rubric
--    criteria carry first-class graded anchor examples (including short-strong
--    and long-weak anti-verbosity pairs) rendered into rubric-criterion.template.md.
-- 2. Adds immutability trigger [trgRubricCriterionExample_Immutable] and updates
--    [trgRubricVersion_Delete] so deleting a Draft version cleans up examples
--    before deleting criteria.
-- 3. Extends [SplitTest].[CK_SplitTest_TargetKind] to include 'Form' for live
--    A/B split testing in MJ Forms.
-- ============================================================================

CREATE TABLE [${flyway:defaultSchema}].[RubricCriterionExample] (
    [ID]                UNIQUEIDENTIFIER NOT NULL CONSTRAINT [DF_RubricCriterionExample_ID] DEFAULT (newsequentialid()),
    [RubricCriterionID] UNIQUEIDENTIFIER NOT NULL,
    [ScaleLevelID]      UNIQUEIDENTIFIER NULL,
    [NumericValue]      DECIMAL(18,6)    NULL,
    [SampleAnswer]      NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Rationale]         NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Sequence]          INT              NOT NULL CONSTRAINT [DF_RubricCriterionExample_Sequence] DEFAULT (0),
    CONSTRAINT [PK_RubricCriterionExample] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_RubricCriterionExample_RubricCriterion] FOREIGN KEY ([RubricCriterionID])
        REFERENCES [${flyway:defaultSchema}].[RubricCriterion]([ID]),
    CONSTRAINT [FK_RubricCriterionExample_ScaleLevel] FOREIGN KEY ([ScaleLevelID])
        REFERENCES [${flyway:defaultSchema}].[RubricScaleLevel]([ID]),
    CONSTRAINT [CK_RubricCriterionExample_OneScore] CHECK (
        ([ScaleLevelID] IS NOT NULL AND [NumericValue] IS NULL) OR
        ([ScaleLevelID] IS NULL AND [NumericValue] IS NOT NULL))
);
GO

CREATE TRIGGER [${flyway:defaultSchema}].[trgRubricCriterionExample_Immutable]
ON [${flyway:defaultSchema}].[RubricCriterionExample]
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;

    IF EXISTS (
        SELECT 1
        FROM (SELECT [RubricCriterionID] FROM inserted UNION SELECT [RubricCriterionID] FROM deleted) x
        INNER JOIN [${flyway:defaultSchema}].[RubricCriterion] c ON c.[ID] = x.[RubricCriterionID]
        INNER JOIN [${flyway:defaultSchema}].[RubricVersion] v ON v.[ID] = c.[RubricVersionID]
        WHERE v.[Status] <> 'Draft'
    )
    BEGIN
        THROW 51108, 'Graded examples of a published rubric version cannot be added, changed or removed. Create a new draft version.', 1;
    END;
END;
GO

CREATE OR ALTER TRIGGER [${flyway:defaultSchema}].[trgRubricVersion_Delete]
ON [${flyway:defaultSchema}].[RubricVersion]
INSTEAD OF DELETE
AS
BEGIN
    SET NOCOUNT ON;

    IF EXISTS (SELECT 1 FROM deleted WHERE [Status] <> 'Draft')
        THROW 51101, 'A published or retired rubric version cannot be deleted.', 1;

    DELETE sc
    FROM [${flyway:defaultSchema}].[RubricEvaluationScore] sc
    INNER JOIN [${flyway:defaultSchema}].[RubricEvaluation] e ON e.[ID] = sc.[EvaluationID]
    INNER JOIN deleted d ON d.[ID] = e.[RubricVersionID]
    WHERE e.[Status] = 'Draft';

    DELETE e
    FROM [${flyway:defaultSchema}].[RubricEvaluation] e
    INNER JOIN deleted d ON d.[ID] = e.[RubricVersionID]
    WHERE e.[Status] = 'Draft';

    DELETE ce
    FROM [${flyway:defaultSchema}].[RubricCriterionExample] ce
    INNER JOIN [${flyway:defaultSchema}].[RubricCriterion] c ON c.[ID] = ce.[RubricCriterionID]
    INNER JOIN deleted d ON d.[ID] = c.[RubricVersionID];

    DELETE cl
    FROM [${flyway:defaultSchema}].[RubricCriterionLevel] cl
    INNER JOIN [${flyway:defaultSchema}].[RubricCriterion] c ON c.[ID] = cl.[CriterionID]
    INNER JOIN deleted d ON d.[ID] = c.[RubricVersionID];

    UPDATE c
       SET c.[ParentID] = NULL
      FROM [${flyway:defaultSchema}].[RubricCriterion] c
      INNER JOIN deleted d ON d.[ID] = c.[RubricVersionID]
     WHERE c.[ParentID] IS NOT NULL;

    DELETE c
    FROM [${flyway:defaultSchema}].[RubricCriterion] c
    INNER JOIN deleted d ON d.[ID] = c.[RubricVersionID];

    DELETE b
    FROM [${flyway:defaultSchema}].[RubricBand] b
    INNER JOIN deleted d ON d.[ID] = b.[RubricVersionID];

    DELETE v
    FROM [${flyway:defaultSchema}].[RubricVersion] v
    INNER JOIN deleted d ON d.[ID] = v.[ID];
END;
GO

ALTER TABLE [${flyway:defaultSchema}].[SplitTest]
    DROP CONSTRAINT [CK_SplitTest_TargetKind];
GO

ALTER TABLE [${flyway:defaultSchema}].[SplitTest]
    ADD CONSTRAINT [CK_SplitTest_TargetKind] CHECK (
        [TargetKind] IN ('Page', 'Email', 'Prompt', 'Agent', 'Tour', 'Checkout', 'Form', 'Custom')
    );
GO

EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Graded anchor examples for a rubric criterion, rendered into judge prompts to calibrate scoring and guard against verbosity bias.',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = 'RubricCriterionExample';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Numeric score for this example when the owning criterion uses a Numeric scale. Mutually exclusive with ScaleLevelID.',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = 'RubricCriterionExample', @level2type = N'COLUMN', @level2name = 'NumericValue';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Representative sample answer illustrating the target score level or numeric value.',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = 'RubricCriterionExample', @level2type = N'COLUMN', @level2name = 'SampleAnswer';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Explanation of why the sample answer deserves its assigned score.',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = 'RubricCriterionExample', @level2type = N'COLUMN', @level2name = 'Rationale';
EXEC sp_addextendedproperty @name = N'MS_Description', @value = N'Display and prompt presentation order of graded examples within a criterion.',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = 'RubricCriterionExample', @level2type = N'COLUMN', @level2name = 'Sequence';
GO






















































-- ============================================================================
-- EVERYTHING BELOW THIS LINE WAS GENERATED BY THE MEMBERJUNCTION CODEGEN TOOL.
-- ============================================================================

/* SQL generated to create new entity MJ: Rubric Criterion Examples */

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
         'e8387769-1b48-406d-ac4f-23e7f716af06',
         'MJ: Rubric Criterion Examples',
         'Rubric Criterion Examples',
         'Graded anchor examples for a rubric criterion, rendered into judge prompts to calibrate scoring and guard against verbosity bias.',
         NULL,
         'RubricCriterionExample',
         'vwRubricCriterionExamples',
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

/* SQL generated to add entity MJ: Rubric Criterion Examples to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'e8387769-1b48-406d-ac4f-23e7f716af06', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Rubric Criterion Examples for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('e8387769-1b48-406d-ac4f-23e7f716af06' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('e8387769-1b48-406d-ac4f-23e7f716af06' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Rubric Criterion Examples for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('e8387769-1b48-406d-ac4f-23e7f716af06' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('e8387769-1b48-406d-ac4f-23e7f716af06' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Rubric Criterion Examples for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('e8387769-1b48-406d-ac4f-23e7f716af06' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('e8387769-1b48-406d-ac4f-23e7f716af06' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RubricCriterionExample */
ALTER TABLE [${flyway:defaultSchema}].[RubricCriterionExample] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RubricCriterionExample */
UPDATE [${flyway:defaultSchema}].[RubricCriterionExample] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RubricCriterionExample */
ALTER TABLE [${flyway:defaultSchema}].[RubricCriterionExample] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RubricCriterionExample */
ALTER TABLE [${flyway:defaultSchema}].[RubricCriterionExample] ADD CONSTRAINT [DF___mj_RubricCriterionExample___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RubricCriterionExample */
ALTER TABLE [${flyway:defaultSchema}].[RubricCriterionExample] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RubricCriterionExample */
UPDATE [${flyway:defaultSchema}].[RubricCriterionExample] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RubricCriterionExample */
ALTER TABLE [${flyway:defaultSchema}].[RubricCriterionExample] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RubricCriterionExample */
ALTER TABLE [${flyway:defaultSchema}].[RubricCriterionExample] ADD CONSTRAINT [DF___mj_RubricCriterionExample___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to insert entity fields for MJ: Rubric Criterion Examples */
INSERT INTO [${flyway:defaultSchema}].[EntityField]
   ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
VALUES
   ('82DAA802-13FB-4855-A26A-3238F6C35B82', 'E8387769-1B48-406D-AC4F-23E7F716AF06', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, 0, '(newsequentialid())', 0, 0, 0, 0, NULL, NULL, 0, 0, 0, 0, 1, 1, 'Search', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityField]
   ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
VALUES
   ('51FB643F-CD95-4310-8CA7-24C0A44810E7', 'E8387769-1B48-406D-AC4F-23E7F716AF06', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06'), 'RubricCriterionID', 'Rubric Criterion', NULL, 'uniqueidentifier', 16, 0, 0, 0, NULL, 0, 1, 0, 0, '49D89CDD-B89F-45D7-A5BB-04FC1C10E71D', 'ID', 0, 0, 1, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityField]
   ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
VALUES
   ('09F2E335-6A12-4D0B-BE3A-9EC11B706043', 'E8387769-1B48-406D-AC4F-23E7F716AF06', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06'), 'ScaleLevelID', 'Scale Level', NULL, 'uniqueidentifier', 16, 0, 0, 1, NULL, 0, 1, 0, 0, '2E9627B0-8DC7-4CAD-B5A9-A0E0180A660E', 'ID', 0, 0, 1, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityField]
   ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
VALUES
   ('E8966D7D-321B-41DC-BF35-860E3AC3BAB8', 'E8387769-1B48-406D-AC4F-23E7F716AF06', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06'), 'NumericValue', 'Numeric Value', 'Numeric score for this example when the owning criterion uses a Numeric scale. Mutually exclusive with ScaleLevelID.', 'decimal', 9, 18, 6, 1, NULL, 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 1, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityField]
   ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
VALUES
   ('58E68D88-A740-4560-9528-BD01E7C0A442', 'E8387769-1B48-406D-AC4F-23E7F716AF06', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06'), 'SampleAnswer', 'Sample Answer', 'Representative sample answer illustrating the target score level or numeric value.', 'nvarchar', -1, 0, 0, 0, NULL, 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 1, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityField]
   ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
VALUES
   ('7D5E9D25-F682-4061-AD75-53A6D451463B', 'E8387769-1B48-406D-AC4F-23E7F716AF06', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06'), 'Rationale', 'Rationale', 'Explanation of why the sample answer deserves its assigned score.', 'nvarchar', -1, 0, 0, 0, NULL, 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityField]
   ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
VALUES
   ('D88B3091-A364-4FFC-95AA-7BBB6F6062D5', 'E8387769-1B48-406D-AC4F-23E7F716AF06', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06'), 'Sequence', 'Sequence', 'Display and prompt presentation order of graded examples within a criterion.', 'int', 4, 10, 0, 0, '((0))', 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 1, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityField]
   ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
VALUES
   ('5CD2A8AA-DDD7-4A10-9FB6-95F07E8ABB5C', 'E8387769-1B48-406D-AC4F-23E7F716AF06', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, 0, '(getutcdate())', 0, 0, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityField]
   ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
VALUES
   ('127B547E-D9B6-48F2-B44B-D9DE58A974B7', 'E8387769-1B48-406D-AC4F-23E7F716AF06', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, 0, '(getutcdate())', 0, 0, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityField]
   ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
VALUES
   ('B141BEA2-1AA6-4F51-8705-E0648481BB33', 'E8387769-1B48-406D-AC4F-23E7F716AF06', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06'), 'RubricCriterion', 'Rubric Criterion Name', NULL, 'nvarchar', 510, 0, 0, 1, NULL, 0, 0, 1, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityField]
   ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
VALUES
   ('594EFDA5-BD1B-4A12-9AD5-AD50F194C84C', 'E8387769-1B48-406D-AC4F-23E7F716AF06', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06'), 'ScaleLevel', 'Scale Level Name', NULL, 'nvarchar', 200, 0, 0, 1, NULL, 0, 0, 1, 0, NULL, NULL, 0, 0, 0, 1, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());

INSERT INTO [${flyway:defaultSchema}].[EntityRelationship]
   ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [IncludeInParentAllQuery], [DisplayInForm], [Sequence], [DisplayName], [DisplayLocation], [__mj_CreatedAt], [__mj_UpdatedAt])
SELECT '5781EEA3-B929-4C81-90B1-BBADF3DD8A8C', '49D89CDD-B89F-45D7-A5BB-04FC1C10E71D', 'E8387769-1B48-406D-AC4F-23E7F716AF06', 'RubricCriterionID', 'One To Many', 1, 0, 1, (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [EntityID] = '49D89CDD-B89F-45D7-A5BB-04FC1C10E71D'), NULL, 'After Field Tabs', GETUTCDATE(), GETUTCDATE()
WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [EntityID] = '49D89CDD-B89F-45D7-A5BB-04FC1C10E71D' AND [RelatedEntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06' AND [RelatedEntityJoinField] = 'RubricCriterionID');

INSERT INTO [${flyway:defaultSchema}].[EntityRelationship]
   ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [IncludeInParentAllQuery], [DisplayInForm], [Sequence], [DisplayName], [DisplayLocation], [__mj_CreatedAt], [__mj_UpdatedAt])
SELECT 'B10488C9-D56B-4D26-8098-BD8CC2542FDF', '2E9627B0-8DC7-4CAD-B5A9-A0E0180A660E', 'E8387769-1B48-406D-AC4F-23E7F716AF06', 'ScaleLevelID', 'One To Many', 1, 0, 1, (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [EntityID] = '2E9627B0-8DC7-4CAD-B5A9-A0E0180A660E'), NULL, 'After Field Tabs', GETUTCDATE(), GETUTCDATE()
WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [EntityID] = '2E9627B0-8DC7-4CAD-B5A9-A0E0180A660E' AND [RelatedEntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06' AND [RelatedEntityJoinField] = 'ScaleLevelID');

UPDATE [${flyway:defaultSchema}].[Entity]
SET [Icon] = 'fa fa-list-alt', [__mj_UpdatedAt] = GETUTCDATE()
WHERE [ID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06';

IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntitySetting] WHERE [EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06' AND [Name] = 'FieldCategoryInfo')
   INSERT INTO [${flyway:defaultSchema}].[EntitySetting] ([ID], [EntityID], [Name], [Value], [__mj_CreatedAt], [__mj_UpdatedAt])
   VALUES ('2C7FEB33-DE84-55FC-A540-A49E71FEE68D', 'E8387769-1B48-406D-AC4F-23E7F716AF06', 'FieldCategoryInfo', N'{"Example Details":{"description":"Representative sample answers, rationales, and presentation sequencing","icon":"fa fa-file-alt"},"Relationships and Scoring":{"description":"Associations to rubric criteria, scale levels, and scoring values","icon":"fa fa-link"},"System Metadata":{"description":"System-managed audit and tracking fields","icon":"fa fa-cog"}}', GETUTCDATE(), GETUTCDATE());

IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntitySetting] WHERE [EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06' AND [Name] = 'FieldCategoryIcons')
   INSERT INTO [${flyway:defaultSchema}].[EntitySetting] ([ID], [EntityID], [Name], [Value], [__mj_CreatedAt], [__mj_UpdatedAt])
   VALUES ('92391E99-8718-5FAE-81F4-6555EDDB8630', 'E8387769-1B48-406D-AC4F-23E7F716AF06', 'FieldCategoryIcons', N'{"Example Details":"fa fa-file-alt","Relationships and Scoring":"fa fa-link","System Metadata":"fa fa-cog"}', GETUTCDATE(), GETUTCDATE());
GO

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'c81a897e-5ff7-4fd4-872b-d012a6b3251f', 'E8387769-1B48-406D-AC4F-23E7F716AF06', 'PK_RubricCriterionExample', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06' AND existing.[Name] = 'PK_RubricCriterionExample');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8e4d5a8d-4930-481d-bbe7-4f2f59a02490', ei.[ID], '82DAA802-13FB-4855-A26A-3238F6C35B82', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06' AND ei.[Name] = 'PK_RubricCriterionExample' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e32b282d-2941-4b1a-af77-4d8c7937ae29', '4F0115E7-7AF1-44F9-8804-AABA599135FF', 5, 'Form', 'Form', 'Check', GETUTCDATE(), GETUTCDATE());
GO

CREATE INDEX IDX_AUTO_MJ_FKEY_RubricCriterionExample_RubricCriterionID ON [${flyway:defaultSchema}].[RubricCriterionExample] ([RubricCriterionID]);

-- Index for foreign key ScaleLevelID in table RubricCriterionExample
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RubricCriterionExample_ScaleLevelID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RubricCriterionExample]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RubricCriterionExample]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ScaleLevelID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RubricCriterionExample_ScaleLevelID ON [${flyway:defaultSchema}].[RubricCriterionExample] ([ScaleLevelID]);

/* Base View SQL for MJ: Rubric Criterion Examples */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Rubric Criterion Examples
-- Item: vwRubricCriterionExamples
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Rubric Criterion Examples
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  RubricCriterionExample
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwRubricCriterionExamples]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwRubricCriterionExamples];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwRubricCriterionExamples]
AS
SELECT
    r.*,
    MJRubricCriterion_RubricCriterionID.[Name] AS [RubricCriterion],
    MJRubricScaleLevel_ScaleLevelID.[Label] AS [ScaleLevel]
FROM
    [${flyway:defaultSchema}].[RubricCriterionExample] AS r
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[RubricCriterion] AS MJRubricCriterion_RubricCriterionID
  ON
    [r].[RubricCriterionID] = MJRubricCriterion_RubricCriterionID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[RubricScaleLevel] AS MJRubricScaleLevel_ScaleLevelID
  ON
    [r].[ScaleLevelID] = MJRubricScaleLevel_ScaleLevelID.[ID]
GO

GRANT SELECT ON [${flyway:defaultSchema}].[vwRubricCriterionExamples] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Rubric Criterion Examples */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Rubric Criterion Examples
-- Item: Permissions for vwRubricCriterionExamples
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwRubricCriterionExamples] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Rubric Criterion Examples */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Rubric Criterion Examples
-- Item: spCreateRubricCriterionExample
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR RubricCriterionExample
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateRubricCriterionExample]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateRubricCriterionExample];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateRubricCriterionExample]
    @ID uniqueidentifier = NULL,
    @RubricCriterionID uniqueidentifier,
    @ScaleLevelID_Clear bit = 0,
    @ScaleLevelID uniqueidentifier = NULL,
    @NumericValue_Clear bit = 0,
    @NumericValue decimal(18, 6) = NULL,
    @SampleAnswer nvarchar(MAX),
    @Rationale nvarchar(MAX),
    @Sequence int = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[RubricCriterionExample]
            (
                [ID],
                [RubricCriterionID],
                [ScaleLevelID],
                [NumericValue],
                [SampleAnswer],
                [Rationale],
                [Sequence]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @RubricCriterionID,
                CASE WHEN @ScaleLevelID_Clear = 1 THEN NULL ELSE ISNULL(@ScaleLevelID, NULL) END,
                CASE WHEN @NumericValue_Clear = 1 THEN NULL ELSE ISNULL(@NumericValue, NULL) END,
                @SampleAnswer,
                @Rationale,
                ISNULL(@Sequence, 0)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[RubricCriterionExample]
            (
                [RubricCriterionID],
                [ScaleLevelID],
                [NumericValue],
                [SampleAnswer],
                [Rationale],
                [Sequence]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @RubricCriterionID,
                CASE WHEN @ScaleLevelID_Clear = 1 THEN NULL ELSE ISNULL(@ScaleLevelID, NULL) END,
                CASE WHEN @NumericValue_Clear = 1 THEN NULL ELSE ISNULL(@NumericValue, NULL) END,
                @SampleAnswer,
                @Rationale,
                ISNULL(@Sequence, 0)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwRubricCriterionExamples] WHERE [ID] = @__mj_InsertedID
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateRubricCriterionExample] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Rubric Criterion Examples */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateRubricCriterionExample] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Rubric Criterion Examples */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Rubric Criterion Examples
-- Item: spUpdateRubricCriterionExample
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR RubricCriterionExample
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateRubricCriterionExample]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateRubricCriterionExample];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateRubricCriterionExample]
    @ID uniqueidentifier,
    @RubricCriterionID uniqueidentifier = NULL,
    @ScaleLevelID_Clear bit = 0,
    @ScaleLevelID uniqueidentifier = NULL,
    @NumericValue_Clear bit = 0,
    @NumericValue decimal(18, 6) = NULL,
    @SampleAnswer nvarchar(MAX) = NULL,
    @Rationale nvarchar(MAX) = NULL,
    @Sequence int = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[RubricCriterionExample]
    SET
        [RubricCriterionID] = ISNULL(@RubricCriterionID, [RubricCriterionID]),
        [ScaleLevelID] = CASE WHEN @ScaleLevelID_Clear = 1 THEN NULL ELSE ISNULL(@ScaleLevelID, [ScaleLevelID]) END,
        [NumericValue] = CASE WHEN @NumericValue_Clear = 1 THEN NULL ELSE ISNULL(@NumericValue, [NumericValue]) END,
        [SampleAnswer] = ISNULL(@SampleAnswer, [SampleAnswer]),
        [Rationale] = ISNULL(@Rationale, [Rationale]),
        [Sequence] = ISNULL(@Sequence, [Sequence]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwRubricCriterionExamples] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwRubricCriterionExamples]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateRubricCriterionExample] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the RubricCriterionExample table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateRubricCriterionExample]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateRubricCriterionExample];
GO

CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateRubricCriterionExample
ON [${flyway:defaultSchema}].[RubricCriterionExample]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[RubricCriterionExample]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[RubricCriterionExample] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Rubric Criterion Examples */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateRubricCriterionExample] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Rubric Criterion Examples */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Rubric Criterion Examples
-- Item: spDeleteRubricCriterionExample
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR RubricCriterionExample
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteRubricCriterionExample]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteRubricCriterionExample];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteRubricCriterionExample]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[RubricCriterionExample]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteRubricCriterionExample] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Rubric Criterion Examples */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteRubricCriterionExample] TO [cdp_Developer], [cdp_Integration];

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd92aa7dc-65dd-445e-9f34-c7b9593230b8', 'E8387769-1B48-406D-AC4F-23E7F716AF06', 'IDX_AUTO_MJ_FKEY_RubricCriterionExample_RubricCriterionID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RubricCriterionExample_RubricCriterionID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '632109e2-130d-477c-b276-887ce4a4abfc', ei.[ID], '51FB643F-CD95-4310-8CA7-24C0A44810E7', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_RubricCriterionExample_RubricCriterionID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '5ae34ea4-8f3e-4e13-8dc2-4a6ea515708f', 'E8387769-1B48-406D-AC4F-23E7F716AF06', 'IDX_AUTO_MJ_FKEY_RubricCriterionExample_ScaleLevelID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RubricCriterionExample_ScaleLevelID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3dd590f6-54ce-4587-bf67-c39fb0a70d9b', ei.[ID], '09F2E335-6A12-4D0B-BE3A-9EC11B706043', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E8387769-1B48-406D-AC4F-23E7F716AF06' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_RubricCriterionExample_ScaleLevelID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
GO
