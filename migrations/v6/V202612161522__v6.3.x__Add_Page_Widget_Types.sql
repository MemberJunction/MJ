-- ============================================================================
-- MJ Pages — PageWidgetType Registry Table (v6.3.x)
-- ============================================================================
--
-- Adds ${flyway:defaultSchema}.PageWidgetType so Open Apps and extensions can
-- declaratively register first-class MJ Pages widget blocks (metadata, island
-- script/custom-element binding, prop schema, default props, optional Angular
-- config driver class, and conversion beacon event type).
--
-- Conventions (migrations/CLAUDE.md & guides/SCHEMA_AND_CODE_AUTHORING_GUIDE.md):
--   * Plain DDL + sp_addextendedproperty only (no existence guards).
--   * Every NVARCHAR column declares COLLATE SQL_Latin1_General_CP1_CI_AS.
--   * __mj_CreatedAt / __mj_UpdatedAt, base views, CRUD stored procedures, and
--     Entity/EntityField/EntityFieldValue metadata are owned by CodeGen.
-- ============================================================================

CREATE TABLE ${flyway:defaultSchema}.PageWidgetType (
    ID UNIQUEIDENTIFIER NOT NULL CONSTRAINT DF_PageWidgetType_ID DEFAULT NEWSEQUENTIALID(),
    Code NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    DisplayName NVARCHAR(200) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    Description NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    Category NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL CONSTRAINT DF_PageWidgetType_Category DEFAULT N'embed',
    Icon NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    IslandKind NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL CONSTRAINT DF_PageWidgetType_IslandKind DEFAULT N'custom',
    IslandScriptPath NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    CustomElementTag NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    PropsSchemaJSON NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    DefaultPropsJSON NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    ConfigDriverClass NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    ConversionEventType NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    Aliases NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    PackageName NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    Status NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL CONSTRAINT DF_PageWidgetType_Status DEFAULT N'Active',
    CONSTRAINT PK_PageWidgetType PRIMARY KEY CLUSTERED (ID),
    CONSTRAINT UQ_PageWidgetType_Code UNIQUE (Code),
    CONSTRAINT CK_PageWidgetType_Category CHECK (Category IN (N'layout', N'content', N'conversion', N'embed', N'navigation')),
    CONSTRAINT CK_PageWidgetType_IslandKind CHECK (IslandKind IN (N'form', N'checkout', N'widget', N'custom')),
    CONSTRAINT CK_PageWidgetType_Status CHECK (Status IN (N'Active', N'Deprecated'))
);
GO

-- ============================================================================
-- DESCRIPTIONS (MS_Description extended properties)
-- ============================================================================

EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Registry of external and Open App widget block types available in MJ Pages SSR rendering, AI page authoring, and Web Studio.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'PageWidgetType';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Canonical kebab-case block type code registered in BlockRegistry (for example event-registration).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'PageWidgetType', @level2type=N'COLUMN', @level2name=N'Code';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Human-friendly name shown in the Web Studio block palette and inspector.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'PageWidgetType', @level2type=N'COLUMN', @level2name=N'DisplayName';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional description of what the widget renders and when authors or AI agents should use it.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'PageWidgetType', @level2type=N'COLUMN', @level2name=N'Description';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Palette category grouping: layout, content, conversion, embed, or navigation.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'PageWidgetType', @level2type=N'COLUMN', @level2name=N'Category';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional Font Awesome icon class (for example fa-solid fa-calendar-check) rendered in the block palette.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'PageWidgetType', @level2type=N'COLUMN', @level2name=N'Icon';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Island hydration category emitted on mj-page-island: form, checkout, widget, or custom.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'PageWidgetType', @level2type=N'COLUMN', @level2name=N'IslandKind';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Relative path or allowlisted origin URL of the ES module script that hydrates this widget island.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'PageWidgetType', @level2type=N'COLUMN', @level2name=N'IslandScriptPath';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional custom element tag name (for example mj-event-registration) mounted inside the island.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'PageWidgetType', @level2type=N'COLUMN', @level2name=N'CustomElementTag';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'JSON object mapping prop names to BlockPropSchema definitions used for validation, sanitization, and fallback editor forms.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'PageWidgetType', @level2type=N'COLUMN', @level2name=N'PropsSchemaJSON';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional JSON object of default prop values applied when adding a new instance of this widget block.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'PageWidgetType', @level2type=N'COLUMN', @level2name=N'DefaultPropsJSON';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional MJ ClassFactory registration key for a custom BasePageWidgetConfigComponent inspector UI in Web Studio.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'PageWidgetType', @level2type=N'COLUMN', @level2name=N'ConfigDriverClass';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional default conversion engagement event type emitted by this widget (for example Form Submit, Checkout Start, or Widget Open).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'PageWidgetType', @level2type=N'COLUMN', @level2name=N'ConversionEventType';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional comma-separated alternate type names resolved to this widget in BlockRegistry.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'PageWidgetType', @level2type=N'COLUMN', @level2name=N'Aliases';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional npm package or Open App identifier that owns this widget type.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'PageWidgetType', @level2type=N'COLUMN', @level2name=N'PackageName';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Lifecycle status of the widget type: Active or Deprecated.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'PageWidgetType', @level2type=N'COLUMN', @level2name=N'Status';
GO























































