-- =============================================================================
-- Meeting Provider Accounts (MJ: Meeting Provider Accounts)
-- =============================================================================
-- Additive table allowing administrators to configure one or more named accounts
-- per registered MJ: Meeting Providers platform (Zoom, Microsoft Teams, Google
-- Meet), binding an optional MJ: Credentials record, default MJStorage recording
-- destination (DefaultStorageAccountID, DefaultBaseDirectory), and JSON
-- configuration (default media selection, directory mode, naming templates).
--
-- CodeGen owns __mj_CreatedAt, __mj_UpdatedAt, and foreign-key indexes
-- (IDX_AUTO_MJ_FKEY_MeetingProviderAccount_*).
-- =============================================================================

CREATE TABLE [${flyway:defaultSchema}].[MeetingProviderAccount] (
    [ID] UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_MeetingProviderAccount_ID] DEFAULT (NEWSEQUENTIALID()),
    [MeetingProviderID] UNIQUEIDENTIFIER NOT NULL,
    [CredentialID] UNIQUEIDENTIFIER NULL,
    [Name] NVARCHAR(200) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Description] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Status] NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_MeetingProviderAccount_Status] DEFAULT (N'Active'),
    [IsDefault] BIT NOT NULL
        CONSTRAINT [DF_MeetingProviderAccount_IsDefault] DEFAULT ((0)),
    [DefaultStorageAccountID] UNIQUEIDENTIFIER NULL,
    [DefaultBaseDirectory] NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Configuration] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [LastVerifiedAt] DATETIMEOFFSET NULL,
    [LastErrorMessage] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    CONSTRAINT [PK_MeetingProviderAccount] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_MeetingProviderAccount_MeetingProvider]
        FOREIGN KEY ([MeetingProviderID]) REFERENCES [${flyway:defaultSchema}].[MeetingProvider]([ID]),
    CONSTRAINT [FK_MeetingProviderAccount_Credential]
        FOREIGN KEY ([CredentialID]) REFERENCES [${flyway:defaultSchema}].[Credential]([ID]),
    CONSTRAINT [FK_MeetingProviderAccount_DefaultStorageAccount]
        FOREIGN KEY ([DefaultStorageAccountID]) REFERENCES [${flyway:defaultSchema}].[FileStorageAccount]([ID]),
    CONSTRAINT [CK_MeetingProviderAccount_Status]
        CHECK ([Status] IN (N'Active', N'Inactive', N'Pending', N'Error'))
);
GO

CREATE UNIQUE NONCLUSTERED INDEX [UX_MeetingProviderAccount_DefaultPerProvider]
    ON [${flyway:defaultSchema}].[MeetingProviderAccount] ([MeetingProviderID])
    WHERE [IsDefault] = 1 AND [Status] = N'Active';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Named meeting provider accounts (for example corporate Zoom, divisional Teams, or regional Google Meet tenants) linked to MJ: Meeting Providers, optional MJ: Credentials, and default MJStorage recording sync destinations.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'MeetingProviderAccount';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Meeting platform registry entry (MJ: Meeting Providers) that this account belongs to.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'MeetingProviderAccount',
    @level2type = N'COLUMN', @level2name = N'MeetingProviderID';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional MJ: Credentials record supplying organization-wide API credentials for this meeting provider account.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'MeetingProviderAccount',
    @level2type = N'COLUMN', @level2name = N'CredentialID';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Human-readable display name identifying this meeting provider account.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'MeetingProviderAccount',
    @level2type = N'COLUMN', @level2name = N'Name';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional description of this meeting provider account, its tenant scope, and intended usage.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'MeetingProviderAccount',
    @level2type = N'COLUMN', @level2name = N'Description';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Operational lifecycle status of this meeting provider account (Active, Inactive, Pending, or Error).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'MeetingProviderAccount',
    @level2type = N'COLUMN', @level2name = N'Status';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Indicates whether this active account is the default account for its MeetingProviderID when callers do not pass an explicit MeetingProviderAccountID.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'MeetingProviderAccount',
    @level2type = N'COLUMN', @level2name = N'IsDefault';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional default MJ: File Storage Accounts record where recordings pulled through this meeting provider account are archived.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'MeetingProviderAccount',
    @level2type = N'COLUMN', @level2name = N'DefaultStorageAccountID';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional default base directory prefix inside DefaultStorageAccountID used when syncing recordings from this account.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'MeetingProviderAccount',
    @level2type = N'COLUMN', @level2name = N'DefaultBaseDirectory';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional JSON configuration specifying account-level defaults such as media selection, directory mode, naming templates, date format, and max file size.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'MeetingProviderAccount',
    @level2type = N'COLUMN', @level2name = N'Configuration';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Timestamp when connectivity and credentials for this meeting provider account were last verified.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'MeetingProviderAccount',
    @level2type = N'COLUMN', @level2name = N'LastVerifiedAt';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Most recent non-secret error message recorded during verification or meeting/recording operations for this account.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'MeetingProviderAccount',
    @level2type = N'COLUMN', @level2name = N'LastErrorMessage';
