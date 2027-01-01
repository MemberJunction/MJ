-- =============================================================================
-- MemberJunction Cross-App Projects — Platform Additive Schema Migration
-- (SQL Server 2022)
--
-- Approved spec & locked addendum:
--   1. Project.Instructions NVARCHAR(MAX) NULL
--   2. ProjectLinkType lookup table (seeded via metadata/project-link-types/)
--   3. ProjectRecordLink universal polymorphic link table + composite indexes
--   4. AIAgentUserPolicy.ProjectScopeMode NVARCHAR(20) NOT NULL DEFAULT ('All')
--      CHECK ('All' | 'Include' | 'Exclude')
--   5. AIAgentUserPolicyProject join table (ON DELETE CASCADE on Policy & Project)
--
-- Conventions strictly enforced:
--   - ZERO hand-written __mj_CreatedAt / __mj_UpdatedAt columns (CodeGen owns them).
--   - ZERO single-column FK indexes (CodeGen owns IDX_AUTO_MJ_FKEY_*).
--   - Plain DDL + sys.sp_addextendedproperty only (no IF OBJECT_ID guards).
--   - COLLATE SQL_Latin1_General_CP1_CI_AS on every NVARCHAR column.
--   - UNIQUEIDENTIFIER PKs with DEFAULT (NEWSEQUENTIALID()).
-- =============================================================================

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

-- -----------------------------------------------------------------------------
-- 1. Project: additive AI / Chief of Staff context column
-- -----------------------------------------------------------------------------
ALTER TABLE [${flyway:defaultSchema}].[Project]
ADD [Instructions] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL;
GO

EXEC sys.sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional persistent instructions, domain context, goals, and guardrails for this project. Automatically injected into AI Chat, Chief of Staff, and Sage sessions scoped to the project.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'Project',
    @level2type = N'COLUMN', @level2name = N'Instructions';
GO

-- -----------------------------------------------------------------------------
-- 2. ProjectLinkType (MJ: Project Link Types) — Seeded Lookup Table
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[ProjectLinkType] (
    [ID]               UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_ProjectLinkType_ID] DEFAULT (NEWSEQUENTIALID()),
    [Name]             NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Description]      NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Icon]             NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Color]            NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [DefaultSortOrder] INT NOT NULL
        CONSTRAINT [DF_ProjectLinkType_DefaultSortOrder] DEFAULT (100),
    [IsActive]         BIT NOT NULL
        CONSTRAINT [DF_ProjectLinkType_IsActive] DEFAULT (1),
    CONSTRAINT [PK_ProjectLinkType] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_ProjectLinkType_Name] UNIQUE NONCLUSTERED ([Name])
);
GO

EXEC sys.sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Extensible lookup table classifying the semantic role of a record linked to a Project (e.g., Member, Deliverable, Reference, Source, Output). Seeded via metadata/project-link-types/.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ProjectLinkType';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Unique canonical name of the project link type (e.g., Member, Deliverable, Reference, Source, Output).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ProjectLinkType',
    @level2type = N'COLUMN', @level2name = N'Name';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Human-readable description explaining when to assign this link type.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ProjectLinkType',
    @level2type = N'COLUMN', @level2name = N'Description';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional Font Awesome icon class rendered on link type badges (e.g., fa-solid fa-flag-checkered).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ProjectLinkType',
    @level2type = N'COLUMN', @level2name = N'Icon';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional semantic color key or CSS token hint for link type pill styling.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ProjectLinkType',
    @level2type = N'COLUMN', @level2name = N'Color';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Default display ordering for this link type in pickers and grouped project views.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ProjectLinkType',
    @level2type = N'COLUMN', @level2name = N'DefaultSortOrder';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Indicates whether this link type is available for new project record links.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ProjectLinkType',
    @level2type = N'COLUMN', @level2name = N'IsActive';
GO

-- -----------------------------------------------------------------------------
-- 3. ProjectRecordLink (MJ: Project Record Links) — Universal Polymorphic Link
-- -----------------------------------------------------------------------------
CREATE TABLE [${flyway:defaultSchema}].[ProjectRecordLink] (
    [ID]                UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_ProjectRecordLink_ID] DEFAULT (NEWSEQUENTIALID()),
    [ProjectID]         UNIQUEIDENTIFIER NOT NULL,
    [EntityID]          UNIQUEIDENTIFIER NOT NULL,
    [RecordID]          NVARCHAR(750) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [ProjectLinkTypeID] UNIQUEIDENTIFIER NULL,
    [DisplayLabel]      NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [IsPinned]          BIT NOT NULL
        CONSTRAINT [DF_ProjectRecordLink_IsPinned] DEFAULT (0),
    [SortOrder]         INT NOT NULL
        CONSTRAINT [DF_ProjectRecordLink_SortOrder] DEFAULT (100),
    [AddedByUserID]     UNIQUEIDENTIFIER NULL,
    [Notes]             NVARCHAR(1000) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    CONSTRAINT [PK_ProjectRecordLink] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_ProjectRecordLink_Project_Entity_Record]
        UNIQUE NONCLUSTERED ([ProjectID], [EntityID], [RecordID]),
    CONSTRAINT [FK_ProjectRecordLink_Project]
        FOREIGN KEY ([ProjectID]) REFERENCES [${flyway:defaultSchema}].[Project]([ID]),
    CONSTRAINT [FK_ProjectRecordLink_Entity]
        FOREIGN KEY ([EntityID]) REFERENCES [${flyway:defaultSchema}].[Entity]([ID]),
    CONSTRAINT [FK_ProjectRecordLink_ProjectLinkType]
        FOREIGN KEY ([ProjectLinkTypeID]) REFERENCES [${flyway:defaultSchema}].[ProjectLinkType]([ID]),
    CONSTRAINT [FK_ProjectRecordLink_AddedByUser]
        FOREIGN KEY ([AddedByUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID])
);
GO

-- Composite read-path indexes (single-column FK indexes are generated by MJ CodeGen)
CREATE NONCLUSTERED INDEX [IDX_ProjectRecordLink_Project_Pinned_Sort]
    ON [${flyway:defaultSchema}].[ProjectRecordLink] ([ProjectID], [IsPinned] DESC, [SortOrder] ASC)
    INCLUDE ([EntityID], [RecordID], [ProjectLinkTypeID], [DisplayLabel]);
GO

CREATE NONCLUSTERED INDEX [IDX_ProjectRecordLink_Entity_Record]
    ON [${flyway:defaultSchema}].[ProjectRecordLink] ([EntityID], [RecordID])
    INCLUDE ([ProjectID], [ProjectLinkTypeID], [IsPinned]);
GO

EXEC sys.sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Universal polymorphic link table associating any record from any MJ or downstream BizApp entity with an MJ: Projects workspace, without requiring per-entity registration.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ProjectRecordLink';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Primary key value (single GUID/scalar or concatenated composite key) of the linked record within the entity identified by EntityID.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ProjectRecordLink',
    @level2type = N'COLUMN', @level2name = N'RecordID';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional display label override or cached title shown in Project Hub cards when the user customizes the link title or before full record hydration.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ProjectRecordLink',
    @level2type = N'COLUMN', @level2name = N'DisplayLabel';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'When true, pins this item to the top of the Project Hub and Single Project Widget highlights.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ProjectRecordLink',
    @level2type = N'COLUMN', @level2name = N'IsPinned';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Manual display sort order within the project (lower values sort first; default 100).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ProjectRecordLink',
    @level2type = N'COLUMN', @level2name = N'SortOrder';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional contextual note explaining why this record belongs to the project.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ProjectRecordLink',
    @level2type = N'COLUMN', @level2name = N'Notes';
GO

-- -----------------------------------------------------------------------------
-- 4. AIAgentUserPolicy: ProjectScopeMode + AIAgentUserPolicyProject join table
-- -----------------------------------------------------------------------------
ALTER TABLE [${flyway:defaultSchema}].[AIAgentUserPolicy]
ADD [ProjectScopeMode] NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
    CONSTRAINT [DF_AIAgentUserPolicy_ProjectScopeMode] DEFAULT (N'All'),
    CONSTRAINT [CK_AIAgentUserPolicy_ProjectScopeMode]
    CHECK ([ProjectScopeMode] IN (N'All', N'Include', N'Exclude'));
GO

EXEC sys.sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Controls which Projects this agent may access on behalf of the user: All (every project accessible to the user, default), Include (only projects listed in AIAgentUserPolicyProject), or Exclude (all accessible projects except those listed in AIAgentUserPolicyProject).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentUserPolicy',
    @level2type = N'COLUMN', @level2name = N'ProjectScopeMode';
GO

CREATE TABLE [${flyway:defaultSchema}].[AIAgentUserPolicyProject] (
    [ID]                  UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_AIAgentUserPolicyProject_ID] DEFAULT (NEWSEQUENTIALID()),
    [AIAgentUserPolicyID] UNIQUEIDENTIFIER NOT NULL,
    [ProjectID]           UNIQUEIDENTIFIER NOT NULL,
    CONSTRAINT [PK_AIAgentUserPolicyProject] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_AIAgentUserPolicyProject_Policy]
        FOREIGN KEY ([AIAgentUserPolicyID])
        REFERENCES [${flyway:defaultSchema}].[AIAgentUserPolicy]([ID]) ON DELETE CASCADE,
    CONSTRAINT [FK_AIAgentUserPolicyProject_Project]
        FOREIGN KEY ([ProjectID])
        REFERENCES [${flyway:defaultSchema}].[Project]([ID]) ON DELETE CASCADE,
    CONSTRAINT [UQ_AIAgentUserPolicyProject_Policy_Project]
        UNIQUE NONCLUSTERED ([AIAgentUserPolicyID], [ProjectID])
);
GO

EXEC sys.sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Join table listing the specific Projects included or excluded by an AIAgentUserPolicy when ProjectScopeMode is Include or Exclude.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'AIAgentUserPolicyProject';
GO






















































-- =============================================================================
-- GENERATED BY MemberJunction CodeGen — DO NOT EDIT BY HAND
-- =============================================================================
-- Everything below this banner was produced by MemberJunction CodeGen for the
-- five tables added or modified above (Project, ProjectLinkType,
-- ProjectRecordLink, AIAgentUserPolicy, and AIAgentUserPolicyProject):
--   - New Entity, ApplicationEntity, and Developer/Integration EntityPermission
--     registrations (MJ: Project Link Types, MJ: Project Record Links,
--     MJ: AI Agent User Policy Projects)
--   - __mj_CreatedAt / __mj_UpdatedAt columns and update triggers
--   - EntityField inserts (apply-time MAX(Sequence)+1)
--   - EntityUniqueKey, EntityIndex, EntityRelationship, and EntityFieldValue /
--     ValueListType sync (AIAgentUserPolicy.ProjectScopeMode)
--   - Auto-generated FK indexes, base views, hierarchy functions, spCreate /
--     spUpdate / spDelete procedures, and role permissions
-- Unrelated base-DB regenerations were excluded.
-- If the hand-written DDL above changes, re-run CodeGen and replace this entire
-- generated section.
-- =============================================================================

/* SQL generated to create new entity MJ: Project Link Types */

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
         'd4ca970d-a377-4143-bd33-7905e84760dc',
         'MJ: Project Link Types',
         'Project Link Types',
         'Extensible lookup table classifying the semantic role of a record linked to a Project (e.g., Member, Deliverable, Reference, Source, Output). Seeded via metadata/project-link-types/.',
         NULL,
         'ProjectLinkType',
         'vwProjectLinkTypes',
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

/* SQL generated to add entity MJ: Project Link Types to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'd4ca970d-a377-4143-bd33-7905e84760dc', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Project Link Types for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('d4ca970d-a377-4143-bd33-7905e84760dc' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('d4ca970d-a377-4143-bd33-7905e84760dc' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Project Link Types for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('d4ca970d-a377-4143-bd33-7905e84760dc' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('d4ca970d-a377-4143-bd33-7905e84760dc' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Project Record Links */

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
         '08732213-770c-42e7-acee-554d7a60fcff',
         'MJ: Project Record Links',
         'Project Record Links',
         'Universal polymorphic link table associating any record from any MJ or downstream BizApp entity with an MJ: Projects workspace, without requiring per-entity registration.',
         NULL,
         'ProjectRecordLink',
         'vwProjectRecordLinks',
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