-- ============================================================================
-- GENERATED CODE BELOW — DO NOT EDIT BY HAND
-- ============================================================================
-- Everything below this banner was generated by the MemberJunction CodeGen
-- tool for the new MJ: Page Widget Types entity (PageWidgetType table):
--   * Entity, ApplicationEntity, and EntityPermission metadata inserts
--   * __mj_CreatedAt / __mj_UpdatedAt columns and defaults
--   * EntityField inserts (with apply-time MAX(Sequence)+1)
--   * EntityUniqueKey, EntityIndex, EntityIndexField metadata inserts
--   * EntityFieldValue inserts and ValueListType updates from CHECK constraints
--   * vwPageWidgetTypes base view, spCreate/spUpdate/spDelete stored procedures,
--     trgUpdatePageWidgetType trigger, and database role permission grants
--
-- Unrelated fresh-install regenerations for pre-existing entities were
-- excluded per migrations/CLAUDE.md. If the hand-written DDL above changes,
-- re-run CodeGen and replace this entire generated section.
-- ============================================================================

/* SQL generated to create new entity MJ: Page Widget Types */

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
         '1a5cfb3f-c584-4258-a849-60784027f6be',
         'MJ: Page Widget Types',
         'Page Widget Types',
         'Registry of external and Open App widget block types available in MJ Pages SSR rendering, AI page authoring, and Web Studio.',
         NULL,
         'PageWidgetType',
         'vwPageWidgetTypes',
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