GO























































-- =============================================================================
-- GENERATED BY MEMBERJUNCTION CODEGEN TOOL — DO NOT EDIT BELOW THIS LINE
-- =============================================================================
-- Contains CodeGen-generated Entity, ApplicationEntity, EntityPermission,
-- __mj_CreatedAt/__mj_UpdatedAt columns, EntityField, EntityFieldValue,
-- EntityUniqueKey, EntityIndex/EntityIndexField, EntityRelationship,
-- IDX_AUTO_MJ_FKEY_* indexes, vwMeetingProviderAccounts,
-- spCreate/spUpdate/spDelete/trgUpdate routines, and role GRANT statements
-- strictly scoped to MJ: Meeting Provider Accounts (unrelated fresh-install
-- regenerations from other entities excluded per migrations/CLAUDE.md).
-- If the hand-written DDL above changes, re-run CodeGen and replace this block.
-- =============================================================================
/* SQL generated to create new entity MJ: Meeting Provider Accounts */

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
         'dd09538e-3f56-458d-908d-e71e3c749d9e',
         'MJ: Meeting Provider Accounts',
         'Meeting Provider Accounts',
         'Named meeting provider accounts (for example corporate Zoom, divisional Teams, or regional Google Meet tenants) linked to MJ: Meeting Providers, optional MJ: Credentials, and default MJStorage recording sync destinations.',
         NULL,
         'MeetingProviderAccount',
         'vwMeetingProviderAccounts',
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