/* SQL generated to add entity MJ: Project Record Links to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '08732213-770c-42e7-acee-554d7a60fcff', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Project Record Links for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('08732213-770c-42e7-acee-554d7a60fcff' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('08732213-770c-42e7-acee-554d7a60fcff' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Project Record Links for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('08732213-770c-42e7-acee-554d7a60fcff' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('08732213-770c-42e7-acee-554d7a60fcff' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: AI Agent User Policy Projects */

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
         '813f4d79-0d13-42aa-98a7-4dcb3898e4da',
         'MJ: AI Agent User Policy Projects',
         'AI Agent User Policy Projects',
         'Join table listing the specific Projects included or excluded by an AIAgentUserPolicy when ProjectScopeMode is Include or Exclude.',
         NULL,
         'AIAgentUserPolicyProject',
         'vwAIAgentUserPolicyProjects',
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

/* SQL generated to add entity MJ: AI Agent User Policy Projects to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '813f4d79-0d13-42aa-98a7-4dcb3898e4da', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: AI Agent User Policy Projects for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('813f4d79-0d13-42aa-98a7-4dcb3898e4da' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('813f4d79-0d13-42aa-98a7-4dcb3898e4da' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: AI Agent User Policy Projects for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('813f4d79-0d13-42aa-98a7-4dcb3898e4da' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('813f4d79-0d13-42aa-98a7-4dcb3898e4da' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIAgentUserPolicyProject */
ALTER TABLE [${flyway:defaultSchema}].[AIAgentUserPolicyProject] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIAgentUserPolicyProject */
UPDATE [${flyway:defaultSchema}].[AIAgentUserPolicyProject] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIAgentUserPolicyProject */
ALTER TABLE [${flyway:defaultSchema}].[AIAgentUserPolicyProject] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIAgentUserPolicyProject */
ALTER TABLE [${flyway:defaultSchema}].[AIAgentUserPolicyProject] ADD CONSTRAINT [DF___mj_AIAgentUserPolicyProject___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIAgentUserPolicyProject */
ALTER TABLE [${flyway:defaultSchema}].[AIAgentUserPolicyProject] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIAgentUserPolicyProject */
UPDATE [${flyway:defaultSchema}].[AIAgentUserPolicyProject] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIAgentUserPolicyProject */
ALTER TABLE [${flyway:defaultSchema}].[AIAgentUserPolicyProject] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIAgentUserPolicyProject */
ALTER TABLE [${flyway:defaultSchema}].[AIAgentUserPolicyProject] ADD CONSTRAINT [DF___mj_AIAgentUserPolicyProject___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProjectRecordLink */
ALTER TABLE [${flyway:defaultSchema}].[ProjectRecordLink] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProjectRecordLink */
UPDATE [${flyway:defaultSchema}].[ProjectRecordLink] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProjectRecordLink */
ALTER TABLE [${flyway:defaultSchema}].[ProjectRecordLink] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProjectRecordLink */
ALTER TABLE [${flyway:defaultSchema}].[ProjectRecordLink] ADD CONSTRAINT [DF___mj_ProjectRecordLink___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProjectRecordLink */
ALTER TABLE [${flyway:defaultSchema}].[ProjectRecordLink] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProjectRecordLink */
UPDATE [${flyway:defaultSchema}].[ProjectRecordLink] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProjectRecordLink */
ALTER TABLE [${flyway:defaultSchema}].[ProjectRecordLink] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProjectRecordLink */
ALTER TABLE [${flyway:defaultSchema}].[ProjectRecordLink] ADD CONSTRAINT [DF___mj_ProjectRecordLink___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProjectLinkType */
ALTER TABLE [${flyway:defaultSchema}].[ProjectLinkType] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProjectLinkType */
UPDATE [${flyway:defaultSchema}].[ProjectLinkType] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProjectLinkType */
ALTER TABLE [${flyway:defaultSchema}].[ProjectLinkType] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProjectLinkType */
ALTER TABLE [${flyway:defaultSchema}].[ProjectLinkType] ADD CONSTRAINT [DF___mj_ProjectLinkType___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProjectLinkType */
ALTER TABLE [${flyway:defaultSchema}].[ProjectLinkType] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProjectLinkType */
UPDATE [${flyway:defaultSchema}].[ProjectLinkType] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProjectLinkType */
ALTER TABLE [${flyway:defaultSchema}].[ProjectLinkType] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProjectLinkType */
ALTER TABLE [${flyway:defaultSchema}].[ProjectLinkType] ADD CONSTRAINT [DF___mj_ProjectLinkType___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to insert 28 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7eb8f634-d565-4c94-91ed-789542d10406' OR (EntityID = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA' AND Name = 'ID')) BEGIN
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
            '7eb8f634-d565-4c94-91ed-789542d10406',
            '813F4D79-0D13-42AA-98A7-4DCB3898E4DA', -- Entity: MJ: AI Agent User Policy Projects
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7bf812a4-510a-47c4-a8ea-f6d9d938c1b8' OR (EntityID = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA' AND Name = 'AIAgentUserPolicyID')) BEGIN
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
            '7bf812a4-510a-47c4-a8ea-f6d9d938c1b8',
            '813F4D79-0D13-42AA-98A7-4DCB3898E4DA', -- Entity: MJ: AI Agent User Policy Projects
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA'),
            'AIAgentUserPolicyID',
            'AI Agent User Policy ID',
            NULL,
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
            '62925804-D598-45A7-A338-B2604AE96F11',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4d22e6db-ffad-4fa5-b707-9e863ee0b1e6' OR (EntityID = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA' AND Name = 'ProjectID')) BEGIN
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
            '4d22e6db-ffad-4fa5-b707-9e863ee0b1e6',
            '813F4D79-0D13-42AA-98A7-4DCB3898E4DA', -- Entity: MJ: AI Agent User Policy Projects
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA'),
            'ProjectID',
            'Project ID',
            NULL,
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
            'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b0de2454-eb00-4bf1-8fe4-0efa1511b51d' OR (EntityID = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA' AND Name = '__mj_CreatedAt')) BEGIN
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
            'b0de2454-eb00-4bf1-8fe4-0efa1511b51d',
            '813F4D79-0D13-42AA-98A7-4DCB3898E4DA', -- Entity: MJ: AI Agent User Policy Projects
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA'),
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e57b0b34-4477-4dd4-882a-d531df945c83' OR (EntityID = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'e57b0b34-4477-4dd4-882a-d531df945c83',
            '813F4D79-0D13-42AA-98A7-4DCB3898E4DA', -- Entity: MJ: AI Agent User Policy Projects
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA'),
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '865a4f2f-0e56-4205-bed1-b454b88795b1' OR (EntityID = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND Name = 'ID')) BEGIN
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
            '865a4f2f-0e56-4205-bed1-b454b88795b1',
            '08732213-770C-42E7-ACEE-554D7A60FCFF', -- Entity: MJ: Project Record Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c6963f26-82e6-4648-beef-438a63244a39' OR (EntityID = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND Name = 'ProjectID')) BEGIN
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
            'c6963f26-82e6-4648-beef-438a63244a39',
            '08732213-770C-42E7-ACEE-554D7A60FCFF', -- Entity: MJ: Project Record Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF'),
            'ProjectID',
            'Project ID',
            NULL,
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
            'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'dcd93852-0e1e-4755-bced-34dd4630050b' OR (EntityID = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND Name = 'EntityID')) BEGIN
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
            'dcd93852-0e1e-4755-bced-34dd4630050b',
            '08732213-770C-42E7-ACEE-554D7A60FCFF', -- Entity: MJ: Project Record Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF'),
            'EntityID',
            'Entity ID',
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f43ff0fa-8dfd-4dc0-8a11-6e19803556fc' OR (EntityID = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND Name = 'RecordID')) BEGIN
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
            'f43ff0fa-8dfd-4dc0-8a11-6e19803556fc',
            '08732213-770C-42E7-ACEE-554D7A60FCFF', -- Entity: MJ: Project Record Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF'),
            'RecordID',
            'Record ID',
            'Primary key value (single GUID/scalar or concatenated composite key) of the linked record within the entity identified by EntityID.',
            'nvarchar',
            1500,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5496f5ed-8773-4395-9a73-9f0b2045e32b' OR (EntityID = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND Name = 'ProjectLinkTypeID')) BEGIN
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
            '5496f5ed-8773-4395-9a73-9f0b2045e32b',
            '08732213-770C-42E7-ACEE-554D7A60FCFF', -- Entity: MJ: Project Record Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF'),
            'ProjectLinkTypeID',
            'Project Link Type ID',
            NULL,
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
            'D4CA970D-A377-4143-BD33-7905E84760DC',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b0e5523c-0a92-4511-a3ed-45f326ed2319' OR (EntityID = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND Name = 'DisplayLabel')) BEGIN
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
            'b0e5523c-0a92-4511-a3ed-45f326ed2319',
            '08732213-770C-42E7-ACEE-554D7A60FCFF', -- Entity: MJ: Project Record Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF'),
            'DisplayLabel',
            'Display Label',
            'Optional display label override or cached title shown in Project Hub cards when the user customizes the link title or before full record hydration.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9b022d60-0395-45be-8b03-f71e8b6a044d' OR (EntityID = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND Name = 'IsPinned')) BEGIN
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
            '9b022d60-0395-45be-8b03-f71e8b6a044d',
            '08732213-770C-42E7-ACEE-554D7A60FCFF', -- Entity: MJ: Project Record Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF'),
            'IsPinned',
            'Is Pinned',
            'When true, pins this item to the top of the Project Hub and Single Project Widget highlights.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd073bb81-9260-47ef-9d89-fe2ca6efca9e' OR (EntityID = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND Name = 'SortOrder')) BEGIN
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
            'd073bb81-9260-47ef-9d89-fe2ca6efca9e',
            '08732213-770C-42E7-ACEE-554D7A60FCFF', -- Entity: MJ: Project Record Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF'),
            'SortOrder',
            'Sort Order',
            'Manual display sort order within the project (lower values sort first; default 100).',
            'int',
            4,
            10,
            0,
            0,
            '(100)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2738bc77-da84-4f6a-94a3-3ec239f89dcd' OR (EntityID = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND Name = 'AddedByUserID')) BEGIN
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
            '2738bc77-da84-4f6a-94a3-3ec239f89dcd',
            '08732213-770C-42E7-ACEE-554D7A60FCFF', -- Entity: MJ: Project Record Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF'),
            'AddedByUserID',
            'Added By User ID',
            NULL,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6ca934f0-bcd3-4649-9292-cf6ac61fa1a3' OR (EntityID = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND Name = 'Notes')) BEGIN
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
            '6ca934f0-bcd3-4649-9292-cf6ac61fa1a3',
            '08732213-770C-42E7-ACEE-554D7A60FCFF', -- Entity: MJ: Project Record Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF'),
            'Notes',
            'Notes',
            'Optional contextual note explaining why this record belongs to the project.',
            'nvarchar',
            2000,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fac65c94-e415-4c56-8f7c-02014b557d17' OR (EntityID = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND Name = '__mj_CreatedAt')) BEGIN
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
            'fac65c94-e415-4c56-8f7c-02014b557d17',
            '08732213-770C-42E7-ACEE-554D7A60FCFF', -- Entity: MJ: Project Record Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b624a5ca-4906-4a32-b4b0-be705f4952c8' OR (EntityID = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'b624a5ca-4906-4a32-b4b0-be705f4952c8',
            '08732213-770C-42E7-ACEE-554D7A60FCFF', -- Entity: MJ: Project Record Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '77a7bb2a-e985-429f-a189-475146ccbfd8' OR (EntityID = 'D4CA970D-A377-4143-BD33-7905E84760DC' AND Name = 'ID')) BEGIN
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
            '77a7bb2a-e985-429f-a189-475146ccbfd8',
            'D4CA970D-A377-4143-BD33-7905E84760DC', -- Entity: MJ: Project Link Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D4CA970D-A377-4143-BD33-7905E84760DC'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4d612209-7215-4f9d-8f6d-6e58a8b95d9d' OR (EntityID = 'D4CA970D-A377-4143-BD33-7905E84760DC' AND Name = 'Name')) BEGIN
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
            '4d612209-7215-4f9d-8f6d-6e58a8b95d9d',
            'D4CA970D-A377-4143-BD33-7905E84760DC', -- Entity: MJ: Project Link Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D4CA970D-A377-4143-BD33-7905E84760DC'),
            'Name',
            'Name',
            'Unique canonical name of the project link type (e.g., Member, Deliverable, Reference, Source, Output).',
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
            1,
            1,
            0,
            1,
            0,
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd3feb12a-937d-49fa-8779-119dd51e8f6b' OR (EntityID = 'D4CA970D-A377-4143-BD33-7905E84760DC' AND Name = 'Description')) BEGIN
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
            'd3feb12a-937d-49fa-8779-119dd51e8f6b',
            'D4CA970D-A377-4143-BD33-7905E84760DC', -- Entity: MJ: Project Link Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D4CA970D-A377-4143-BD33-7905E84760DC'),
            'Description',
            'Description',
            'Human-readable description explaining when to assign this link type.',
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '39574158-8a0b-46c2-8ba7-61594660def0' OR (EntityID = 'D4CA970D-A377-4143-BD33-7905E84760DC' AND Name = 'Icon')) BEGIN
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
            '39574158-8a0b-46c2-8ba7-61594660def0',
            'D4CA970D-A377-4143-BD33-7905E84760DC', -- Entity: MJ: Project Link Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D4CA970D-A377-4143-BD33-7905E84760DC'),
            'Icon',
            'Icon',
            'Optional Font Awesome icon class rendered on link type badges (e.g., fa-solid fa-flag-checkered).',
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'cba786e9-0f16-4ca8-8fdc-2e152ced74aa' OR (EntityID = 'D4CA970D-A377-4143-BD33-7905E84760DC' AND Name = 'Color')) BEGIN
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
            'cba786e9-0f16-4ca8-8fdc-2e152ced74aa',
            'D4CA970D-A377-4143-BD33-7905E84760DC', -- Entity: MJ: Project Link Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D4CA970D-A377-4143-BD33-7905E84760DC'),
            'Color',
            'Color',
            'Optional semantic color key or CSS token hint for link type pill styling.',
            'nvarchar',
            60,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7232c1ab-261d-486d-bf3d-6ac34ed1ce2b' OR (EntityID = 'D4CA970D-A377-4143-BD33-7905E84760DC' AND Name = 'DefaultSortOrder')) BEGIN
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
            '7232c1ab-261d-486d-bf3d-6ac34ed1ce2b',
            'D4CA970D-A377-4143-BD33-7905E84760DC', -- Entity: MJ: Project Link Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D4CA970D-A377-4143-BD33-7905E84760DC'),
            'DefaultSortOrder',
            'Default Sort Order',
            'Default display ordering for this link type in pickers and grouped project views.',
            'int',
            4,
            10,
            0,
            0,
            '(100)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fb0176d2-1e4d-4e81-a411-0ce8debf84ac' OR (EntityID = 'D4CA970D-A377-4143-BD33-7905E84760DC' AND Name = 'IsActive')) BEGIN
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
            'fb0176d2-1e4d-4e81-a411-0ce8debf84ac',
            'D4CA970D-A377-4143-BD33-7905E84760DC', -- Entity: MJ: Project Link Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D4CA970D-A377-4143-BD33-7905E84760DC'),
            'IsActive',
            'Is Active',
            'Indicates whether this link type is available for new project record links.',
            'bit',
            1,
            1,
            0,
            0,
            '(1)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'baa863a8-56e7-4e51-ab10-d4311b4db60b' OR (EntityID = 'D4CA970D-A377-4143-BD33-7905E84760DC' AND Name = '__mj_CreatedAt')) BEGIN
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
            'baa863a8-56e7-4e51-ab10-d4311b4db60b',
            'D4CA970D-A377-4143-BD33-7905E84760DC', -- Entity: MJ: Project Link Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D4CA970D-A377-4143-BD33-7905E84760DC'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fb012b91-b15e-4d86-b4a5-b4f91cd80f67' OR (EntityID = 'D4CA970D-A377-4143-BD33-7905E84760DC' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'fb012b91-b15e-4d86-b4a5-b4f91cd80f67',
            'D4CA970D-A377-4143-BD33-7905E84760DC', -- Entity: MJ: Project Link Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D4CA970D-A377-4143-BD33-7905E84760DC'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '772aef61-1676-43a7-98f6-7cd030420887' OR (EntityID = '62925804-D598-45A7-A338-B2604AE96F11' AND Name = 'ProjectScopeMode')) BEGIN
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
            '772aef61-1676-43a7-98f6-7cd030420887',
            '62925804-D598-45A7-A338-B2604AE96F11', -- Entity: MJ: AI Agent User Policies
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '62925804-D598-45A7-A338-B2604AE96F11'),
            'ProjectScopeMode',
            'Project Scope Mode',
            'Controls which Projects this agent may access on behalf of the user: All (every project accessible to the user, default), Include (only projects listed in AIAgentUserPolicyProject), or Exclude (all accessible projects except those listed in AIAgentUserPolicyProject).',
            'nvarchar',
            40,
            0,
            0,
            0,
            'All',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '35f4a7b0-7371-4aff-902c-e5960ecca901' OR (EntityID = 'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A' AND Name = 'Instructions')) BEGIN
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
            '35f4a7b0-7371-4aff-902c-e5960ecca901',
            'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A', -- Entity: MJ: Projects
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'),
            'Instructions',
            'Instructions',
            'Optional persistent instructions, domain context, goals, and guardrails for this project. Automatically injected into AI Chat, Chief of Staff, and Sage sessions scoped to the project.',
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