/* SQL generated to add entity MJ: Page Widget Types to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '1a5cfb3f-c584-4258-a849-60784027f6be', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: Page Widget Types for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('1a5cfb3f-c584-4258-a849-60784027f6be' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('1a5cfb3f-c584-4258-a849-60784027f6be' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Page Widget Types for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('1a5cfb3f-c584-4258-a849-60784027f6be' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('1a5cfb3f-c584-4258-a849-60784027f6be' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Page Widget Types for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('1a5cfb3f-c584-4258-a849-60784027f6be' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('1a5cfb3f-c584-4258-a849-60784027f6be' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.PageWidgetType */
ALTER TABLE [${flyway:defaultSchema}].[PageWidgetType] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.PageWidgetType */
UPDATE [${flyway:defaultSchema}].[PageWidgetType] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.PageWidgetType */
ALTER TABLE [${flyway:defaultSchema}].[PageWidgetType] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.PageWidgetType */
ALTER TABLE [${flyway:defaultSchema}].[PageWidgetType] ADD CONSTRAINT [DF___mj_PageWidgetType___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.PageWidgetType */
ALTER TABLE [${flyway:defaultSchema}].[PageWidgetType] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.PageWidgetType */
UPDATE [${flyway:defaultSchema}].[PageWidgetType] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.PageWidgetType */
ALTER TABLE [${flyway:defaultSchema}].[PageWidgetType] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.PageWidgetType */
ALTER TABLE [${flyway:defaultSchema}].[PageWidgetType] ADD CONSTRAINT [DF___mj_PageWidgetType___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to insert 18 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2183dea2-059c-47d7-be3a-d2abffde2d1a' OR (EntityID = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND Name = 'ID')) BEGIN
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
            '2183dea2-059c-47d7-be3a-d2abffde2d1a',
            '1A5CFB3F-C584-4258-A849-60784027F6BE', -- Entity: MJ: Page Widget Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '87283969-56f6-480b-bd12-7ab2571e2fab' OR (EntityID = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND Name = 'Code')) BEGIN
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
            '87283969-56f6-480b-bd12-7ab2571e2fab',
            '1A5CFB3F-C584-4258-A849-60784027F6BE', -- Entity: MJ: Page Widget Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE'),
            'Code',
            'Code',
            'Canonical kebab-case block type code registered in BlockRegistry (for example event-registration).',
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
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '40f801e5-5e1d-47ca-bf21-8582a352b763' OR (EntityID = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND Name = 'DisplayName')) BEGIN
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
            '40f801e5-5e1d-47ca-bf21-8582a352b763',
            '1A5CFB3F-C584-4258-A849-60784027F6BE', -- Entity: MJ: Page Widget Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE'),
            'DisplayName',
            'Display Name',
            'Human-friendly name shown in the Web Studio block palette and inspector.',
            'nvarchar',
            400,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f46b97ed-4d30-46ed-92d6-8a87d0d634d3' OR (EntityID = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND Name = 'Description')) BEGIN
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
            'f46b97ed-4d30-46ed-92d6-8a87d0d634d3',
            '1A5CFB3F-C584-4258-A849-60784027F6BE', -- Entity: MJ: Page Widget Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE'),
            'Description',
            'Description',
            'Optional description of what the widget renders and when authors or AI agents should use it.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a17e5b8c-24f8-451f-8c2e-7031d82e7441' OR (EntityID = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND Name = 'Category')) BEGIN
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
            'a17e5b8c-24f8-451f-8c2e-7031d82e7441',
            '1A5CFB3F-C584-4258-A849-60784027F6BE', -- Entity: MJ: Page Widget Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE'),
            'Category',
            'Category',
            'Palette category grouping: layout, content, conversion, embed, or navigation.',
            'nvarchar',
            100,
            0,
            0,
            0,
            'embed',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e97f63d4-d344-488b-b4c9-c10679570045' OR (EntityID = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND Name = 'Icon')) BEGIN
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
            'e97f63d4-d344-488b-b4c9-c10679570045',
            '1A5CFB3F-C584-4258-A849-60784027F6BE', -- Entity: MJ: Page Widget Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE'),
            'Icon',
            'Icon',
            'Optional Font Awesome icon class (for example fa-solid fa-calendar-check) rendered in the block palette.',
            'nvarchar',
            200,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c28ab69b-50a9-4043-8fe5-e0b8f22b29a0' OR (EntityID = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND Name = 'IslandKind')) BEGIN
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
            'c28ab69b-50a9-4043-8fe5-e0b8f22b29a0',
            '1A5CFB3F-C584-4258-A849-60784027F6BE', -- Entity: MJ: Page Widget Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE'),
            'IslandKind',
            'Island Kind',
            'Island hydration category emitted on mj-page-island: form, checkout, widget, or custom.',
            'nvarchar',
            60,
            0,
            0,
            0,
            'custom',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7aaab891-33d0-45d2-9355-15f355844f50' OR (EntityID = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND Name = 'IslandScriptPath')) BEGIN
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
            '7aaab891-33d0-45d2-9355-15f355844f50',
            '1A5CFB3F-C584-4258-A849-60784027F6BE', -- Entity: MJ: Page Widget Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE'),
            'IslandScriptPath',
            'Island Script Path',
            'Relative path or allowlisted origin URL of the ES module script that hydrates this widget island.',
            'nvarchar',
            1000,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7dc10c3b-d079-4b66-81da-f44dc38bd2d8' OR (EntityID = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND Name = 'CustomElementTag')) BEGIN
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
            '7dc10c3b-d079-4b66-81da-f44dc38bd2d8',
            '1A5CFB3F-C584-4258-A849-60784027F6BE', -- Entity: MJ: Page Widget Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE'),
            'CustomElementTag',
            'Custom Element Tag',
            'Optional custom element tag name (for example mj-event-registration) mounted inside the island.',
            'nvarchar',
            300,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4e266b6a-3b34-4e94-849f-1790c9b2720b' OR (EntityID = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND Name = 'PropsSchemaJSON')) BEGIN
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
            '4e266b6a-3b34-4e94-849f-1790c9b2720b',
            '1A5CFB3F-C584-4258-A849-60784027F6BE', -- Entity: MJ: Page Widget Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE'),
            'PropsSchemaJSON',
            'Props Schema JSON',
            'JSON object mapping prop names to BlockPropSchema definitions used for validation, sanitization, and fallback editor forms.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3b6e2ded-3436-4c7a-a243-9b9dc02f2c1e' OR (EntityID = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND Name = 'DefaultPropsJSON')) BEGIN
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
            '3b6e2ded-3436-4c7a-a243-9b9dc02f2c1e',
            '1A5CFB3F-C584-4258-A849-60784027F6BE', -- Entity: MJ: Page Widget Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE'),
            'DefaultPropsJSON',
            'Default Props JSON',
            'Optional JSON object of default prop values applied when adding a new instance of this widget block.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5d444b8a-fc35-467d-bcff-c3fd36e18bea' OR (EntityID = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND Name = 'ConfigDriverClass')) BEGIN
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
            '5d444b8a-fc35-467d-bcff-c3fd36e18bea',
            '1A5CFB3F-C584-4258-A849-60784027F6BE', -- Entity: MJ: Page Widget Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE'),
            'ConfigDriverClass',
            'Config Driver Class',
            'Optional MJ ClassFactory registration key for a custom BasePageWidgetConfigComponent inspector UI in Web Studio.',
            'nvarchar',
            510,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '088b38dd-c115-4cfb-9b5d-7faeb06cc363' OR (EntityID = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND Name = 'ConversionEventType')) BEGIN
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
            '088b38dd-c115-4cfb-9b5d-7faeb06cc363',
            '1A5CFB3F-C584-4258-A849-60784027F6BE', -- Entity: MJ: Page Widget Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE'),
            'ConversionEventType',
            'Conversion Event Type',
            'Optional default conversion engagement event type emitted by this widget (for example Form Submit, Checkout Start, or Widget Open).',
            'nvarchar',
            100,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '758bcba4-9938-4859-80fc-a253375546b2' OR (EntityID = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND Name = 'Aliases')) BEGIN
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
            '758bcba4-9938-4859-80fc-a253375546b2',
            '1A5CFB3F-C584-4258-A849-60784027F6BE', -- Entity: MJ: Page Widget Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE'),
            'Aliases',
            'Aliases',
            'Optional comma-separated alternate type names resolved to this widget in BlockRegistry.',
            'nvarchar',
            1000,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b5ee1946-746f-434a-a69f-2f18a2988c71' OR (EntityID = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND Name = 'PackageName')) BEGIN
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
            'b5ee1946-746f-434a-a69f-2f18a2988c71',
            '1A5CFB3F-C584-4258-A849-60784027F6BE', -- Entity: MJ: Page Widget Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE'),
            'PackageName',
            'Package Name',
            'Optional npm package or Open App identifier that owns this widget type.',
            'nvarchar',
            510,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '901e4373-1934-45bd-a1ea-b9fc8afcd619' OR (EntityID = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND Name = 'Status')) BEGIN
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
            '901e4373-1934-45bd-a1ea-b9fc8afcd619',
            '1A5CFB3F-C584-4258-A849-60784027F6BE', -- Entity: MJ: Page Widget Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE'),
            'Status',
            'Status',
            'Lifecycle status of the widget type: Active or Deprecated.',
            'nvarchar',
            60,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3a098961-2cc9-4286-a568-fa1159ba3b25' OR (EntityID = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND Name = '__mj_CreatedAt')) BEGIN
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
            '3a098961-2cc9-4286-a568-fa1159ba3b25',
            '1A5CFB3F-C584-4258-A849-60784027F6BE', -- Entity: MJ: Page Widget Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b8224f2b-829d-47c0-b9f2-41e0696c4573' OR (EntityID = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'b8224f2b-829d-47c0-b9f2-41e0696c4573',
            '1A5CFB3F-C584-4258-A849-60784027F6BE', -- Entity: MJ: Page Widget Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE'),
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
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('c409ffe5-3596-4753-ab3d-97dcf43010ea', '1A5CFB3F-C584-4258-A849-60784027F6BE', 'UQ_PageWidgetType_Code', 'Code', NULL);


