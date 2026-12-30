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
--
-- Contains Entity, EntityField, EntityFieldValue, EntityRelationship,
-- EntityIndex, EntityPermission, EntitySetting, base view, CRUD stored
-- procedures, timestamp trigger, and FK index DDL for:
--   - MJ: Rubric Criterion Examples (new table)
--   - MJ: Split Tests.TargetKind (Form value-list update)
-- (Unrelated fresh-install regenerations excluded.)