/* SQL text to sync entity unique keys (4 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('79a4f7dd-aa6f-484c-88c4-e7d2799ea2a9', '08732213-770C-42E7-ACEE-554D7A60FCFF', 'UQ_ProjectRecordLink_Project_Entity_Record', 'ProjectID,EntityID,RecordID', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('224d7cce-230c-4e2a-97ce-76034385f212', '2861DD69-94B4-475D-B3ED-F9663A25C58B', 'UQ_UserSetting_UserID_Setting', 'UserID,Setting', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('76bb90c3-976d-43b8-981b-d5da59368823', '813F4D79-0D13-42AA-98A7-4DCB3898E4DA', 'UQ_AIAgentUserPolicyProject_Policy_Project', 'AIAgentUserPolicyID,ProjectID', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('d09a9b24-8920-408c-9474-78f2026d29a9', 'D4CA970D-A377-4143-BD33-7905E84760DC', 'UQ_ProjectLinkType_Name', 'Name', NULL);


/* SQL text to sync entity indexes for Cross-App Projects entities */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'e3fda7f0-ade6-484f-9788-af1eb1cad917', '08732213-770C-42E7-ACEE-554D7A60FCFF', 'IDX_ProjectRecordLink_Entity_Record', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND existing.[Name] = 'IDX_ProjectRecordLink_Entity_Record');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2d41343f-fa28-45d0-bfbe-52cd9701df70', ei.[ID], 'DCD93852-0E1E-4755-BCED-34DD4630050B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND ei.[Name] = 'IDX_ProjectRecordLink_Entity_Record' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6dc4211c-f4af-4f67-af1a-01c3bcec2231', ei.[ID], 'F43FF0FA-8DFD-4DC0-8A11-6E19803556FC', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND ei.[Name] = 'IDX_ProjectRecordLink_Entity_Record' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a55b46f1-d89c-4588-b09e-516fd2bdcea0', ei.[ID], 'C6963F26-82E6-4648-BEEF-438A63244A39', NULL, 3, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND ei.[Name] = 'IDX_ProjectRecordLink_Entity_Record' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e4be4925-7e87-4cff-9699-086689fb3352', ei.[ID], '5496F5ED-8773-4395-9A73-9F0B2045E32B', NULL, 4, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND ei.[Name] = 'IDX_ProjectRecordLink_Entity_Record' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2adfc29f-cdce-4b25-b2a1-f8124998086f', ei.[ID], '9B022D60-0395-45BE-8B03-F71E8B6A044D', NULL, 5, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND ei.[Name] = 'IDX_ProjectRecordLink_Entity_Record' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '76ae4e7c-a4e2-44ae-9b77-bb93ee094749', '08732213-770C-42E7-ACEE-554D7A60FCFF', 'IDX_ProjectRecordLink_Project_Pinned_Sort', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND existing.[Name] = 'IDX_ProjectRecordLink_Project_Pinned_Sort');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6c1e5bef-5a91-408d-bbaa-9bb56c4c6d0c', ei.[ID], 'C6963F26-82E6-4648-BEEF-438A63244A39', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND ei.[Name] = 'IDX_ProjectRecordLink_Project_Pinned_Sort' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4a1be0e7-3485-4d30-9b44-2e8e4ce90561', ei.[ID], '9B022D60-0395-45BE-8B03-F71E8B6A044D', NULL, 2, 'Key', 'DESC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND ei.[Name] = 'IDX_ProjectRecordLink_Project_Pinned_Sort' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2bb8d5e6-d938-4ce9-9577-49987a4f9d80', ei.[ID], 'D073BB81-9260-47EF-9D89-FE2CA6EFCA9E', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND ei.[Name] = 'IDX_ProjectRecordLink_Project_Pinned_Sort' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'aa8bce33-5a2f-4683-a5cf-d9314414d072', ei.[ID], 'DCD93852-0E1E-4755-BCED-34DD4630050B', NULL, 4, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND ei.[Name] = 'IDX_ProjectRecordLink_Project_Pinned_Sort' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9c9e3f3e-0b2f-4f53-a9d5-ddb29d714ca7', ei.[ID], 'F43FF0FA-8DFD-4DC0-8A11-6E19803556FC', NULL, 5, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND ei.[Name] = 'IDX_ProjectRecordLink_Project_Pinned_Sort' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e8d08dc6-016d-4e33-a0d2-cbcde5f1c8ef', ei.[ID], '5496F5ED-8773-4395-9A73-9F0B2045E32B', NULL, 6, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND ei.[Name] = 'IDX_ProjectRecordLink_Project_Pinned_Sort' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '26bfcd1b-9166-4ce9-bb8d-aa0eda525724', ei.[ID], 'B0E5523C-0A92-4511-A3ED-45F326ED2319', NULL, 7, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND ei.[Name] = 'IDX_ProjectRecordLink_Project_Pinned_Sort' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 7);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '12dbe035-f570-44d5-9fe7-2dc01989b57a', '08732213-770C-42E7-ACEE-554D7A60FCFF', 'PK_ProjectRecordLink', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND existing.[Name] = 'PK_ProjectRecordLink');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1b32684d-7f01-41f1-8e8c-e0b440e189e9', ei.[ID], '865A4F2F-0E56-4205-BED1-B454B88795B1', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND ei.[Name] = 'PK_ProjectRecordLink' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '0a2324c2-a8e0-454e-a18e-153714a00dfe', '08732213-770C-42E7-ACEE-554D7A60FCFF', 'UQ_ProjectRecordLink_Project_Entity_Record', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND existing.[Name] = 'UQ_ProjectRecordLink_Project_Entity_Record');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ac667ef5-0d27-4167-8af0-a97ef355faaf', ei.[ID], 'C6963F26-82E6-4648-BEEF-438A63244A39', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND ei.[Name] = 'UQ_ProjectRecordLink_Project_Entity_Record' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4d4710f7-33b6-44d8-aec3-9518d93db10d', ei.[ID], 'DCD93852-0E1E-4755-BCED-34DD4630050B', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND ei.[Name] = 'UQ_ProjectRecordLink_Project_Entity_Record' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '149fdc96-3a5f-459b-b620-52448d9737ab', ei.[ID], 'F43FF0FA-8DFD-4DC0-8A11-6E19803556FC', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND ei.[Name] = 'UQ_ProjectRecordLink_Project_Entity_Record' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '52359e6e-f58a-4235-ac60-68a3cbd604c2', '813F4D79-0D13-42AA-98A7-4DCB3898E4DA', 'PK_AIAgentUserPolicyProject', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA' AND existing.[Name] = 'PK_AIAgentUserPolicyProject');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bd4458ef-5181-49aa-874b-e3e8a059f921', ei.[ID], '7EB8F634-D565-4C94-91ED-789542D10406', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA' AND ei.[Name] = 'PK_AIAgentUserPolicyProject' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ad9be9fc-426e-4989-a053-f6ae1563ef1c', '813F4D79-0D13-42AA-98A7-4DCB3898E4DA', 'UQ_AIAgentUserPolicyProject_Policy_Project', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA' AND existing.[Name] = 'UQ_AIAgentUserPolicyProject_Policy_Project');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '611489d8-c433-4fd6-86f1-55d9d9a3d1af', ei.[ID], '7BF812A4-510A-47C4-A8EA-F6D9D938C1B8', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA' AND ei.[Name] = 'UQ_AIAgentUserPolicyProject_Policy_Project' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b0fbff4c-ddb5-4216-bb4d-4f917ee6b6fb', ei.[ID], '4D22E6DB-FFAD-4FA5-B707-9E863EE0B1E6', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA' AND ei.[Name] = 'UQ_AIAgentUserPolicyProject_Policy_Project' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '5e4d9384-0a84-4ec6-b2cd-22d9a8221070', 'D4CA970D-A377-4143-BD33-7905E84760DC', 'PK_ProjectLinkType', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D4CA970D-A377-4143-BD33-7905E84760DC' AND existing.[Name] = 'PK_ProjectLinkType');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'db59f042-f5ad-46e1-bfc6-b52a0ab96670', ei.[ID], '77A7BB2A-E985-429F-A189-475146CCBFD8', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'D4CA970D-A377-4143-BD33-7905E84760DC' AND ei.[Name] = 'PK_ProjectLinkType' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'a7a34590-95a9-415d-b203-8b22f3cb8794', 'D4CA970D-A377-4143-BD33-7905E84760DC', 'UQ_ProjectLinkType_Name', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D4CA970D-A377-4143-BD33-7905E84760DC' AND existing.[Name] = 'UQ_ProjectLinkType_Name');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'fceaacd4-13d3-4de7-b912-674662620ee7', ei.[ID], '4D612209-7215-4F9D-8F6D-6E58A8B95D9D', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'D4CA970D-A377-4143-BD33-7905E84760DC' AND ei.[Name] = 'UQ_ProjectLinkType_Name' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);