/* SQL text to sync entity indexes for MJ: Page Widget Types */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '987afbb2-82fb-4386-9158-393651b59130', '1A5CFB3F-C584-4258-A849-60784027F6BE', 'PK_PageWidgetType', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND existing.[Name] = 'PK_PageWidgetType');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c83555b4-6d75-4b7c-889c-b35fde693cf6', ei.[ID], '2183DEA2-059C-47D7-BE3A-D2ABFFDE2D1A', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND ei.[Name] = 'PK_PageWidgetType' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '89a9e1ae-1b03-4516-96c9-8d021273ef0c', '1A5CFB3F-C584-4258-A849-60784027F6BE', 'UQ_PageWidgetType_Code', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND existing.[Name] = 'UQ_PageWidgetType_Code');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2dc26a6c-15c5-42ff-b94b-b09427c7e4f2', ei.[ID], '87283969-56F6-480B-BD12-7AB2571E2FAB', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND ei.[Name] = 'UQ_PageWidgetType_Code' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);


/* SQL text to sync 5 entity field value row(s) for entity field ID A17E5B8C-24F8-451F-8C2E-7031D82E7441 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('916ecb4e-39c4-40b7-b9d8-536c07c938fe', 'A17E5B8C-24F8-451F-8C2E-7031D82E7441', 1, 'content', 'content', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('261d7080-539a-4a91-b4b8-8faf7959f6d4', 'A17E5B8C-24F8-451F-8C2E-7031D82E7441', 2, 'conversion', 'conversion', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('198b8e95-2de4-4c4e-b0d3-08e8c35cbf97', 'A17E5B8C-24F8-451F-8C2E-7031D82E7441', 3, 'embed', 'embed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('0b69f189-b7cf-4f37-a2e3-50ad82867314', 'A17E5B8C-24F8-451F-8C2E-7031D82E7441', 4, 'layout', 'layout', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('3cec7651-3fd0-40f6-805b-bd1650c83ac5', 'A17E5B8C-24F8-451F-8C2E-7031D82E7441', 5, 'navigation', 'navigation', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID A17E5B8C-24F8-451F-8C2E-7031D82E7441 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='A17E5B8C-24F8-451F-8C2E-7031D82E7441';

/* SQL text to sync 4 entity field value row(s) for entity field ID C28AB69B-50A9-4043-8FE5-E0B8F22B29A0 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ef78dce1-920e-479f-9215-11bbe14a3f47', 'C28AB69B-50A9-4043-8FE5-E0B8F22B29A0', 1, 'checkout', 'checkout', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('32553ef9-1804-44b3-bd59-d203780314f4', 'C28AB69B-50A9-4043-8FE5-E0B8F22B29A0', 2, 'custom', 'custom', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('5afab695-8bae-4791-9742-098707bdae88', 'C28AB69B-50A9-4043-8FE5-E0B8F22B29A0', 3, 'form', 'form', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('09d01e4d-cecb-4c3c-8d32-d6a6dc03f2da', 'C28AB69B-50A9-4043-8FE5-E0B8F22B29A0', 4, 'widget', 'widget', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID C28AB69B-50A9-4043-8FE5-E0B8F22B29A0 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='C28AB69B-50A9-4043-8FE5-E0B8F22B29A0';

/* SQL text to sync 2 entity field value row(s) for entity field ID 901E4373-1934-45BD-A1EA-B9FC8AFCD619 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c157a21c-af06-4e1f-8105-600f06f839a9', '901E4373-1934-45BD-A1EA-B9FC8AFCD619', 1, 'Active', 'Active', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('7cdeaca4-ae23-409f-8c97-fe04af5407e7', '901E4373-1934-45BD-A1EA-B9FC8AFCD619', 2, 'Deprecated', 'Deprecated', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 901E4373-1934-45BD-A1EA-B9FC8AFCD619 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='901E4373-1934-45BD-A1EA-B9FC8AFCD619';


/* Index for Foreign Keys for PageWidgetType */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Page Widget Types
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------;