/* SQL generated to add entity MJ: Meeting Provider Accounts to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'dd09538e-3f56-458d-908d-e71e3c749d9e', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: Meeting Provider Accounts for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('dd09538e-3f56-458d-908d-e71e3c749d9e' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('dd09538e-3f56-458d-908d-e71e3c749d9e' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Meeting Provider Accounts for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('dd09538e-3f56-458d-908d-e71e3c749d9e' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('dd09538e-3f56-458d-908d-e71e3c749d9e' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Meeting Provider Accounts for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('dd09538e-3f56-458d-908d-e71e3c749d9e' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('dd09538e-3f56-458d-908d-e71e3c749d9e' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.MeetingProviderAccount */
ALTER TABLE [${flyway:defaultSchema}].[MeetingProviderAccount] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.MeetingProviderAccount */
UPDATE [${flyway:defaultSchema}].[MeetingProviderAccount] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.MeetingProviderAccount */
ALTER TABLE [${flyway:defaultSchema}].[MeetingProviderAccount] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.MeetingProviderAccount */
ALTER TABLE [${flyway:defaultSchema}].[MeetingProviderAccount] ADD CONSTRAINT [DF___mj_MeetingProviderAccount___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.MeetingProviderAccount */
ALTER TABLE [${flyway:defaultSchema}].[MeetingProviderAccount] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.MeetingProviderAccount */
UPDATE [${flyway:defaultSchema}].[MeetingProviderAccount] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.MeetingProviderAccount */
ALTER TABLE [${flyway:defaultSchema}].[MeetingProviderAccount] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO


/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.MeetingProviderAccount */
ALTER TABLE [${flyway:defaultSchema}].[MeetingProviderAccount] ADD CONSTRAINT [DF___mj_MeetingProviderAccount___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO


/* SQL text to insert 14 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b0b8f6bb-bf1c-4363-afb5-0b1fb6c1cacc' OR (EntityID = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND Name = 'ID')) BEGIN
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
            'b0b8f6bb-bf1c-4363-afb5-0b1fb6c1cacc',
            'DD09538E-3F56-458D-908D-E71E3C749D9E', -- Entity: MJ: Meeting Provider Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f476914a-4cc8-4f24-99db-568d53837c08' OR (EntityID = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND Name = 'MeetingProviderID')) BEGIN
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
            'f476914a-4cc8-4f24-99db-568d53837c08',
            'DD09538E-3F56-458D-908D-E71E3C749D9E', -- Entity: MJ: Meeting Provider Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E'),
            'MeetingProviderID',
            'Meeting Provider ID',
            'Meeting platform registry entry (MJ: Meeting Providers) that this account belongs to.',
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
            '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b9833a9f-7308-4360-89c6-1683b0a1692e' OR (EntityID = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND Name = 'CredentialID')) BEGIN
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
            'b9833a9f-7308-4360-89c6-1683b0a1692e',
            'DD09538E-3F56-458D-908D-E71E3C749D9E', -- Entity: MJ: Meeting Provider Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E'),
            'CredentialID',
            'Credential ID',
            'Optional MJ: Credentials record supplying organization-wide API credentials for this meeting provider account.',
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
            '7E023DDF-82C6-4B0C-9650-8D35699B9FD0',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '57853182-7363-4231-9f92-8fe656f8811c' OR (EntityID = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND Name = 'Name')) BEGIN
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
            '57853182-7363-4231-9f92-8fe656f8811c',
            'DD09538E-3F56-458D-908D-E71E3C749D9E', -- Entity: MJ: Meeting Provider Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E'),
            'Name',
            'Name',
            'Human-readable display name identifying this meeting provider account.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'dc7a3a1f-404a-43cf-9896-e8c9ee11ff10' OR (EntityID = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND Name = 'Description')) BEGIN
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
            'dc7a3a1f-404a-43cf-9896-e8c9ee11ff10',
            'DD09538E-3F56-458D-908D-E71E3C749D9E', -- Entity: MJ: Meeting Provider Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E'),
            'Description',
            'Description',
            'Optional description of this meeting provider account, its tenant scope, and intended usage.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7936e2e5-0d45-49ec-bac5-96c356fe1e9c' OR (EntityID = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND Name = 'Status')) BEGIN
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
            '7936e2e5-0d45-49ec-bac5-96c356fe1e9c',
            'DD09538E-3F56-458D-908D-E71E3C749D9E', -- Entity: MJ: Meeting Provider Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E'),
            'Status',
            'Status',
            'Operational lifecycle status of this meeting provider account (Active, Inactive, Pending, or Error).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '510db576-424c-4537-9044-d38b3f415359' OR (EntityID = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND Name = 'IsDefault')) BEGIN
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
            '510db576-424c-4537-9044-d38b3f415359',
            'DD09538E-3F56-458D-908D-E71E3C749D9E', -- Entity: MJ: Meeting Provider Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E'),
            'IsDefault',
            'Is Default',
            'Indicates whether this active account is the default account for its MeetingProviderID when callers do not pass an explicit MeetingProviderAccountID.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '17d0ee11-c9e2-483d-805d-cb5e2e9108fa' OR (EntityID = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND Name = 'DefaultStorageAccountID')) BEGIN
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
            '17d0ee11-c9e2-483d-805d-cb5e2e9108fa',
            'DD09538E-3F56-458D-908D-E71E3C749D9E', -- Entity: MJ: Meeting Provider Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E'),
            'DefaultStorageAccountID',
            'Default Storage Account ID',
            'Optional default MJ: File Storage Accounts record where recordings pulled through this meeting provider account are archived.',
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
            '18033543-B80D-4BF7-ADAF-DE1AA2CF70D0',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '79d1acbf-1b5f-4e2d-8698-332d8304becb' OR (EntityID = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND Name = 'DefaultBaseDirectory')) BEGIN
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
            '79d1acbf-1b5f-4e2d-8698-332d8304becb',
            'DD09538E-3F56-458D-908D-E71E3C749D9E', -- Entity: MJ: Meeting Provider Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E'),
            'DefaultBaseDirectory',
            'Default Base Directory',
            'Optional default base directory prefix inside DefaultStorageAccountID used when syncing recordings from this account.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '968030f6-a0ce-4ef6-9567-602db71cde32' OR (EntityID = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND Name = 'Configuration')) BEGIN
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
            '968030f6-a0ce-4ef6-9567-602db71cde32',
            'DD09538E-3F56-458D-908D-E71E3C749D9E', -- Entity: MJ: Meeting Provider Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E'),
            'Configuration',
            'Configuration',
            'Optional JSON configuration specifying account-level defaults such as media selection, directory mode, naming templates, date format, and max file size.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '83689ca2-bfe2-438f-9da6-7623e2d22dbc' OR (EntityID = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND Name = 'LastVerifiedAt')) BEGIN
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
            '83689ca2-bfe2-438f-9da6-7623e2d22dbc',
            'DD09538E-3F56-458D-908D-E71E3C749D9E', -- Entity: MJ: Meeting Provider Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E'),
            'LastVerifiedAt',
            'Last Verified At',
            'Timestamp when connectivity and credentials for this meeting provider account were last verified.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b9978987-f129-474e-8c38-77077dc3a804' OR (EntityID = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND Name = 'LastErrorMessage')) BEGIN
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
            'b9978987-f129-474e-8c38-77077dc3a804',
            'DD09538E-3F56-458D-908D-E71E3C749D9E', -- Entity: MJ: Meeting Provider Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E'),
            'LastErrorMessage',
            'Last Error Message',
            'Most recent non-secret error message recorded during verification or meeting/recording operations for this account.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '10b6ebd2-016b-4fed-96ed-9c42fafe6b2e' OR (EntityID = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND Name = '__mj_CreatedAt')) BEGIN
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
            '10b6ebd2-016b-4fed-96ed-9c42fafe6b2e',
            'DD09538E-3F56-458D-908D-E71E3C749D9E', -- Entity: MJ: Meeting Provider Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '91b0fd7b-bd31-4801-9ffd-6fd13df39fce' OR (EntityID = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '91b0fd7b-bd31-4801-9ffd-6fd13df39fce',
            'DD09538E-3F56-458D-908D-E71E3C749D9E', -- Entity: MJ: Meeting Provider Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E'),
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

/* SQL text to sync entity unique keys (2 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('c43cad63-d2a3-4951-afe2-0050f691c443', 'DD09538E-3F56-458D-908D-E71E3C749D9E', 'UX_MeetingProviderAccount_DefaultPerProvider', 'MeetingProviderID', '([IsDefault]=(1) AND [Status]=N''Active'')');
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'b22782a6-9d48-4f76-b4c0-c56ef1559498', 'DD09538E-3F56-458D-908D-E71E3C749D9E', 'PK_MeetingProviderAccount', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND existing.[Name] = 'PK_MeetingProviderAccount');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3017cffe-25fd-4af4-83dd-43de4abf3388', ei.[ID], 'B0B8F6BB-BF1C-4363-AFB5-0B1FB6C1CACC', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND ei.[Name] = 'PK_MeetingProviderAccount' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '146a1b5e-26d7-40d8-b69c-3ffebad2c658', 'DD09538E-3F56-458D-908D-E71E3C749D9E', 'UX_MeetingProviderAccount_DefaultPerProvider', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([IsDefault]=(1) AND [Status]=N''Active'')', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND existing.[Name] = 'UX_MeetingProviderAccount_DefaultPerProvider');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4f08369c-98cb-430d-8fbc-cb92d0347d56', ei.[ID], 'F476914A-4CC8-4F24-99DB-568D53837C08', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND ei.[Name] = 'UX_MeetingProviderAccount_DefaultPerProvider' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('7a3c0fc8-eacf-4a06-93ca-d05df032a56a', '7936E2E5-0D45-49EC-BAC5-96C356FE1E9C', 1, 'Active', 'Active', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('b70d0614-8320-418a-9879-a1fa83a77cab', '7936E2E5-0D45-49EC-BAC5-96C356FE1E9C', 2, 'Error', 'Error', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4d861d2c-47b0-4246-8fbc-2d6bd296a495', '7936E2E5-0D45-49EC-BAC5-96C356FE1E9C', 3, 'Inactive', 'Inactive', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('fb095b01-8b2e-467d-ae14-5d64f78ddf9f', '7936E2E5-0D45-49EC-BAC5-96C356FE1E9C', 4, 'Pending', 'Pending', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 7936E2E5-0D45-49EC-BAC5-96C356FE1E9C */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='7936E2E5-0D45-49EC-BAC5-96C356FE1E9C';


/* Create Entity Relationship: MJ: Meeting Providers -> MJ: Meeting Provider Accounts (One To Many via MeetingProviderID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '2c37aec4-ef8f-4427-9731-762f08a3c478' OR ([EntityID] = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND [RelatedEntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND [RelatedEntityJoinField] = 'MeetingProviderID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('2c37aec4-ef8f-4427-9731-762f08a3c478', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', 'DD09538E-3F56-458D-908D-E71E3C749D9E', 'MeetingProviderID', 'One To Many', 1, 1, 2, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Credentials -> MJ: Meeting Provider Accounts (One To Many via CredentialID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '1b6f27de-a6de-4dd2-93df-d693b2940fa4' OR ([EntityID] = '7E023DDF-82C6-4B0C-9650-8D35699B9FD0' AND [RelatedEntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND [RelatedEntityJoinField] = 'CredentialID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('1b6f27de-a6de-4dd2-93df-d693b2940fa4', '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', 'DD09538E-3F56-458D-908D-E71E3C749D9E', 'CredentialID', 'One To Many', 1, 1, 20, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: File Storage Accounts -> MJ: Meeting Provider Accounts (One To Many via DefaultStorageAccountID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'f5271b21-787a-4086-8369-9a75e02a8fbf' OR ([EntityID] = '18033543-B80D-4BF7-ADAF-DE1AA2CF70D0' AND [RelatedEntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND [RelatedEntityJoinField] = 'DefaultStorageAccountID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('f5271b21-787a-4086-8369-9a75e02a8fbf', '18033543-B80D-4BF7-ADAF-DE1AA2CF70D0', 'DD09538E-3F56-458D-908D-E71E3C749D9E', 'DefaultStorageAccountID', 'One To Many', 1, 1, 7, GETUTCDATE(), GETUTCDATE())
   END;
GO

/* SQL text to update entity field related entity name field map for entity field ID F476914A-4CC8-4F24-99DB-568D53837C08 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='F476914A-4CC8-4F24-99DB-568D53837C08', @RelatedEntityNameFieldMap='MeetingProvider';
/* SQL text to update entity field related entity name field map for entity field ID B9833A9F-7308-4360-89C6-1683B0A1692E */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='B9833A9F-7308-4360-89C6-1683B0A1692E', @RelatedEntityNameFieldMap='Credential';
/* SQL text to update entity field related entity name field map for entity field ID 17D0EE11-C9E2-483D-805D-CB5E2E9108FA */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='17D0EE11-C9E2-483D-805D-CB5E2E9108FA', @RelatedEntityNameFieldMap='DefaultStorageAccount';
GO

/* Index for Foreign Keys for MeetingProviderAccount */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Provider Accounts
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key MeetingProviderID in table MeetingProviderAccount
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MeetingProviderAccount_MeetingProviderID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingProviderAccount]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingProviderAccount]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'MeetingProviderID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_MeetingProviderAccount_MeetingProviderID ON [${flyway:defaultSchema}].[MeetingProviderAccount] ([MeetingProviderID]);