/* SQL text to sync 3 entity field value row(s) for entity field ID 772AEF61-1676-43A7-98F6-7CD030420887 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('213927ae-786f-44f2-b0b6-65ab4b598f49', '772AEF61-1676-43A7-98F6-7CD030420887', 1, 'All', 'All', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('902b870b-8dcf-4c65-8328-10f61ec7d798', '772AEF61-1676-43A7-98F6-7CD030420887', 2, 'Exclude', 'Exclude', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('14d57f4c-6990-46db-9ed1-be7dfbbcbeac', '772AEF61-1676-43A7-98F6-7CD030420887', 3, 'Include', 'Include', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 772AEF61-1676-43A7-98F6-7CD030420887 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='772AEF61-1676-43A7-98F6-7CD030420887';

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


/* Create Entity Relationship: MJ: Entities -> MJ: Project Record Links (One To Many via EntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '18b2252f-076e-455c-be34-ccf2e1722230' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND [RelatedEntityJoinField] = 'EntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('18b2252f-076e-455c-be34-ccf2e1722230', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '08732213-770C-42E7-ACEE-554D7A60FCFF', 'EntityID', 'One To Many', 1, 1, 145, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: Project Record Links (One To Many via AddedByUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'b5613d78-4bb3-43ce-b8ac-455b99c535ad' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND [RelatedEntityJoinField] = 'AddedByUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('b5613d78-4bb3-43ce-b8ac-455b99c535ad', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '08732213-770C-42E7-ACEE-554D7A60FCFF', 'AddedByUserID', 'One To Many', 1, 1, 206, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Project Link Types -> MJ: Project Record Links (One To Many via ProjectLinkTypeID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '7b605669-3ecb-4705-b709-f3d55eeb5056' OR ([EntityID] = 'D4CA970D-A377-4143-BD33-7905E84760DC' AND [RelatedEntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND [RelatedEntityJoinField] = 'ProjectLinkTypeID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('7b605669-3ecb-4705-b709-f3d55eeb5056', 'D4CA970D-A377-4143-BD33-7905E84760DC', '08732213-770C-42E7-ACEE-554D7A60FCFF', 'ProjectLinkTypeID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: AI Agent User Policies -> MJ: AI Agent User Policy Projects (One To Many via AIAgentUserPolicyID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'a21cba48-784d-40ba-b618-f5d27f4fcba4' OR ([EntityID] = '62925804-D598-45A7-A338-B2604AE96F11' AND [RelatedEntityID] = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA' AND [RelatedEntityJoinField] = 'AIAgentUserPolicyID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('a21cba48-784d-40ba-b618-f5d27f4fcba4', '62925804-D598-45A7-A338-B2604AE96F11', '813F4D79-0D13-42AA-98A7-4DCB3898E4DA', 'AIAgentUserPolicyID', 'One To Many', 1, 1, 2, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Projects -> MJ: AI Agent User Policy Projects (One To Many via ProjectID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'c0221f5e-95cf-4b07-b541-d9b0491634fc' OR ([EntityID] = 'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A' AND [RelatedEntityID] = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA' AND [RelatedEntityJoinField] = 'ProjectID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('c0221f5e-95cf-4b07-b541-d9b0491634fc', 'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A', '813F4D79-0D13-42AA-98A7-4DCB3898E4DA', 'ProjectID', 'One To Many', 1, 1, 4, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Projects -> MJ: Project Record Links (One To Many via ProjectID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'c57e184d-3b35-4095-9605-a912d50466bd' OR ([EntityID] = 'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A' AND [RelatedEntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND [RelatedEntityJoinField] = 'ProjectID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('c57e184d-3b35-4095-9605-a912d50466bd', 'B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A', '08732213-770C-42E7-ACEE-554D7A60FCFF', 'ProjectID', 'One To Many', 1, 1, 5, GETUTCDATE(), GETUTCDATE())
   END;


/* Index for Foreign Keys for AIAgentUserPolicy */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent User Policies
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key AgentID in table AIAgentUserPolicy
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentUserPolicy_AgentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentUserPolicy]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentUserPolicy]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AgentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentUserPolicy_AgentID ON [${flyway:defaultSchema}].[AIAgentUserPolicy] ([AgentID]);

-- Index for foreign key UserID in table AIAgentUserPolicy
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentUserPolicy_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentUserPolicy]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentUserPolicy]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'UserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentUserPolicy_UserID ON [${flyway:defaultSchema}].[AIAgentUserPolicy] ([UserID]);

-- Index for foreign key PreferredPersonaID in table AIAgentUserPolicy
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentUserPolicy_PreferredPersonaID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentUserPolicy]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentUserPolicy]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'PreferredPersonaID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentUserPolicy_PreferredPersonaID ON [${flyway:defaultSchema}].[AIAgentUserPolicy] ([PreferredPersonaID]);

-- Index for foreign key HomeConversationID in table AIAgentUserPolicy
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentUserPolicy_HomeConversationID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentUserPolicy]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentUserPolicy]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'HomeConversationID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentUserPolicy_HomeConversationID ON [${flyway:defaultSchema}].[AIAgentUserPolicy] ([HomeConversationID]);

/* Base View SQL for MJ: AI Agent User Policies */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent User Policies
-- Item: vwAIAgentUserPolicies
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Agent User Policies
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  AIAgentUserPolicy
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwAIAgentUserPolicies]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwAIAgentUserPolicies];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwAIAgentUserPolicies]
AS
SELECT
    a.*,
    MJAIAgent_AgentID.[Name] AS [Agent],
    MJUser_UserID.[Name] AS [User],
    MJAIPersona_PreferredPersonaID.[Name] AS [PreferredPersona],
    MJConversation_HomeConversationID.[Name] AS [HomeConversation]
FROM
    [${flyway:defaultSchema}].[AIAgentUserPolicy] AS a
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgent] AS MJAIAgent_AgentID
  ON
    [a].[AgentID] = MJAIAgent_AgentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [a].[UserID] = MJUser_UserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIPersona] AS MJAIPersona_PreferredPersonaID
  ON
    [a].[PreferredPersonaID] = MJAIPersona_PreferredPersonaID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Conversation] AS MJConversation_HomeConversationID
  ON
    [a].[HomeConversationID] = MJConversation_HomeConversationID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentUserPolicies] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentUserPolicies] TO [cdp_UI];

/* Base View Permissions SQL for MJ: AI Agent User Policies */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent User Policies
-- Item: Permissions for vwAIAgentUserPolicies
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwAIAgentUserPolicies] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentUserPolicies] TO [cdp_UI];