/* Base View SQL for MJ: Page Widget Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Page Widget Types
-- Item: vwPageWidgetTypes
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Page Widget Types
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  PageWidgetType
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwPageWidgetTypes]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwPageWidgetTypes];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwPageWidgetTypes]
AS
SELECT
    p.*
FROM
    [${flyway:defaultSchema}].[PageWidgetType] AS p
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwPageWidgetTypes] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Page Widget Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Page Widget Types
-- Item: Permissions for vwPageWidgetTypes
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwPageWidgetTypes] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Page Widget Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Page Widget Types
-- Item: spCreatePageWidgetType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR PageWidgetType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreatePageWidgetType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreatePageWidgetType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreatePageWidgetType]
    @ID uniqueidentifier = NULL,
    @Code nvarchar(100),
    @DisplayName nvarchar(200),
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @Category nvarchar(50) = NULL,
    @Icon_Clear bit = 0,
    @Icon nvarchar(100) = NULL,
    @IslandKind nvarchar(30) = NULL,
    @IslandScriptPath_Clear bit = 0,
    @IslandScriptPath nvarchar(500) = NULL,
    @CustomElementTag_Clear bit = 0,
    @CustomElementTag nvarchar(150) = NULL,
    @PropsSchemaJSON_Clear bit = 0,
    @PropsSchemaJSON nvarchar(MAX) = NULL,
    @DefaultPropsJSON_Clear bit = 0,
    @DefaultPropsJSON nvarchar(MAX) = NULL,
    @ConfigDriverClass_Clear bit = 0,
    @ConfigDriverClass nvarchar(255) = NULL,
    @ConversionEventType_Clear bit = 0,
    @ConversionEventType nvarchar(50) = NULL,
    @Aliases_Clear bit = 0,
    @Aliases nvarchar(500) = NULL,
    @PackageName_Clear bit = 0,
    @PackageName nvarchar(255) = NULL,
    @Status nvarchar(30) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[PageWidgetType]
            (
                [ID],
                [Code],
                [DisplayName],
                [Description],
                [Category],
                [Icon],
                [IslandKind],
                [IslandScriptPath],
                [CustomElementTag],
                [PropsSchemaJSON],
                [DefaultPropsJSON],
                [ConfigDriverClass],
                [ConversionEventType],
                [Aliases],
                [PackageName],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Code,
                @DisplayName,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@Category, 'embed'),
                CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, NULL) END,
                ISNULL(@IslandKind, 'custom'),
                CASE WHEN @IslandScriptPath_Clear = 1 THEN NULL ELSE ISNULL(@IslandScriptPath, NULL) END,
                CASE WHEN @CustomElementTag_Clear = 1 THEN NULL ELSE ISNULL(@CustomElementTag, NULL) END,
                CASE WHEN @PropsSchemaJSON_Clear = 1 THEN NULL ELSE ISNULL(@PropsSchemaJSON, NULL) END,
                CASE WHEN @DefaultPropsJSON_Clear = 1 THEN NULL ELSE ISNULL(@DefaultPropsJSON, NULL) END,
                CASE WHEN @ConfigDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@ConfigDriverClass, NULL) END,
                CASE WHEN @ConversionEventType_Clear = 1 THEN NULL ELSE ISNULL(@ConversionEventType, NULL) END,
                CASE WHEN @Aliases_Clear = 1 THEN NULL ELSE ISNULL(@Aliases, NULL) END,
                CASE WHEN @PackageName_Clear = 1 THEN NULL ELSE ISNULL(@PackageName, NULL) END,
                ISNULL(@Status, 'Active')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[PageWidgetType]
            (
                [Code],
                [DisplayName],
                [Description],
                [Category],
                [Icon],
                [IslandKind],
                [IslandScriptPath],
                [CustomElementTag],
                [PropsSchemaJSON],
                [DefaultPropsJSON],
                [ConfigDriverClass],
                [ConversionEventType],
                [Aliases],
                [PackageName],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Code,
                @DisplayName,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@Category, 'embed'),
                CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, NULL) END,
                ISNULL(@IslandKind, 'custom'),
                CASE WHEN @IslandScriptPath_Clear = 1 THEN NULL ELSE ISNULL(@IslandScriptPath, NULL) END,
                CASE WHEN @CustomElementTag_Clear = 1 THEN NULL ELSE ISNULL(@CustomElementTag, NULL) END,
                CASE WHEN @PropsSchemaJSON_Clear = 1 THEN NULL ELSE ISNULL(@PropsSchemaJSON, NULL) END,
                CASE WHEN @DefaultPropsJSON_Clear = 1 THEN NULL ELSE ISNULL(@DefaultPropsJSON, NULL) END,
                CASE WHEN @ConfigDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@ConfigDriverClass, NULL) END,
                CASE WHEN @ConversionEventType_Clear = 1 THEN NULL ELSE ISNULL(@ConversionEventType, NULL) END,
                CASE WHEN @Aliases_Clear = 1 THEN NULL ELSE ISNULL(@Aliases, NULL) END,
                CASE WHEN @PackageName_Clear = 1 THEN NULL ELSE ISNULL(@PackageName, NULL) END,
                ISNULL(@Status, 'Active')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwPageWidgetTypes] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreatePageWidgetType] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Page Widget Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreatePageWidgetType] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Page Widget Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Page Widget Types
-- Item: spUpdatePageWidgetType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR PageWidgetType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdatePageWidgetType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdatePageWidgetType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdatePageWidgetType]
    @ID uniqueidentifier,
    @Code nvarchar(100) = NULL,
    @DisplayName nvarchar(200) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @Category nvarchar(50) = NULL,
    @Icon_Clear bit = 0,
    @Icon nvarchar(100) = NULL,
    @IslandKind nvarchar(30) = NULL,
    @IslandScriptPath_Clear bit = 0,
    @IslandScriptPath nvarchar(500) = NULL,
    @CustomElementTag_Clear bit = 0,
    @CustomElementTag nvarchar(150) = NULL,
    @PropsSchemaJSON_Clear bit = 0,
    @PropsSchemaJSON nvarchar(MAX) = NULL,
    @DefaultPropsJSON_Clear bit = 0,
    @DefaultPropsJSON nvarchar(MAX) = NULL,
    @ConfigDriverClass_Clear bit = 0,
    @ConfigDriverClass nvarchar(255) = NULL,
    @ConversionEventType_Clear bit = 0,
    @ConversionEventType nvarchar(50) = NULL,
    @Aliases_Clear bit = 0,
    @Aliases nvarchar(500) = NULL,
    @PackageName_Clear bit = 0,
    @PackageName nvarchar(255) = NULL,
    @Status nvarchar(30) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[PageWidgetType]
    SET
        [Code] = ISNULL(@Code, [Code]),
        [DisplayName] = ISNULL(@DisplayName, [DisplayName]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [Category] = ISNULL(@Category, [Category]),
        [Icon] = CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, [Icon]) END,
        [IslandKind] = ISNULL(@IslandKind, [IslandKind]),
        [IslandScriptPath] = CASE WHEN @IslandScriptPath_Clear = 1 THEN NULL ELSE ISNULL(@IslandScriptPath, [IslandScriptPath]) END,
        [CustomElementTag] = CASE WHEN @CustomElementTag_Clear = 1 THEN NULL ELSE ISNULL(@CustomElementTag, [CustomElementTag]) END,
        [PropsSchemaJSON] = CASE WHEN @PropsSchemaJSON_Clear = 1 THEN NULL ELSE ISNULL(@PropsSchemaJSON, [PropsSchemaJSON]) END,
        [DefaultPropsJSON] = CASE WHEN @DefaultPropsJSON_Clear = 1 THEN NULL ELSE ISNULL(@DefaultPropsJSON, [DefaultPropsJSON]) END,
        [ConfigDriverClass] = CASE WHEN @ConfigDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@ConfigDriverClass, [ConfigDriverClass]) END,
        [ConversionEventType] = CASE WHEN @ConversionEventType_Clear = 1 THEN NULL ELSE ISNULL(@ConversionEventType, [ConversionEventType]) END,
        [Aliases] = CASE WHEN @Aliases_Clear = 1 THEN NULL ELSE ISNULL(@Aliases, [Aliases]) END,
        [PackageName] = CASE WHEN @PackageName_Clear = 1 THEN NULL ELSE ISNULL(@PackageName, [PackageName]) END,
        [Status] = ISNULL(@Status, [Status]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwPageWidgetTypes] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwPageWidgetTypes]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdatePageWidgetType] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the PageWidgetType table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdatePageWidgetType]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdatePageWidgetType];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdatePageWidgetType
ON [${flyway:defaultSchema}].[PageWidgetType]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[PageWidgetType]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[PageWidgetType] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Page Widget Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdatePageWidgetType] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Page Widget Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Page Widget Types
-- Item: spDeletePageWidgetType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR PageWidgetType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeletePageWidgetType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeletePageWidgetType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeletePageWidgetType]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[PageWidgetType]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeletePageWidgetType] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Page Widget Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeletePageWidgetType] TO [cdp_Developer], [cdp_Integration];