-- Index for foreign key CredentialID in table MeetingProviderAccount
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MeetingProviderAccount_CredentialID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingProviderAccount]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingProviderAccount]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'CredentialID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_MeetingProviderAccount_CredentialID ON [${flyway:defaultSchema}].[MeetingProviderAccount] ([CredentialID]);

-- Index for foreign key DefaultStorageAccountID in table MeetingProviderAccount
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MeetingProviderAccount_DefaultStorageAccountID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingProviderAccount]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingProviderAccount]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DefaultStorageAccountID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_MeetingProviderAccount_DefaultStorageAccountID ON [${flyway:defaultSchema}].[MeetingProviderAccount] ([DefaultStorageAccountID]);

/* Base View SQL for MJ: Meeting Provider Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Provider Accounts
-- Item: vwMeetingProviderAccounts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Meeting Provider Accounts
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  MeetingProviderAccount
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwMeetingProviderAccounts]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwMeetingProviderAccounts];
GO


CREATE VIEW [${flyway:defaultSchema}].[vwMeetingProviderAccounts]
AS
SELECT
    m.*,
    MJMeetingProvider_MeetingProviderID.[Name] AS [MeetingProvider],
    MJCredential_CredentialID.[Name] AS [Credential],
    MJFileStorageAccount_DefaultStorageAccountID.[Name] AS [DefaultStorageAccount]
FROM
    [${flyway:defaultSchema}].[MeetingProviderAccount] AS m
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[MeetingProvider] AS MJMeetingProvider_MeetingProviderID
  ON
    [m].[MeetingProviderID] = MJMeetingProvider_MeetingProviderID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Credential] AS MJCredential_CredentialID
  ON
    [m].[CredentialID] = MJCredential_CredentialID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[FileStorageAccount] AS MJFileStorageAccount_DefaultStorageAccountID
  ON
    [m].[DefaultStorageAccountID] = MJFileStorageAccount_DefaultStorageAccountID.[ID]
GO

GRANT SELECT ON [${flyway:defaultSchema}].[vwMeetingProviderAccounts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Meeting Provider Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Provider Accounts
-- Item: Permissions for vwMeetingProviderAccounts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwMeetingProviderAccounts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Meeting Provider Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Provider Accounts
-- Item: spCreateMeetingProviderAccount
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR MeetingProviderAccount
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateMeetingProviderAccount]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateMeetingProviderAccount];
GO


CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateMeetingProviderAccount]
    @ID uniqueidentifier = NULL,
    @MeetingProviderID uniqueidentifier,
    @CredentialID_Clear bit = 0,
    @CredentialID uniqueidentifier = NULL,
    @Name nvarchar(200),
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @Status nvarchar(20) = NULL,
    @IsDefault bit = NULL,
    @DefaultStorageAccountID_Clear bit = 0,
    @DefaultStorageAccountID uniqueidentifier = NULL,
    @DefaultBaseDirectory_Clear bit = 0,
    @DefaultBaseDirectory nvarchar(500) = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @LastVerifiedAt_Clear bit = 0,
    @LastVerifiedAt datetimeoffset = NULL,
    @LastErrorMessage_Clear bit = 0,
    @LastErrorMessage nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[MeetingProviderAccount]
            (
                [ID],
                [MeetingProviderID],
                [CredentialID],
                [Name],
                [Description],
                [Status],
                [IsDefault],
                [DefaultStorageAccountID],
                [DefaultBaseDirectory],
                [Configuration],
                [LastVerifiedAt],
                [LastErrorMessage]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @MeetingProviderID,
                CASE WHEN @CredentialID_Clear = 1 THEN NULL ELSE ISNULL(@CredentialID, NULL) END,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@Status, 'Active'),
                ISNULL(@IsDefault, 0),
                CASE WHEN @DefaultStorageAccountID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultStorageAccountID, NULL) END,
                CASE WHEN @DefaultBaseDirectory_Clear = 1 THEN NULL ELSE ISNULL(@DefaultBaseDirectory, NULL) END,
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @LastVerifiedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastVerifiedAt, NULL) END,
                CASE WHEN @LastErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@LastErrorMessage, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[MeetingProviderAccount]
            (
                [MeetingProviderID],
                [CredentialID],
                [Name],
                [Description],
                [Status],
                [IsDefault],
                [DefaultStorageAccountID],
                [DefaultBaseDirectory],
                [Configuration],
                [LastVerifiedAt],
                [LastErrorMessage]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @MeetingProviderID,
                CASE WHEN @CredentialID_Clear = 1 THEN NULL ELSE ISNULL(@CredentialID, NULL) END,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@Status, 'Active'),
                ISNULL(@IsDefault, 0),
                CASE WHEN @DefaultStorageAccountID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultStorageAccountID, NULL) END,
                CASE WHEN @DefaultBaseDirectory_Clear = 1 THEN NULL ELSE ISNULL(@DefaultBaseDirectory, NULL) END,
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @LastVerifiedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastVerifiedAt, NULL) END,
                CASE WHEN @LastErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@LastErrorMessage, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwMeetingProviderAccounts] WHERE [ID] = @__mj_InsertedID
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProviderAccount] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Meeting Provider Accounts */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingProviderAccount] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Meeting Provider Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Provider Accounts
-- Item: spUpdateMeetingProviderAccount
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR MeetingProviderAccount
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateMeetingProviderAccount]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateMeetingProviderAccount];
GO


CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateMeetingProviderAccount]
    @ID uniqueidentifier,
    @MeetingProviderID uniqueidentifier = NULL,
    @CredentialID_Clear bit = 0,
    @CredentialID uniqueidentifier = NULL,
    @Name nvarchar(200) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @Status nvarchar(20) = NULL,
    @IsDefault bit = NULL,
    @DefaultStorageAccountID_Clear bit = 0,
    @DefaultStorageAccountID uniqueidentifier = NULL,
    @DefaultBaseDirectory_Clear bit = 0,
    @DefaultBaseDirectory nvarchar(500) = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @LastVerifiedAt_Clear bit = 0,
    @LastVerifiedAt datetimeoffset = NULL,
    @LastErrorMessage_Clear bit = 0,
    @LastErrorMessage nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[MeetingProviderAccount]
    SET
        [MeetingProviderID] = ISNULL(@MeetingProviderID, [MeetingProviderID]),
        [CredentialID] = CASE WHEN @CredentialID_Clear = 1 THEN NULL ELSE ISNULL(@CredentialID, [CredentialID]) END,
        [Name] = ISNULL(@Name, [Name]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [Status] = ISNULL(@Status, [Status]),
        [IsDefault] = ISNULL(@IsDefault, [IsDefault]),
        [DefaultStorageAccountID] = CASE WHEN @DefaultStorageAccountID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultStorageAccountID, [DefaultStorageAccountID]) END,
        [DefaultBaseDirectory] = CASE WHEN @DefaultBaseDirectory_Clear = 1 THEN NULL ELSE ISNULL(@DefaultBaseDirectory, [DefaultBaseDirectory]) END,
        [Configuration] = CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, [Configuration]) END,
        [LastVerifiedAt] = CASE WHEN @LastVerifiedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastVerifiedAt, [LastVerifiedAt]) END,
        [LastErrorMessage] = CASE WHEN @LastErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@LastErrorMessage, [LastErrorMessage]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwMeetingProviderAccounts] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwMeetingProviderAccounts]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO


GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingProviderAccount] TO [cdp_Developer], [cdp_Integration]
GO


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the MeetingProviderAccount table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateMeetingProviderAccount]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateMeetingProviderAccount];
GO

CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateMeetingProviderAccount
ON [${flyway:defaultSchema}].[MeetingProviderAccount]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[MeetingProviderAccount]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[MeetingProviderAccount] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO


/* spUpdate Permissions for MJ: Meeting Provider Accounts */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingProviderAccount] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Meeting Provider Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Provider Accounts
-- Item: spDeleteMeetingProviderAccount
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR MeetingProviderAccount
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteMeetingProviderAccount]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteMeetingProviderAccount];
GO


CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteMeetingProviderAccount]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[MeetingProviderAccount]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingProviderAccount] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Meeting Provider Accounts */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingProviderAccount] TO [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Meeting Providers */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Providers
-- Item: spCreateMeetingProvider
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR MeetingProvider
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateMeetingProvider]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateMeetingProvider];
GO

/* SQL text to insert 3 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f1c7dbf7-f8ff-4251-a3cb-7190544c553c' OR (EntityID = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND Name = 'MeetingProvider')) BEGIN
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
            'f1c7dbf7-f8ff-4251-a3cb-7190544c553c',
            'DD09538E-3F56-458D-908D-E71E3C749D9E', -- Entity: MJ: Meeting Provider Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E'),
            'MeetingProvider',
            'Meeting Provider',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1854375d-9ff3-4687-87f6-9e18dbea9a96' OR (EntityID = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND Name = 'Credential')) BEGIN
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
            '1854375d-9ff3-4687-87f6-9e18dbea9a96',
            'DD09538E-3F56-458D-908D-E71E3C749D9E', -- Entity: MJ: Meeting Provider Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E'),
            'Credential',
            'Credential',
            NULL,
            'nvarchar',
            400,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9bf1f8c8-b412-48ee-bd26-c73727bfdaea' OR (EntityID = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND Name = 'DefaultStorageAccount')) BEGIN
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
            '9bf1f8c8-b412-48ee-bd26-c73727bfdaea',
            'DD09538E-3F56-458D-908D-E71E3C749D9E', -- Entity: MJ: Meeting Provider Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E'),
            'DefaultStorageAccount',
            'Default Storage Account',
            NULL,
            'nvarchar',
            400,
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

/* SQL text to sync entity indexes for MJ: Meeting Provider Accounts */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '22cb987f-e8ae-4e07-8d8f-e8014a7b6a09', 'DD09538E-3F56-458D-908D-E71E3C749D9E', 'IDX_AUTO_MJ_FKEY_MeetingProviderAccount_CredentialID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_MeetingProviderAccount_CredentialID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6f5c64c8-4f73-4141-8acf-8168ab93eb08', ei.[ID], 'B9833A9F-7308-4360-89C6-1683B0A1692E', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_MeetingProviderAccount_CredentialID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '91464da7-4c84-4bff-b610-e3cab004e1ed', 'DD09538E-3F56-458D-908D-E71E3C749D9E', 'IDX_AUTO_MJ_FKEY_MeetingProviderAccount_DefaultStorageAccountID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_MeetingProviderAccount_DefaultStorageAccountID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '93a9c68b-44a1-4e47-bc0b-5dd1b5a6a62a', ei.[ID], '17D0EE11-C9E2-483D-805D-CB5E2E9108FA', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_MeetingProviderAccount_DefaultStorageAccountID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8260a2a9-bbf8-4bc0-aeb3-05dab07684f8', 'DD09538E-3F56-458D-908D-E71E3C749D9E', 'IDX_AUTO_MJ_FKEY_MeetingProviderAccount_MeetingProviderID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_MeetingProviderAccount_MeetingProviderID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e8e4b1c1-dc4f-442d-abc8-3db409e564e3', ei.[ID], 'F476914A-4CC8-4F24-99DB-568D53837C08', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_MeetingProviderAccount_MeetingProviderID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
GO