/* spCreate SQL for MJ: AI Agent User Policies */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent User Policies
-- Item: spCreateAIAgentUserPolicy
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR AIAgentUserPolicy
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateAIAgentUserPolicy]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateAIAgentUserPolicy];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateAIAgentUserPolicy]
    @ID uniqueidentifier = NULL,
    @AgentID uniqueidentifier,
    @UserID uniqueidentifier,
    @DisplayNameOverride_Clear bit = 0,
    @DisplayNameOverride nvarchar(100) = NULL,
    @PreferredPersonaID_Clear bit = 0,
    @PreferredPersonaID uniqueidentifier = NULL,
    @Status nvarchar(20) = NULL,
    @OnboardingStatus nvarchar(20) = NULL,
    @OnboardedAt_Clear bit = 0,
    @OnboardedAt datetimeoffset = NULL,
    @CoordinationMode nvarchar(20) = NULL,
    @DefaultDataAccessMode nvarchar(20) = NULL,
    @EmailChannelMode nvarchar(20) = NULL,
    @PhoneChannelMode nvarchar(20) = NULL,
    @MessagingChannelMode nvarchar(20) = NULL,
    @CalendarChannelMode nvarchar(30) = NULL,
    @AllowInterAgentCoordination bit = NULL,
    @RequireApprovalForExternalComms bit = NULL,
    @RequireApprovalForFinancials bit = NULL,
    @RequireApprovalForDestructiveActions bit = NULL,
    @AutoApproveAmountThreshold_Clear bit = 0,
    @AutoApproveAmountThreshold decimal(18, 2) = NULL,
    @EntityAccessRules_Clear bit = 0,
    @EntityAccessRules nvarchar(MAX) = NULL,
    @ActionPolicyRules_Clear bit = 0,
    @ActionPolicyRules nvarchar(MAX) = NULL,
    @InstructionsOverride_Clear bit = 0,
    @InstructionsOverride nvarchar(MAX) = NULL,
    @HomeConversationID_Clear bit = 0,
    @HomeConversationID uniqueidentifier = NULL,
    @AutoApplyOwnTaskSuggestions bit = NULL,
    @AutoApplyConfidenceThreshold_Clear bit = 0,
    @AutoApplyConfidenceThreshold decimal(5, 4) = NULL,
    @AutoApplyAllowedChangeTypes_Clear bit = 0,
    @AutoApplyAllowedChangeTypes nvarchar(MAX) = NULL,
    @MonitorOwnMailbox bit = NULL,
    @MonitorAgentMailbox bit = NULL,
    @Settings_Clear bit = 0,
    @Settings nvarchar(MAX) = NULL,
    @ProjectScopeMode nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[AIAgentUserPolicy]
            (
                [ID],
                [AgentID],
                [UserID],
                [DisplayNameOverride],
                [PreferredPersonaID],
                [Status],
                [OnboardingStatus],
                [OnboardedAt],
                [CoordinationMode],
                [DefaultDataAccessMode],
                [EmailChannelMode],
                [PhoneChannelMode],
                [MessagingChannelMode],
                [CalendarChannelMode],
                [AllowInterAgentCoordination],
                [RequireApprovalForExternalComms],
                [RequireApprovalForFinancials],
                [RequireApprovalForDestructiveActions],
                [AutoApproveAmountThreshold],
                [EntityAccessRules],
                [ActionPolicyRules],
                [InstructionsOverride],
                [HomeConversationID],
                [AutoApplyOwnTaskSuggestions],
                [AutoApplyConfidenceThreshold],
                [AutoApplyAllowedChangeTypes],
                [MonitorOwnMailbox],
                [MonitorAgentMailbox],
                [Settings],
                [ProjectScopeMode]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @AgentID,
                @UserID,
                CASE WHEN @DisplayNameOverride_Clear = 1 THEN NULL ELSE ISNULL(@DisplayNameOverride, NULL) END,
                CASE WHEN @PreferredPersonaID_Clear = 1 THEN NULL ELSE ISNULL(@PreferredPersonaID, NULL) END,
                ISNULL(@Status, 'Active'),
                ISNULL(@OnboardingStatus, 'NotStarted'),
                CASE WHEN @OnboardedAt_Clear = 1 THEN NULL ELSE ISNULL(@OnboardedAt, NULL) END,
                ISNULL(@CoordinationMode, 'Autonomous'),
                ISNULL(@DefaultDataAccessMode, 'UserCeiling'),
                ISNULL(@EmailChannelMode, 'DraftOnly'),
                ISNULL(@PhoneChannelMode, 'Disabled'),
                ISNULL(@MessagingChannelMode, 'Enabled'),
                ISNULL(@CalendarChannelMode, 'ProposeWithApproval'),
                ISNULL(@AllowInterAgentCoordination, 1),
                ISNULL(@RequireApprovalForExternalComms, 1),
                ISNULL(@RequireApprovalForFinancials, 1),
                ISNULL(@RequireApprovalForDestructiveActions, 1),
                CASE WHEN @AutoApproveAmountThreshold_Clear = 1 THEN NULL ELSE ISNULL(@AutoApproveAmountThreshold, NULL) END,
                CASE WHEN @EntityAccessRules_Clear = 1 THEN NULL ELSE ISNULL(@EntityAccessRules, NULL) END,
                CASE WHEN @ActionPolicyRules_Clear = 1 THEN NULL ELSE ISNULL(@ActionPolicyRules, NULL) END,
                CASE WHEN @InstructionsOverride_Clear = 1 THEN NULL ELSE ISNULL(@InstructionsOverride, NULL) END,
                CASE WHEN @HomeConversationID_Clear = 1 THEN NULL ELSE ISNULL(@HomeConversationID, NULL) END,
                ISNULL(@AutoApplyOwnTaskSuggestions, 0),
                CASE WHEN @AutoApplyConfidenceThreshold_Clear = 1 THEN NULL ELSE ISNULL(@AutoApplyConfidenceThreshold, NULL) END,
                CASE WHEN @AutoApplyAllowedChangeTypes_Clear = 1 THEN NULL ELSE ISNULL(@AutoApplyAllowedChangeTypes, NULL) END,
                ISNULL(@MonitorOwnMailbox, 0),
                ISNULL(@MonitorAgentMailbox, 0),
                CASE WHEN @Settings_Clear = 1 THEN NULL ELSE ISNULL(@Settings, NULL) END,
                ISNULL(@ProjectScopeMode, 'All')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[AIAgentUserPolicy]
            (
                [AgentID],
                [UserID],
                [DisplayNameOverride],
                [PreferredPersonaID],
                [Status],
                [OnboardingStatus],
                [OnboardedAt],
                [CoordinationMode],
                [DefaultDataAccessMode],
                [EmailChannelMode],
                [PhoneChannelMode],
                [MessagingChannelMode],
                [CalendarChannelMode],
                [AllowInterAgentCoordination],
                [RequireApprovalForExternalComms],
                [RequireApprovalForFinancials],
                [RequireApprovalForDestructiveActions],
                [AutoApproveAmountThreshold],
                [EntityAccessRules],
                [ActionPolicyRules],
                [InstructionsOverride],
                [HomeConversationID],
                [AutoApplyOwnTaskSuggestions],
                [AutoApplyConfidenceThreshold],
                [AutoApplyAllowedChangeTypes],
                [MonitorOwnMailbox],
                [MonitorAgentMailbox],
                [Settings],
                [ProjectScopeMode]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @AgentID,
                @UserID,
                CASE WHEN @DisplayNameOverride_Clear = 1 THEN NULL ELSE ISNULL(@DisplayNameOverride, NULL) END,
                CASE WHEN @PreferredPersonaID_Clear = 1 THEN NULL ELSE ISNULL(@PreferredPersonaID, NULL) END,
                ISNULL(@Status, 'Active'),
                ISNULL(@OnboardingStatus, 'NotStarted'),
                CASE WHEN @OnboardedAt_Clear = 1 THEN NULL ELSE ISNULL(@OnboardedAt, NULL) END,
                ISNULL(@CoordinationMode, 'Autonomous'),
                ISNULL(@DefaultDataAccessMode, 'UserCeiling'),
                ISNULL(@EmailChannelMode, 'DraftOnly'),
                ISNULL(@PhoneChannelMode, 'Disabled'),
                ISNULL(@MessagingChannelMode, 'Enabled'),
                ISNULL(@CalendarChannelMode, 'ProposeWithApproval'),
                ISNULL(@AllowInterAgentCoordination, 1),
                ISNULL(@RequireApprovalForExternalComms, 1),
                ISNULL(@RequireApprovalForFinancials, 1),
                ISNULL(@RequireApprovalForDestructiveActions, 1),
                CASE WHEN @AutoApproveAmountThreshold_Clear = 1 THEN NULL ELSE ISNULL(@AutoApproveAmountThreshold, NULL) END,
                CASE WHEN @EntityAccessRules_Clear = 1 THEN NULL ELSE ISNULL(@EntityAccessRules, NULL) END,
                CASE WHEN @ActionPolicyRules_Clear = 1 THEN NULL ELSE ISNULL(@ActionPolicyRules, NULL) END,
                CASE WHEN @InstructionsOverride_Clear = 1 THEN NULL ELSE ISNULL(@InstructionsOverride, NULL) END,
                CASE WHEN @HomeConversationID_Clear = 1 THEN NULL ELSE ISNULL(@HomeConversationID, NULL) END,
                ISNULL(@AutoApplyOwnTaskSuggestions, 0),
                CASE WHEN @AutoApplyConfidenceThreshold_Clear = 1 THEN NULL ELSE ISNULL(@AutoApplyConfidenceThreshold, NULL) END,
                CASE WHEN @AutoApplyAllowedChangeTypes_Clear = 1 THEN NULL ELSE ISNULL(@AutoApplyAllowedChangeTypes, NULL) END,
                ISNULL(@MonitorOwnMailbox, 0),
                ISNULL(@MonitorAgentMailbox, 0),
                CASE WHEN @Settings_Clear = 1 THEN NULL ELSE ISNULL(@Settings, NULL) END,
                ISNULL(@ProjectScopeMode, 'All')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwAIAgentUserPolicies] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentUserPolicy] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentUserPolicy] TO [cdp_UI];

/* spCreate Permissions for MJ: AI Agent User Policies */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentUserPolicy] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentUserPolicy] TO [cdp_UI];

/* spUpdate SQL for MJ: AI Agent User Policies */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent User Policies
-- Item: spUpdateAIAgentUserPolicy
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR AIAgentUserPolicy
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateAIAgentUserPolicy]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicy];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicy]
    @ID uniqueidentifier,
    @AgentID uniqueidentifier = NULL,
    @UserID uniqueidentifier = NULL,
    @DisplayNameOverride_Clear bit = 0,
    @DisplayNameOverride nvarchar(100) = NULL,
    @PreferredPersonaID_Clear bit = 0,
    @PreferredPersonaID uniqueidentifier = NULL,
    @Status nvarchar(20) = NULL,
    @OnboardingStatus nvarchar(20) = NULL,
    @OnboardedAt_Clear bit = 0,
    @OnboardedAt datetimeoffset = NULL,
    @CoordinationMode nvarchar(20) = NULL,
    @DefaultDataAccessMode nvarchar(20) = NULL,
    @EmailChannelMode nvarchar(20) = NULL,
    @PhoneChannelMode nvarchar(20) = NULL,
    @MessagingChannelMode nvarchar(20) = NULL,
    @CalendarChannelMode nvarchar(30) = NULL,
    @AllowInterAgentCoordination bit = NULL,
    @RequireApprovalForExternalComms bit = NULL,
    @RequireApprovalForFinancials bit = NULL,
    @RequireApprovalForDestructiveActions bit = NULL,
    @AutoApproveAmountThreshold_Clear bit = 0,
    @AutoApproveAmountThreshold decimal(18, 2) = NULL,
    @EntityAccessRules_Clear bit = 0,
    @EntityAccessRules nvarchar(MAX) = NULL,
    @ActionPolicyRules_Clear bit = 0,
    @ActionPolicyRules nvarchar(MAX) = NULL,
    @InstructionsOverride_Clear bit = 0,
    @InstructionsOverride nvarchar(MAX) = NULL,
    @HomeConversationID_Clear bit = 0,
    @HomeConversationID uniqueidentifier = NULL,
    @AutoApplyOwnTaskSuggestions bit = NULL,
    @AutoApplyConfidenceThreshold_Clear bit = 0,
    @AutoApplyConfidenceThreshold decimal(5, 4) = NULL,
    @AutoApplyAllowedChangeTypes_Clear bit = 0,
    @AutoApplyAllowedChangeTypes nvarchar(MAX) = NULL,
    @MonitorOwnMailbox bit = NULL,
    @MonitorAgentMailbox bit = NULL,
    @Settings_Clear bit = 0,
    @Settings nvarchar(MAX) = NULL,
    @ProjectScopeMode nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[AIAgentUserPolicy]
    SET
        [AgentID] = ISNULL(@AgentID, [AgentID]),
        [UserID] = ISNULL(@UserID, [UserID]),
        [DisplayNameOverride] = CASE WHEN @DisplayNameOverride_Clear = 1 THEN NULL ELSE ISNULL(@DisplayNameOverride, [DisplayNameOverride]) END,
        [PreferredPersonaID] = CASE WHEN @PreferredPersonaID_Clear = 1 THEN NULL ELSE ISNULL(@PreferredPersonaID, [PreferredPersonaID]) END,
        [Status] = ISNULL(@Status, [Status]),
        [OnboardingStatus] = ISNULL(@OnboardingStatus, [OnboardingStatus]),
        [OnboardedAt] = CASE WHEN @OnboardedAt_Clear = 1 THEN NULL ELSE ISNULL(@OnboardedAt, [OnboardedAt]) END,
        [CoordinationMode] = ISNULL(@CoordinationMode, [CoordinationMode]),
        [DefaultDataAccessMode] = ISNULL(@DefaultDataAccessMode, [DefaultDataAccessMode]),
        [EmailChannelMode] = ISNULL(@EmailChannelMode, [EmailChannelMode]),
        [PhoneChannelMode] = ISNULL(@PhoneChannelMode, [PhoneChannelMode]),
        [MessagingChannelMode] = ISNULL(@MessagingChannelMode, [MessagingChannelMode]),
        [CalendarChannelMode] = ISNULL(@CalendarChannelMode, [CalendarChannelMode]),
        [AllowInterAgentCoordination] = ISNULL(@AllowInterAgentCoordination, [AllowInterAgentCoordination]),
        [RequireApprovalForExternalComms] = ISNULL(@RequireApprovalForExternalComms, [RequireApprovalForExternalComms]),
        [RequireApprovalForFinancials] = ISNULL(@RequireApprovalForFinancials, [RequireApprovalForFinancials]),
        [RequireApprovalForDestructiveActions] = ISNULL(@RequireApprovalForDestructiveActions, [RequireApprovalForDestructiveActions]),
        [AutoApproveAmountThreshold] = CASE WHEN @AutoApproveAmountThreshold_Clear = 1 THEN NULL ELSE ISNULL(@AutoApproveAmountThreshold, [AutoApproveAmountThreshold]) END,
        [EntityAccessRules] = CASE WHEN @EntityAccessRules_Clear = 1 THEN NULL ELSE ISNULL(@EntityAccessRules, [EntityAccessRules]) END,
        [ActionPolicyRules] = CASE WHEN @ActionPolicyRules_Clear = 1 THEN NULL ELSE ISNULL(@ActionPolicyRules, [ActionPolicyRules]) END,
        [InstructionsOverride] = CASE WHEN @InstructionsOverride_Clear = 1 THEN NULL ELSE ISNULL(@InstructionsOverride, [InstructionsOverride]) END,
        [HomeConversationID] = CASE WHEN @HomeConversationID_Clear = 1 THEN NULL ELSE ISNULL(@HomeConversationID, [HomeConversationID]) END,
        [AutoApplyOwnTaskSuggestions] = ISNULL(@AutoApplyOwnTaskSuggestions, [AutoApplyOwnTaskSuggestions]),
        [AutoApplyConfidenceThreshold] = CASE WHEN @AutoApplyConfidenceThreshold_Clear = 1 THEN NULL ELSE ISNULL(@AutoApplyConfidenceThreshold, [AutoApplyConfidenceThreshold]) END,
        [AutoApplyAllowedChangeTypes] = CASE WHEN @AutoApplyAllowedChangeTypes_Clear = 1 THEN NULL ELSE ISNULL(@AutoApplyAllowedChangeTypes, [AutoApplyAllowedChangeTypes]) END,
        [MonitorOwnMailbox] = ISNULL(@MonitorOwnMailbox, [MonitorOwnMailbox]),
        [MonitorAgentMailbox] = ISNULL(@MonitorAgentMailbox, [MonitorAgentMailbox]),
        [Settings] = CASE WHEN @Settings_Clear = 1 THEN NULL ELSE ISNULL(@Settings, [Settings]) END,
        [ProjectScopeMode] = ISNULL(@ProjectScopeMode, [ProjectScopeMode]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwAIAgentUserPolicies] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwAIAgentUserPolicies]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicy] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicy] TO [cdp_UI]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIAgentUserPolicy table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateAIAgentUserPolicy]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateAIAgentUserPolicy];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateAIAgentUserPolicy
ON [${flyway:defaultSchema}].[AIAgentUserPolicy]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[AIAgentUserPolicy]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[AIAgentUserPolicy] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: AI Agent User Policies */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicy] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicy] TO [cdp_UI];

/* spDelete SQL for MJ: AI Agent User Policies */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent User Policies
-- Item: spDeleteAIAgentUserPolicy
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AIAgentUserPolicy
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAIAgentUserPolicy]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicy];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicy]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[AIAgentUserPolicy]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

/* spDelete Permissions for MJ: AI Agent User Policies */;


/* Index for Foreign Keys for AIAgentUserPolicyProject */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent User Policy Projects
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key AIAgentUserPolicyID in table AIAgentUserPolicyProject
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentUserPolicyProject_AIAgentUserPolicyID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentUserPolicyProject]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentUserPolicyProject]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AIAgentUserPolicyID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentUserPolicyProject_AIAgentUserPolicyID ON [${flyway:defaultSchema}].[AIAgentUserPolicyProject] ([AIAgentUserPolicyID]);

-- Index for foreign key ProjectID in table AIAgentUserPolicyProject
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AIAgentUserPolicyProject_ProjectID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentUserPolicyProject]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AIAgentUserPolicyProject]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ProjectID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_AIAgentUserPolicyProject_ProjectID ON [${flyway:defaultSchema}].[AIAgentUserPolicyProject] ([ProjectID]);

/* Base View SQL for MJ: AI Agent User Policy Projects */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent User Policy Projects
-- Item: vwAIAgentUserPolicyProjects
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Agent User Policy Projects
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  AIAgentUserPolicyProject
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwAIAgentUserPolicyProjects]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwAIAgentUserPolicyProjects];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwAIAgentUserPolicyProjects]
AS
SELECT
    a.*,
    MJProject_ProjectID.[Name] AS [Project]
FROM
    [${flyway:defaultSchema}].[AIAgentUserPolicyProject] AS a
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Project] AS MJProject_ProjectID
  ON
    [a].[ProjectID] = MJProject_ProjectID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentUserPolicyProjects] TO [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: AI Agent User Policy Projects */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent User Policy Projects
-- Item: Permissions for vwAIAgentUserPolicyProjects
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwAIAgentUserPolicyProjects] TO [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: AI Agent User Policy Projects */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent User Policy Projects
-- Item: spCreateAIAgentUserPolicyProject
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR AIAgentUserPolicyProject
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateAIAgentUserPolicyProject]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateAIAgentUserPolicyProject];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateAIAgentUserPolicyProject]
    @ID uniqueidentifier = NULL,
    @AIAgentUserPolicyID uniqueidentifier,
    @ProjectID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[AIAgentUserPolicyProject]
            (
                [ID],
                [AIAgentUserPolicyID],
                [ProjectID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @AIAgentUserPolicyID,
                @ProjectID
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[AIAgentUserPolicyProject]
            (
                [AIAgentUserPolicyID],
                [ProjectID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @AIAgentUserPolicyID,
                @ProjectID
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwAIAgentUserPolicyProjects] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentUserPolicyProject] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: AI Agent User Policy Projects */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAIAgentUserPolicyProject] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: AI Agent User Policy Projects */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent User Policy Projects
-- Item: spUpdateAIAgentUserPolicyProject
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR AIAgentUserPolicyProject
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateAIAgentUserPolicyProject]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicyProject];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicyProject]
    @ID uniqueidentifier,
    @AIAgentUserPolicyID uniqueidentifier = NULL,
    @ProjectID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[AIAgentUserPolicyProject]
    SET
        [AIAgentUserPolicyID] = ISNULL(@AIAgentUserPolicyID, [AIAgentUserPolicyID]),
        [ProjectID] = ISNULL(@ProjectID, [ProjectID]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwAIAgentUserPolicyProjects] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwAIAgentUserPolicyProjects]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicyProject] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIAgentUserPolicyProject table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateAIAgentUserPolicyProject]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateAIAgentUserPolicyProject];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateAIAgentUserPolicyProject
ON [${flyway:defaultSchema}].[AIAgentUserPolicyProject]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[AIAgentUserPolicyProject]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[AIAgentUserPolicyProject] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: AI Agent User Policy Projects */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAIAgentUserPolicyProject] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: AI Agent User Policy Projects */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: AI Agent User Policy Projects
-- Item: spDeleteAIAgentUserPolicyProject
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AIAgentUserPolicyProject
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAIAgentUserPolicyProject]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicyProject];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicyProject]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[AIAgentUserPolicyProject]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicyProject] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: AI Agent User Policy Projects */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAIAgentUserPolicyProject] TO [cdp_Developer], [cdp_Integration];


/* Index for Foreign Keys for ProjectLinkType */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Project Link Types
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------;

/* Base View SQL for MJ: Project Link Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Project Link Types
-- Item: vwProjectLinkTypes
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Project Link Types
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  ProjectLinkType
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwProjectLinkTypes]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwProjectLinkTypes];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwProjectLinkTypes]
AS
SELECT
    p.*
FROM
    [${flyway:defaultSchema}].[ProjectLinkType] AS p
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwProjectLinkTypes] TO [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Project Link Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Project Link Types
-- Item: Permissions for vwProjectLinkTypes
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwProjectLinkTypes] TO [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Project Link Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Project Link Types
-- Item: spCreateProjectLinkType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR ProjectLinkType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateProjectLinkType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateProjectLinkType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateProjectLinkType]
    @ID uniqueidentifier = NULL,
    @Name nvarchar(100),
    @Description_Clear bit = 0,
    @Description nvarchar(500) = NULL,
    @Icon_Clear bit = 0,
    @Icon nvarchar(100) = NULL,
    @Color_Clear bit = 0,
    @Color nvarchar(30) = NULL,
    @DefaultSortOrder int = NULL,
    @IsActive bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[ProjectLinkType]
            (
                [ID],
                [Name],
                [Description],
                [Icon],
                [Color],
                [DefaultSortOrder],
                [IsActive]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, NULL) END,
                CASE WHEN @Color_Clear = 1 THEN NULL ELSE ISNULL(@Color, NULL) END,
                ISNULL(@DefaultSortOrder, 100),
                ISNULL(@IsActive, 1)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[ProjectLinkType]
            (
                [Name],
                [Description],
                [Icon],
                [Color],
                [DefaultSortOrder],
                [IsActive]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, NULL) END,
                CASE WHEN @Color_Clear = 1 THEN NULL ELSE ISNULL(@Color, NULL) END,
                ISNULL(@DefaultSortOrder, 100),
                ISNULL(@IsActive, 1)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwProjectLinkTypes] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateProjectLinkType] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Project Link Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateProjectLinkType] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Project Link Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Project Link Types
-- Item: spUpdateProjectLinkType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR ProjectLinkType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateProjectLinkType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateProjectLinkType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateProjectLinkType]
    @ID uniqueidentifier,
    @Name nvarchar(100) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(500) = NULL,
    @Icon_Clear bit = 0,
    @Icon nvarchar(100) = NULL,
    @Color_Clear bit = 0,
    @Color nvarchar(30) = NULL,
    @DefaultSortOrder int = NULL,
    @IsActive bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[ProjectLinkType]
    SET
        [Name] = ISNULL(@Name, [Name]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [Icon] = CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, [Icon]) END,
        [Color] = CASE WHEN @Color_Clear = 1 THEN NULL ELSE ISNULL(@Color, [Color]) END,
        [DefaultSortOrder] = ISNULL(@DefaultSortOrder, [DefaultSortOrder]),
        [IsActive] = ISNULL(@IsActive, [IsActive]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwProjectLinkTypes] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwProjectLinkTypes]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateProjectLinkType] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the ProjectLinkType table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateProjectLinkType]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateProjectLinkType];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateProjectLinkType
ON [${flyway:defaultSchema}].[ProjectLinkType]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[ProjectLinkType]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[ProjectLinkType] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Project Link Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateProjectLinkType] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Project Link Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Project Link Types
-- Item: spDeleteProjectLinkType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR ProjectLinkType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteProjectLinkType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteProjectLinkType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteProjectLinkType]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[ProjectLinkType]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteProjectLinkType] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Project Link Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteProjectLinkType] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for ProjectRecordLink */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Project Record Links
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key ProjectID in table ProjectRecordLink
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ProjectRecordLink_ProjectID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProjectRecordLink]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProjectRecordLink]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ProjectID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ProjectRecordLink_ProjectID ON [${flyway:defaultSchema}].[ProjectRecordLink] ([ProjectID]);

-- Index for foreign key EntityID in table ProjectRecordLink
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ProjectRecordLink_EntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProjectRecordLink]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProjectRecordLink]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_ProjectRecordLink_EntityID ON [${flyway:defaultSchema}].[ProjectRecordLink] ([EntityID]);

-- Index for foreign key ProjectLinkTypeID in table ProjectRecordLink
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ProjectRecordLink_ProjectLinkTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProjectRecordLink]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProjectRecordLink]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ProjectLinkTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ProjectRecordLink_ProjectLinkTypeID ON [${flyway:defaultSchema}].[ProjectRecordLink] ([ProjectLinkTypeID]);

-- Index for foreign key AddedByUserID in table ProjectRecordLink
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ProjectRecordLink_AddedByUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProjectRecordLink]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ProjectRecordLink]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AddedByUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ProjectRecordLink_AddedByUserID ON [${flyway:defaultSchema}].[ProjectRecordLink] ([AddedByUserID]);

/* Base View SQL for MJ: Project Record Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Project Record Links
-- Item: vwProjectRecordLinks
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Project Record Links
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  ProjectRecordLink
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwProjectRecordLinks]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwProjectRecordLinks];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwProjectRecordLinks]
AS
SELECT
    p.*,
    MJProject_ProjectID.[Name] AS [Project],
    MJEntity_EntityID.[Name] AS [Entity],
    MJProjectLinkType_ProjectLinkTypeID.[Name] AS [ProjectLinkType],
    MJUser_AddedByUserID.[Name] AS [AddedByUser]
FROM
    [${flyway:defaultSchema}].[ProjectRecordLink] AS p
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Project] AS MJProject_ProjectID
  ON
    [p].[ProjectID] = MJProject_ProjectID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_EntityID
  ON
    [p].[EntityID] = MJEntity_EntityID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ProjectLinkType] AS MJProjectLinkType_ProjectLinkTypeID
  ON
    [p].[ProjectLinkTypeID] = MJProjectLinkType_ProjectLinkTypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_AddedByUserID
  ON
    [p].[AddedByUserID] = MJUser_AddedByUserID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwProjectRecordLinks] TO [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Project Record Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Project Record Links
-- Item: Permissions for vwProjectRecordLinks
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwProjectRecordLinks] TO [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Project Record Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Project Record Links
-- Item: spCreateProjectRecordLink
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR ProjectRecordLink
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateProjectRecordLink]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateProjectRecordLink];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateProjectRecordLink]
    @ID uniqueidentifier = NULL,
    @ProjectID uniqueidentifier,
    @EntityID uniqueidentifier,
    @RecordID nvarchar(750),
    @ProjectLinkTypeID_Clear bit = 0,
    @ProjectLinkTypeID uniqueidentifier = NULL,
    @DisplayLabel_Clear bit = 0,
    @DisplayLabel nvarchar(255) = NULL,
    @IsPinned bit = NULL,
    @SortOrder int = NULL,
    @AddedByUserID_Clear bit = 0,
    @AddedByUserID uniqueidentifier = NULL,
    @Notes_Clear bit = 0,
    @Notes nvarchar(1000) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[ProjectRecordLink]
            (
                [ID],
                [ProjectID],
                [EntityID],
                [RecordID],
                [ProjectLinkTypeID],
                [DisplayLabel],
                [IsPinned],
                [SortOrder],
                [AddedByUserID],
                [Notes]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @ProjectID,
                @EntityID,
                @RecordID,
                CASE WHEN @ProjectLinkTypeID_Clear = 1 THEN NULL ELSE ISNULL(@ProjectLinkTypeID, NULL) END,
                CASE WHEN @DisplayLabel_Clear = 1 THEN NULL ELSE ISNULL(@DisplayLabel, NULL) END,
                ISNULL(@IsPinned, 0),
                ISNULL(@SortOrder, 100),
                CASE WHEN @AddedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@AddedByUserID, NULL) END,
                CASE WHEN @Notes_Clear = 1 THEN NULL ELSE ISNULL(@Notes, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[ProjectRecordLink]
            (
                [ProjectID],
                [EntityID],
                [RecordID],
                [ProjectLinkTypeID],
                [DisplayLabel],
                [IsPinned],
                [SortOrder],
                [AddedByUserID],
                [Notes]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ProjectID,
                @EntityID,
                @RecordID,
                CASE WHEN @ProjectLinkTypeID_Clear = 1 THEN NULL ELSE ISNULL(@ProjectLinkTypeID, NULL) END,
                CASE WHEN @DisplayLabel_Clear = 1 THEN NULL ELSE ISNULL(@DisplayLabel, NULL) END,
                ISNULL(@IsPinned, 0),
                ISNULL(@SortOrder, 100),
                CASE WHEN @AddedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@AddedByUserID, NULL) END,
                CASE WHEN @Notes_Clear = 1 THEN NULL ELSE ISNULL(@Notes, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwProjectRecordLinks] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateProjectRecordLink] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Project Record Links */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateProjectRecordLink] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Project Record Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Project Record Links
-- Item: spUpdateProjectRecordLink
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR ProjectRecordLink
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateProjectRecordLink]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateProjectRecordLink];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateProjectRecordLink]
    @ID uniqueidentifier,
    @ProjectID uniqueidentifier = NULL,
    @EntityID uniqueidentifier = NULL,
    @RecordID nvarchar(750) = NULL,
    @ProjectLinkTypeID_Clear bit = 0,
    @ProjectLinkTypeID uniqueidentifier = NULL,
    @DisplayLabel_Clear bit = 0,
    @DisplayLabel nvarchar(255) = NULL,
    @IsPinned bit = NULL,
    @SortOrder int = NULL,
    @AddedByUserID_Clear bit = 0,
    @AddedByUserID uniqueidentifier = NULL,
    @Notes_Clear bit = 0,
    @Notes nvarchar(1000) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[ProjectRecordLink]
    SET
        [ProjectID] = ISNULL(@ProjectID, [ProjectID]),
        [EntityID] = ISNULL(@EntityID, [EntityID]),
        [RecordID] = ISNULL(@RecordID, [RecordID]),
        [ProjectLinkTypeID] = CASE WHEN @ProjectLinkTypeID_Clear = 1 THEN NULL ELSE ISNULL(@ProjectLinkTypeID, [ProjectLinkTypeID]) END,
        [DisplayLabel] = CASE WHEN @DisplayLabel_Clear = 1 THEN NULL ELSE ISNULL(@DisplayLabel, [DisplayLabel]) END,
        [IsPinned] = ISNULL(@IsPinned, [IsPinned]),
        [SortOrder] = ISNULL(@SortOrder, [SortOrder]),
        [AddedByUserID] = CASE WHEN @AddedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@AddedByUserID, [AddedByUserID]) END,
        [Notes] = CASE WHEN @Notes_Clear = 1 THEN NULL ELSE ISNULL(@Notes, [Notes]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwProjectRecordLinks] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwProjectRecordLinks]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateProjectRecordLink] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the ProjectRecordLink table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateProjectRecordLink]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateProjectRecordLink];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateProjectRecordLink
ON [${flyway:defaultSchema}].[ProjectRecordLink]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[ProjectRecordLink]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[ProjectRecordLink] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Project Record Links */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateProjectRecordLink] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Project Record Links */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Project Record Links
-- Item: spDeleteProjectRecordLink
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR ProjectRecordLink
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteProjectRecordLink]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteProjectRecordLink];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteProjectRecordLink]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[ProjectRecordLink]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteProjectRecordLink] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Project Record Links */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteProjectRecordLink] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for Project */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Projects
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key EnvironmentID in table Project
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Project_EnvironmentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Project]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Project]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EnvironmentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Project_EnvironmentID ON [${flyway:defaultSchema}].[Project] ([EnvironmentID]);

-- Index for foreign key ParentID in table Project
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Project_ParentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Project]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Project]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ParentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Project_ParentID ON [${flyway:defaultSchema}].[Project] ([ParentID]);

-- Index for foreign key OwnerUserID in table Project
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Project_OwnerUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Project]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Project]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'OwnerUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Project_OwnerUserID ON [${flyway:defaultSchema}].[Project] ([OwnerUserID]);

/* Hierarchy Metadata Function SQL for MJ: Projects.ParentID */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Projects
-- Item: fnProjectParentID_GetHierarchyMeta
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- HIERARCHY METADATA FUNCTION FOR: [Project].[ParentID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnProjectParentID_GetHierarchyMeta]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnProjectParentID_GetHierarchyMeta];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnProjectParentID_GetHierarchyMeta]
(
    @RecordID uniqueidentifier,
    @ParentID uniqueidentifier
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_Ancestors AS (
        SELECT
            [ID],
            [ParentID],
            0 AS [Depth],
            CAST('/' + CAST([ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[Project]
        WHERE
            [ID] = @RecordID

        UNION ALL

        SELECT
            p.[ID],
            p.[ParentID],
            c.[Depth] + 1 AS [Depth],
            CAST('/' + CAST(p.[ID] AS NVARCHAR(36)) + c.[Path] AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[Project] p
        INNER JOIN
            CTE_Ancestors c ON p.[ID] = c.[ParentID]
        WHERE
            c.[Depth] < 100
    )
    SELECT TOP 1
        a.[ID] AS [RootID],
        a.[Depth] AS [Depth],
        a.[Path] AS [Path],
        CAST(CASE WHEN ch.[ChildCount] > 0 THEN 0 ELSE 1 END AS BIT) AS [IsLeaf],
        ch.[ChildCount] AS [ChildCount]
    FROM
        CTE_Ancestors a
    OUTER APPLY (
        SELECT COUNT(1) AS [ChildCount]
        FROM [${flyway:defaultSchema}].[Project]
        WHERE [ParentID] = @RecordID
    ) ch
    WHERE
        a.[ParentID] IS NULL OR @ParentID IS NULL
    ORDER BY
        a.[Depth] DESC
);
GO

/* Descendants Traversal Function SQL for MJ: Projects.ParentID */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Projects
-- Item: fnProjectParentID_GetDescendants
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- DESCENDANTS FUNCTION FOR: [Project].[ParentID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnProjectParentID_GetDescendants]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnProjectParentID_GetDescendants];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnProjectParentID_GetDescendants]
(
    @RootID uniqueidentifier,
    @MaxDepth INT = NULL
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_Descendants AS (
        SELECT
            [ID],
            [ParentID],
            0 AS [RelativeDepth],
            CAST('/' + CAST([ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[Project]
        WHERE
            [ID] = @RootID

        UNION ALL

        SELECT
            c.[ID],
            c.[ParentID],
            p.[RelativeDepth] + 1 AS [RelativeDepth],
            CAST(p.[Path] + CAST(c.[ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[Project] c
        INNER JOIN
            CTE_Descendants p ON c.[ParentID] = p.[ID]
        WHERE
            (@MaxDepth IS NULL OR p.[RelativeDepth] < @MaxDepth)
            AND p.[RelativeDepth] < 100
    )
    SELECT
        d.[ID] AS [ID],
        d.[RelativeDepth] AS [Depth],
        d.[Path],
        CAST(CASE WHEN EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Project] WHERE [ParentID] = d.[ID]) THEN 0 ELSE 1 END AS BIT) AS [IsLeaf],
        (SELECT COUNT(1) FROM [${flyway:defaultSchema}].[Project] WHERE [ParentID] = d.[ID]) AS [ChildCount]
    FROM
        CTE_Descendants d
);
GO

/* Ancestors Traversal Function SQL for MJ: Projects.ParentID */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Projects
-- Item: fnProjectParentID_GetAncestors
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- ANCESTORS FUNCTION FOR: [Project].[ParentID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnProjectParentID_GetAncestors]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnProjectParentID_GetAncestors];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnProjectParentID_GetAncestors]
(
    @RecordID uniqueidentifier
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_Ancestors AS (
        SELECT
            [ID],
            [ParentID],
            0 AS [LevelUp],
            CAST('/' + CAST([ID] AS NVARCHAR(36)) + '/' AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[Project]
        WHERE
            [ID] = @RecordID

        UNION ALL

        SELECT
            p.[ID],
            p.[ParentID],
            c.[LevelUp] + 1 AS [LevelUp],
            CAST('/' + CAST(p.[ID] AS NVARCHAR(36)) + c.[Path] AS NVARCHAR(MAX)) AS [Path]
        FROM
            [${flyway:defaultSchema}].[Project] p
        INNER JOIN
            CTE_Ancestors c ON p.[ID] = c.[ParentID]
        WHERE
            c.[LevelUp] < 100
    )
    SELECT
        a.[ID] AS [ID],
        a.[LevelUp],
        a.[Path]
    FROM
        CTE_Ancestors a
);
GO

/* Root ID Function SQL for MJ: Projects.ParentID */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Projects
-- Item: fnProjectParentID_GetRootID
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
------------------------------------------------------------
----- ROOT ID FUNCTION FOR: [Project].[ParentID]
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[fnProjectParentID_GetRootID]', 'IF') IS NOT NULL
    DROP FUNCTION [${flyway:defaultSchema}].[fnProjectParentID_GetRootID];
GO

CREATE FUNCTION [${flyway:defaultSchema}].[fnProjectParentID_GetRootID]
(
    @RecordID uniqueidentifier,
    @ParentID uniqueidentifier
)
RETURNS TABLE
AS
RETURN
(
    WITH CTE_RootParent AS (
        SELECT
            [ID],
            [ParentID],
            [ID] AS [RootParentID],
            0 AS [Depth]
        FROM
            [${flyway:defaultSchema}].[Project]
        WHERE
            [ID] = COALESCE(@ParentID, @RecordID)

        UNION ALL

        SELECT
            c.[ID],
            c.[ParentID],
            c.[ID] AS [RootParentID],
            p.[Depth] + 1 AS [Depth]
        FROM
            [${flyway:defaultSchema}].[Project] c
        INNER JOIN
            CTE_RootParent p ON c.[ID] = p.[ParentID]
        WHERE
            p.[Depth] < 100
    )
    SELECT TOP 1
        [RootParentID] AS RootID
    FROM
        CTE_RootParent
    WHERE
        [ParentID] IS NULL
    ORDER BY
        [RootParentID]
);
GO

/* Base View SQL for MJ: Projects */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Projects
-- Item: vwProjects
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Projects
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  Project
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwProjects]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwProjects];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwProjects]
AS
SELECT
    p.*,
    MJEnvironment_EnvironmentID.[Name] AS [Environment],
    MJProject_ParentID.[Name] AS [Parent],
    MJUser_OwnerUserID.[Name] AS [OwnerUser],
    hier_ParentID.RootID AS [RootParentID],
    hier_ParentID.Depth AS [ParentIDDepth],
    hier_ParentID.Path AS [ParentIDPath],
    hier_ParentID.IsLeaf AS [ParentIDIsLeaf],
    hier_ParentID.ChildCount AS [ParentIDChildCount]
FROM
    [${flyway:defaultSchema}].[Project] AS p
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Environment] AS MJEnvironment_EnvironmentID
  ON
    [p].[EnvironmentID] = MJEnvironment_EnvironmentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Project] AS MJProject_ParentID
  ON
    [p].[ParentID] = MJProject_ParentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OwnerUserID
  ON
    [p].[OwnerUserID] = MJUser_OwnerUserID.[ID]
OUTER APPLY
    [${flyway:defaultSchema}].[fnProjectParentID_GetHierarchyMeta]([p].[ID], [p].[ParentID]) AS hier_ParentID
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwProjects] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwProjects] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwProjects] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwProjects] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Projects */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Projects
-- Item: Permissions for vwProjects
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwProjects] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwProjects] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwProjects] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwProjects] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Projects */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Projects
-- Item: spCreateProject
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR Project
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateProject]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateProject];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateProject]
    @ID uniqueidentifier = NULL,
    @EnvironmentID uniqueidentifier = NULL,
    @ParentID_Clear bit = 0,
    @ParentID uniqueidentifier = NULL,
    @Name nvarchar(255),
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @Color_Clear bit = 0,
    @Color nvarchar(7) = NULL,
    @Icon_Clear bit = 0,
    @Icon nvarchar(50) = NULL,
    @IsArchived bit = NULL,
    @OwnerUserID_Clear bit = 0,
    @OwnerUserID uniqueidentifier = NULL,
    @Instructions_Clear bit = 0,
    @Instructions nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[Project]
            (
                [ID],
                [EnvironmentID],
                [ParentID],
                [Name],
                [Description],
                [Color],
                [Icon],
                [IsArchived],
                [OwnerUserID],
                [Instructions]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                CASE WHEN @EnvironmentID = '00000000-0000-0000-0000-000000000000' THEN 'F51358F3-9447-4176-B313-BF8025FD8D09' ELSE ISNULL(@EnvironmentID, 'F51358F3-9447-4176-B313-BF8025FD8D09') END,
                CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, NULL) END,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @Color_Clear = 1 THEN NULL ELSE ISNULL(@Color, NULL) END,
                CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, NULL) END,
                ISNULL(@IsArchived, 0),
                CASE WHEN @OwnerUserID_Clear = 1 THEN NULL ELSE ISNULL(@OwnerUserID, NULL) END,
                CASE WHEN @Instructions_Clear = 1 THEN NULL ELSE ISNULL(@Instructions, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[Project]
            (
                [EnvironmentID],
                [ParentID],
                [Name],
                [Description],
                [Color],
                [Icon],
                [IsArchived],
                [OwnerUserID],
                [Instructions]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                CASE WHEN @EnvironmentID = '00000000-0000-0000-0000-000000000000' THEN 'F51358F3-9447-4176-B313-BF8025FD8D09' ELSE ISNULL(@EnvironmentID, 'F51358F3-9447-4176-B313-BF8025FD8D09') END,
                CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, NULL) END,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @Color_Clear = 1 THEN NULL ELSE ISNULL(@Color, NULL) END,
                CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, NULL) END,
                ISNULL(@IsArchived, 0),
                CASE WHEN @OwnerUserID_Clear = 1 THEN NULL ELSE ISNULL(@OwnerUserID, NULL) END,
                CASE WHEN @Instructions_Clear = 1 THEN NULL ELSE ISNULL(@Instructions, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwProjects] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateProject] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateProject] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateProject] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateProject] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Projects */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateProject] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateProject] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateProject] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateProject] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Projects */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Projects
-- Item: spUpdateProject
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR Project
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateProject]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateProject];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateProject]
    @ID uniqueidentifier,
    @EnvironmentID uniqueidentifier = NULL,
    @ParentID_Clear bit = 0,
    @ParentID uniqueidentifier = NULL,
    @Name nvarchar(255) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @Color_Clear bit = 0,
    @Color nvarchar(7) = NULL,
    @Icon_Clear bit = 0,
    @Icon nvarchar(50) = NULL,
    @IsArchived bit = NULL,
    @OwnerUserID_Clear bit = 0,
    @OwnerUserID uniqueidentifier = NULL,
    @Instructions_Clear bit = 0,
    @Instructions nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[Project]
    SET
        [EnvironmentID] = ISNULL(@EnvironmentID, [EnvironmentID]),
        [ParentID] = CASE WHEN @ParentID_Clear = 1 THEN NULL ELSE ISNULL(@ParentID, [ParentID]) END,
        [Name] = ISNULL(@Name, [Name]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [Color] = CASE WHEN @Color_Clear = 1 THEN NULL ELSE ISNULL(@Color, [Color]) END,
        [Icon] = CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, [Icon]) END,
        [IsArchived] = ISNULL(@IsArchived, [IsArchived]),
        [OwnerUserID] = CASE WHEN @OwnerUserID_Clear = 1 THEN NULL ELSE ISNULL(@OwnerUserID, [OwnerUserID]) END,
        [Instructions] = CASE WHEN @Instructions_Clear = 1 THEN NULL ELSE ISNULL(@Instructions, [Instructions]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwProjects] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwProjects]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateProject] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateProject] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateProject] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateProject] TO [cdp_UI], [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Project table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateProject]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateProject];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateProject
ON [${flyway:defaultSchema}].[Project]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[Project]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[Project] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Projects */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateProject] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateProject] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateProject] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateProject] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Projects */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Projects
-- Item: spDeleteProject
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR Project
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteProject]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteProject];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteProject]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[Project]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteProject] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteProject] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteProject] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteProject] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Projects */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteProject] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteProject] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteProject] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteProject] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* SQL text to insert 5 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fafc983b-993c-48a3-8f11-53ebc9fd1141' OR (EntityID = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA' AND Name = 'Project')) BEGIN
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
            'fafc983b-993c-48a3-8f11-53ebc9fd1141',
            '813F4D79-0D13-42AA-98A7-4DCB3898E4DA', -- Entity: MJ: AI Agent User Policy Projects
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA'),
            'Project',
            'Project',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '71324eea-4479-4e16-b116-949dbce4d3fd' OR (EntityID = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND Name = 'Project')) BEGIN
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
            '71324eea-4479-4e16-b116-949dbce4d3fd',
            '08732213-770C-42E7-ACEE-554D7A60FCFF', -- Entity: MJ: Project Record Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF'),
            'Project',
            'Project',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0e469da1-3063-4773-a04c-c8ba41d7af06' OR (EntityID = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND Name = 'Entity')) BEGIN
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
            '0e469da1-3063-4773-a04c-c8ba41d7af06',
            '08732213-770C-42E7-ACEE-554D7A60FCFF', -- Entity: MJ: Project Record Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '680b6aa8-90bf-42d3-bef9-17fe7d782fc3' OR (EntityID = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND Name = 'ProjectLinkType')) BEGIN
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
            '680b6aa8-90bf-42d3-bef9-17fe7d782fc3',
            '08732213-770C-42E7-ACEE-554D7A60FCFF', -- Entity: MJ: Project Record Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF'),
            'ProjectLinkType',
            'Project Link Type',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '22a753d9-5bb2-4e60-87d1-cbf331415642' OR (EntityID = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND Name = 'AddedByUser')) BEGIN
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
            '22a753d9-5bb2-4e60-87d1-cbf331415642',
            '08732213-770C-42E7-ACEE-554D7A60FCFF', -- Entity: MJ: Project Record Links
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF'),
            'AddedByUser',
            'Added By User',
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


/* SQL text to sync auto-FK entity indexes for Cross-App Projects entities */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'f9eab93f-54c3-4620-9a81-c66fb5fb2a47', '08732213-770C-42E7-ACEE-554D7A60FCFF', 'IDX_AUTO_MJ_FKEY_ProjectRecordLink_AddedByUserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_ProjectRecordLink_AddedByUserID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0357075c-474b-4f20-94ae-bb026dace113', ei.[ID], '2738BC77-DA84-4F6A-94A3-3EC239F89DCD', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_ProjectRecordLink_AddedByUserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '45149ebf-d0f7-49d6-861c-bbbe49697869', '08732213-770C-42E7-ACEE-554D7A60FCFF', 'IDX_AUTO_MJ_FKEY_ProjectRecordLink_ProjectLinkTypeID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_ProjectRecordLink_ProjectLinkTypeID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '698d7131-ca00-4d92-8611-3126a1d87b41', ei.[ID], '5496F5ED-8773-4395-9A73-9F0B2045E32B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '08732213-770C-42E7-ACEE-554D7A60FCFF' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_ProjectRecordLink_ProjectLinkTypeID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8be375ae-9a59-47a3-80a5-746bc8d7f5c7', '813F4D79-0D13-42AA-98A7-4DCB3898E4DA', 'IDX_AUTO_MJ_FKEY_AIAgentUserPolicyProject_ProjectID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_AIAgentUserPolicyProject_ProjectID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd9fb2504-711c-4e58-ada2-6dcfc4834fa5', ei.[ID], '4D22E6DB-FFAD-4FA5-B707-9E863EE0B1E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '813F4D79-0D13-42AA-98A7-4DCB3898E4DA' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_AIAgentUserPolicyProject_ProjectID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
