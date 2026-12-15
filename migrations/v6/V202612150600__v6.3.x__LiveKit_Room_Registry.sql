-- =============================================================================
-- LiveKit Room Registry (MJ: Live Kit Room Registries)
-- =============================================================================
-- Multi-instance coordination registry for MJ-native LiveKit rooms: tracks
-- active host instance ownership, room owner user ID, active session bridge
-- count, optimistic CAS SIP room claim leases (SipClaimedBy / SipClaimExpiresAt),
-- compact turn-taking state snapshots (TurnStateJSON), and room/egress state
-- (RoomStateJSON).
--
-- CodeGen owns __mj_CreatedAt, __mj_UpdatedAt, and foreign-key indexes
-- (IDX_AUTO_MJ_FKEY_LiveKitRoomRegistry_*).
-- =============================================================================

CREATE TABLE [${flyway:defaultSchema}].[LiveKitRoomRegistry] (
    [ID] UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_LiveKitRoomRegistry_ID] DEFAULT (NEWSEQUENTIALID()),
    [RoomName] NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [HostInstanceID] NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [OwnerUserID] UNIQUEIDENTIFIER NULL,
    [SessionBridgeCount] INT NOT NULL
        CONSTRAINT [DF_LiveKitRoomRegistry_SessionBridgeCount] DEFAULT ((0)),
    [SipClaimedBy] NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [SipClaimExpiresAt] DATETIMEOFFSET NULL,
    [TurnStateJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [RoomStateJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [UpdatedAt] DATETIMEOFFSET NOT NULL
        CONSTRAINT [DF_LiveKitRoomRegistry_UpdatedAt] DEFAULT (GETUTCDATE()),
    CONSTRAINT [PK_LiveKitRoomRegistry] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_LiveKitRoomRegistry_RoomName] UNIQUE ([RoomName]),
    CONSTRAINT [FK_LiveKitRoomRegistry_OwnerUser]
        FOREIGN KEY ([OwnerUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [CK_LiveKitRoomRegistry_SessionBridgeCount]
        CHECK ([SessionBridgeCount] >= (0))
);
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Cross-instance coordination registry for LiveKit rooms, tracking host instance ownership, active session bridge counts, optimistic CAS SIP room claim leases, compact turn-state snapshots, and room/egress processing state.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'LiveKitRoomRegistry';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Unique normalized LiveKit room name (or well-known extension lease key) coordinated across MJAPI instances.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'LiveKitRoomRegistry',
    @level2type = N'COLUMN', @level2name = N'RoomName';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Identifier of the MJAPI host instance (hostname:port:pid:bootId) currently hosting or last updating this room.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'LiveKitRoomRegistry',
    @level2type = N'COLUMN', @level2name = N'HostInstanceID';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional MJ: Users ID of the user who created or owns the LiveKit room.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'LiveKitRoomRegistry',
    @level2type = N'COLUMN', @level2name = N'OwnerUserID';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Current count of active AI agent session bridges joined to this LiveKit room.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'LiveKitRoomRegistry',
    @level2type = N'COLUMN', @level2name = N'SessionBridgeCount';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Host instance ID currently holding the optimistic CAS SIP claim or extension watcher lease for this room.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'LiveKitRoomRegistry',
    @level2type = N'COLUMN', @level2name = N'SipClaimedBy';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'UTC timestamp when the current SIP room claim or extension lease expires and becomes eligible for CAS takeover.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'LiveKitRoomRegistry',
    @level2type = N'COLUMN', @level2name = N'SipClaimExpiresAt';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'JSON-serialized compact turn-taking snapshot (mj.turn) for cross-instance observability and fallback queries.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'LiveKitRoomRegistry',
    @level2type = N'COLUMN', @level2name = N'TurnStateJSON';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'JSON-serialized room coordination state including processed egress recording outcomes and active bridge metadata.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'LiveKitRoomRegistry',
    @level2type = N'COLUMN', @level2name = N'RoomStateJSON';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'UTC timestamp of the most recent registry lease or state update.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'LiveKitRoomRegistry',
    @level2type = N'COLUMN', @level2name = N'UpdatedAt';
GO






















































-- =============================================================================
-- GENERATED BY MemberJunction CodeGen — DO NOT EDIT BY HAND
-- =============================================================================

/* SQL generated to create new entity MJ: Live Kit Room Registries */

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
         '1040481a-8759-44c7-b579-5b3feb1593a6',
         'MJ: Live Kit Room Registries',
         'Live Kit Room Registries',
         'Cross-instance coordination registry for LiveKit rooms, tracking host instance ownership, active session bridge counts, optimistic CAS SIP room claim leases, compact turn-state snapshots, and room/egress processing state.',
         NULL,
         'LiveKitRoomRegistry',
         'vwLiveKitRoomRegistries',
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

/* SQL generated to add entity MJ: Live Kit Room Registries to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '1040481a-8759-44c7-b579-5b3feb1593a6', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: Live Kit Room Registries for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('1040481a-8759-44c7-b579-5b3feb1593a6' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('1040481a-8759-44c7-b579-5b3feb1593a6' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Live Kit Room Registries for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('1040481a-8759-44c7-b579-5b3feb1593a6' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('1040481a-8759-44c7-b579-5b3feb1593a6' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Live Kit Room Registries for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('1040481a-8759-44c7-b579-5b3feb1593a6' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('1040481a-8759-44c7-b579-5b3feb1593a6' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.LiveKitRoomRegistry */
ALTER TABLE [${flyway:defaultSchema}].[LiveKitRoomRegistry] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.LiveKitRoomRegistry */
UPDATE [${flyway:defaultSchema}].[LiveKitRoomRegistry] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.LiveKitRoomRegistry */
ALTER TABLE [${flyway:defaultSchema}].[LiveKitRoomRegistry] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.LiveKitRoomRegistry */
ALTER TABLE [${flyway:defaultSchema}].[LiveKitRoomRegistry] ADD CONSTRAINT [DF___mj_LiveKitRoomRegistry___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.LiveKitRoomRegistry */
ALTER TABLE [${flyway:defaultSchema}].[LiveKitRoomRegistry] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.LiveKitRoomRegistry */
UPDATE [${flyway:defaultSchema}].[LiveKitRoomRegistry] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.LiveKitRoomRegistry */
ALTER TABLE [${flyway:defaultSchema}].[LiveKitRoomRegistry] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.LiveKitRoomRegistry */
ALTER TABLE [${flyway:defaultSchema}].[LiveKitRoomRegistry] ADD CONSTRAINT [DF___mj_LiveKitRoomRegistry___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to insert 12 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd273b4c7-9468-4c19-a3af-566768959fe6' OR (EntityID = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND Name = 'ID')) BEGIN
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
            'd273b4c7-9468-4c19-a3af-566768959fe6',
            '1040481A-8759-44C7-B579-5B3FEB1593A6', -- Entity: MJ: Live Kit Room Registries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fdcc4c08-ad9b-43b5-9aee-91df3afb36e0' OR (EntityID = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND Name = 'RoomName')) BEGIN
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
            'fdcc4c08-ad9b-43b5-9aee-91df3afb36e0',
            '1040481A-8759-44C7-B579-5B3FEB1593A6', -- Entity: MJ: Live Kit Room Registries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6'),
            'RoomName',
            'Room Name',
            'Unique normalized LiveKit room name (or well-known extension lease key) coordinated across MJAPI instances.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6c947cdd-3131-479d-b2f4-dc6276d2176b' OR (EntityID = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND Name = 'HostInstanceID')) BEGIN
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
            '6c947cdd-3131-479d-b2f4-dc6276d2176b',
            '1040481A-8759-44C7-B579-5B3FEB1593A6', -- Entity: MJ: Live Kit Room Registries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6'),
            'HostInstanceID',
            'Host Instance ID',
            'Identifier of the MJAPI host instance (hostname:port:pid:bootId) currently hosting or last updating this room.',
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'dbbd8d1a-0eef-49a4-a409-281be6694349' OR (EntityID = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND Name = 'OwnerUserID')) BEGIN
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
            'dbbd8d1a-0eef-49a4-a409-281be6694349',
            '1040481A-8759-44C7-B579-5B3FEB1593A6', -- Entity: MJ: Live Kit Room Registries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6'),
            'OwnerUserID',
            'Owner User ID',
            'Optional MJ: Users ID of the user who created or owns the LiveKit room.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '437c8002-0a9a-471c-9193-7387f29fb896' OR (EntityID = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND Name = 'SessionBridgeCount')) BEGIN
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
            '437c8002-0a9a-471c-9193-7387f29fb896',
            '1040481A-8759-44C7-B579-5B3FEB1593A6', -- Entity: MJ: Live Kit Room Registries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6'),
            'SessionBridgeCount',
            'Session Bridge Count',
            'Current count of active AI agent session bridges joined to this LiveKit room.',
            'int',
            4,
            10,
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6876bf6b-ce1e-40b6-80df-c7945743a419' OR (EntityID = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND Name = 'SipClaimedBy')) BEGIN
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
            '6876bf6b-ce1e-40b6-80df-c7945743a419',
            '1040481A-8759-44C7-B579-5B3FEB1593A6', -- Entity: MJ: Live Kit Room Registries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6'),
            'SipClaimedBy',
            'Sip Claimed By',
            'Host instance ID currently holding the optimistic CAS SIP claim or extension watcher lease for this room.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8e18c601-2da5-4de9-b625-3588aaebfb78' OR (EntityID = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND Name = 'SipClaimExpiresAt')) BEGIN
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
            '8e18c601-2da5-4de9-b625-3588aaebfb78',
            '1040481A-8759-44C7-B579-5B3FEB1593A6', -- Entity: MJ: Live Kit Room Registries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6'),
            'SipClaimExpiresAt',
            'Sip Claim Expires At',
            'UTC timestamp when the current SIP room claim or extension lease expires and becomes eligible for CAS takeover.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd2fac940-4b08-4332-bb1f-678a40c7ef7e' OR (EntityID = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND Name = 'TurnStateJSON')) BEGIN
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
            'd2fac940-4b08-4332-bb1f-678a40c7ef7e',
            '1040481A-8759-44C7-B579-5B3FEB1593A6', -- Entity: MJ: Live Kit Room Registries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6'),
            'TurnStateJSON',
            'Turn State JSON',
            'JSON-serialized compact turn-taking snapshot (mj.turn) for cross-instance observability and fallback queries.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9052f0ad-aacc-4f4d-b5d8-e8aec35c3909' OR (EntityID = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND Name = 'RoomStateJSON')) BEGIN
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
            '9052f0ad-aacc-4f4d-b5d8-e8aec35c3909',
            '1040481A-8759-44C7-B579-5B3FEB1593A6', -- Entity: MJ: Live Kit Room Registries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6'),
            'RoomStateJSON',
            'Room State JSON',
            'JSON-serialized room coordination state including processed egress recording outcomes and active bridge metadata.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e6778e7a-c136-4d44-a0ea-18a4ed34d4d4' OR (EntityID = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND Name = 'UpdatedAt')) BEGIN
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
            'e6778e7a-c136-4d44-a0ea-18a4ed34d4d4',
            '1040481A-8759-44C7-B579-5B3FEB1593A6', -- Entity: MJ: Live Kit Room Registries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6'),
            'UpdatedAt',
            'Updated At',
            'UTC timestamp of the most recent registry lease or state update.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '96171e93-790d-4e0a-8c70-3e896b21001d' OR (EntityID = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND Name = '__mj_CreatedAt')) BEGIN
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
            '96171e93-790d-4e0a-8c70-3e896b21001d',
            '1040481A-8759-44C7-B579-5B3FEB1593A6', -- Entity: MJ: Live Kit Room Registries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '56242296-c394-4d70-9f58-d076a162e3a0' OR (EntityID = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '56242296-c394-4d70-9f58-d076a162e3a0',
            '1040481A-8759-44C7-B579-5B3FEB1593A6', -- Entity: MJ: Live Kit Room Registries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6'),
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
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('1a4af1f5-6aa2-4b47-abe0-2da217675d48', '1040481A-8759-44C7-B579-5B3FEB1593A6', 'UQ_LiveKitRoomRegistry_RoomName', 'RoomName', NULL);

/* SQL text to sync entity indexes (2 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '510e5f7c-0732-43e7-930b-330150ea4d4d', '1040481A-8759-44C7-B579-5B3FEB1593A6', 'PK_LiveKitRoomRegistry', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND existing.[Name] = 'PK_LiveKitRoomRegistry');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a9007f7c-9acc-485f-8259-d757e00cb527', ei.[ID], 'D273B4C7-9468-4C19-A3AF-566768959FE6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND ei.[Name] = 'PK_LiveKitRoomRegistry' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'c3921318-5f79-45b2-98a4-6f4a8e211baa', '1040481A-8759-44C7-B579-5B3FEB1593A6', 'UQ_LiveKitRoomRegistry_RoomName', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND existing.[Name] = 'UQ_LiveKitRoomRegistry_RoomName');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9d3a232b-49bb-4d21-8416-f1e176e92cc0', ei.[ID], 'FDCC4C08-AD9B-43B5-9AEE-91DF3AFB36E0', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND ei.[Name] = 'UQ_LiveKitRoomRegistry_RoomName' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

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


/* Create Entity Relationship: MJ: Users -> MJ: Live Kit Room Registries (One To Many via OwnerUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '8af9c397-cee0-47f2-8023-f82607288df1' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND [RelatedEntityJoinField] = 'OwnerUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('8af9c397-cee0-47f2-8023-f82607288df1', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '1040481A-8759-44C7-B579-5B3FEB1593A6', 'OwnerUserID', 'One To Many', 1, 1, 167, GETUTCDATE(), GETUTCDATE())
   END;

/* SQL text to update entity field related entity name field map for entity field ID DBBD8D1A-0EEF-49A4-A409-281BE6694349 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='DBBD8D1A-0EEF-49A4-A409-281BE6694349', @RelatedEntityNameFieldMap='OwnerUser';

/* Index for Foreign Keys for LiveKitRoomRegistry */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Live Kit Room Registries
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key OwnerUserID in table LiveKitRoomRegistry
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_LiveKitRoomRegistry_OwnerUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[LiveKitRoomRegistry]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[LiveKitRoomRegistry]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_LiveKitRoomRegistry_OwnerUserID ON [${flyway:defaultSchema}].[LiveKitRoomRegistry] ([OwnerUserID]);

/* Base View SQL for MJ: Live Kit Room Registries */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Live Kit Room Registries
-- Item: vwLiveKitRoomRegistries
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Live Kit Room Registries
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  LiveKitRoomRegistry
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwLiveKitRoomRegistries]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwLiveKitRoomRegistries];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwLiveKitRoomRegistries]
AS
SELECT
    l.*,
    MJUser_OwnerUserID.[Name] AS [OwnerUser]
FROM
    [${flyway:defaultSchema}].[LiveKitRoomRegistry] AS l
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OwnerUserID
  ON
    [l].[OwnerUserID] = MJUser_OwnerUserID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwLiveKitRoomRegistries] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Live Kit Room Registries */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Live Kit Room Registries
-- Item: Permissions for vwLiveKitRoomRegistries
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwLiveKitRoomRegistries] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Live Kit Room Registries */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Live Kit Room Registries
-- Item: spCreateLiveKitRoomRegistry
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR LiveKitRoomRegistry
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateLiveKitRoomRegistry]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateLiveKitRoomRegistry];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateLiveKitRoomRegistry]
    @ID uniqueidentifier = NULL,
    @RoomName nvarchar(255),
    @HostInstanceID_Clear bit = 0,
    @HostInstanceID nvarchar(255) = NULL,
    @OwnerUserID_Clear bit = 0,
    @OwnerUserID uniqueidentifier = NULL,
    @SessionBridgeCount int = NULL,
    @SipClaimedBy_Clear bit = 0,
    @SipClaimedBy nvarchar(255) = NULL,
    @SipClaimExpiresAt_Clear bit = 0,
    @SipClaimExpiresAt datetimeoffset = NULL,
    @TurnStateJSON_Clear bit = 0,
    @TurnStateJSON nvarchar(MAX) = NULL,
    @RoomStateJSON_Clear bit = 0,
    @RoomStateJSON nvarchar(MAX) = NULL,
    @UpdatedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[LiveKitRoomRegistry]
            (
                [ID],
                [RoomName],
                [HostInstanceID],
                [OwnerUserID],
                [SessionBridgeCount],
                [SipClaimedBy],
                [SipClaimExpiresAt],
                [TurnStateJSON],
                [RoomStateJSON],
                [UpdatedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @RoomName,
                CASE WHEN @HostInstanceID_Clear = 1 THEN NULL ELSE ISNULL(@HostInstanceID, NULL) END,
                CASE WHEN @OwnerUserID_Clear = 1 THEN NULL ELSE ISNULL(@OwnerUserID, NULL) END,
                ISNULL(@SessionBridgeCount, 0),
                CASE WHEN @SipClaimedBy_Clear = 1 THEN NULL ELSE ISNULL(@SipClaimedBy, NULL) END,
                CASE WHEN @SipClaimExpiresAt_Clear = 1 THEN NULL ELSE ISNULL(@SipClaimExpiresAt, NULL) END,
                CASE WHEN @TurnStateJSON_Clear = 1 THEN NULL ELSE ISNULL(@TurnStateJSON, NULL) END,
                CASE WHEN @RoomStateJSON_Clear = 1 THEN NULL ELSE ISNULL(@RoomStateJSON, NULL) END,
                ISNULL(@UpdatedAt, getutcdate())
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[LiveKitRoomRegistry]
            (
                [RoomName],
                [HostInstanceID],
                [OwnerUserID],
                [SessionBridgeCount],
                [SipClaimedBy],
                [SipClaimExpiresAt],
                [TurnStateJSON],
                [RoomStateJSON],
                [UpdatedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @RoomName,
                CASE WHEN @HostInstanceID_Clear = 1 THEN NULL ELSE ISNULL(@HostInstanceID, NULL) END,
                CASE WHEN @OwnerUserID_Clear = 1 THEN NULL ELSE ISNULL(@OwnerUserID, NULL) END,
                ISNULL(@SessionBridgeCount, 0),
                CASE WHEN @SipClaimedBy_Clear = 1 THEN NULL ELSE ISNULL(@SipClaimedBy, NULL) END,
                CASE WHEN @SipClaimExpiresAt_Clear = 1 THEN NULL ELSE ISNULL(@SipClaimExpiresAt, NULL) END,
                CASE WHEN @TurnStateJSON_Clear = 1 THEN NULL ELSE ISNULL(@TurnStateJSON, NULL) END,
                CASE WHEN @RoomStateJSON_Clear = 1 THEN NULL ELSE ISNULL(@RoomStateJSON, NULL) END,
                ISNULL(@UpdatedAt, getutcdate())
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwLiveKitRoomRegistries] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateLiveKitRoomRegistry] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Live Kit Room Registries */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateLiveKitRoomRegistry] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Live Kit Room Registries */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Live Kit Room Registries
-- Item: spUpdateLiveKitRoomRegistry
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR LiveKitRoomRegistry
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateLiveKitRoomRegistry]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateLiveKitRoomRegistry];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateLiveKitRoomRegistry]
    @ID uniqueidentifier,
    @RoomName nvarchar(255) = NULL,
    @HostInstanceID_Clear bit = 0,
    @HostInstanceID nvarchar(255) = NULL,
    @OwnerUserID_Clear bit = 0,
    @OwnerUserID uniqueidentifier = NULL,
    @SessionBridgeCount int = NULL,
    @SipClaimedBy_Clear bit = 0,
    @SipClaimedBy nvarchar(255) = NULL,
    @SipClaimExpiresAt_Clear bit = 0,
    @SipClaimExpiresAt datetimeoffset = NULL,
    @TurnStateJSON_Clear bit = 0,
    @TurnStateJSON nvarchar(MAX) = NULL,
    @RoomStateJSON_Clear bit = 0,
    @RoomStateJSON nvarchar(MAX) = NULL,
    @UpdatedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[LiveKitRoomRegistry]
    SET
        [RoomName] = ISNULL(@RoomName, [RoomName]),
        [HostInstanceID] = CASE WHEN @HostInstanceID_Clear = 1 THEN NULL ELSE ISNULL(@HostInstanceID, [HostInstanceID]) END,
        [OwnerUserID] = CASE WHEN @OwnerUserID_Clear = 1 THEN NULL ELSE ISNULL(@OwnerUserID, [OwnerUserID]) END,
        [SessionBridgeCount] = ISNULL(@SessionBridgeCount, [SessionBridgeCount]),
        [SipClaimedBy] = CASE WHEN @SipClaimedBy_Clear = 1 THEN NULL ELSE ISNULL(@SipClaimedBy, [SipClaimedBy]) END,
        [SipClaimExpiresAt] = CASE WHEN @SipClaimExpiresAt_Clear = 1 THEN NULL ELSE ISNULL(@SipClaimExpiresAt, [SipClaimExpiresAt]) END,
        [TurnStateJSON] = CASE WHEN @TurnStateJSON_Clear = 1 THEN NULL ELSE ISNULL(@TurnStateJSON, [TurnStateJSON]) END,
        [RoomStateJSON] = CASE WHEN @RoomStateJSON_Clear = 1 THEN NULL ELSE ISNULL(@RoomStateJSON, [RoomStateJSON]) END,
        [UpdatedAt] = ISNULL(@UpdatedAt, [UpdatedAt]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwLiveKitRoomRegistries] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwLiveKitRoomRegistries]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateLiveKitRoomRegistry] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the LiveKitRoomRegistry table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateLiveKitRoomRegistry]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateLiveKitRoomRegistry];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateLiveKitRoomRegistry
ON [${flyway:defaultSchema}].[LiveKitRoomRegistry]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[LiveKitRoomRegistry]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[LiveKitRoomRegistry] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Live Kit Room Registries */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateLiveKitRoomRegistry] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Live Kit Room Registries */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Live Kit Room Registries
-- Item: spDeleteLiveKitRoomRegistry
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR LiveKitRoomRegistry
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteLiveKitRoomRegistry]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteLiveKitRoomRegistry];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteLiveKitRoomRegistry]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[LiveKitRoomRegistry]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteLiveKitRoomRegistry] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Live Kit Room Registries */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteLiveKitRoomRegistry] TO [cdp_Developer], [cdp_Integration];

/* SQL text to insert 1 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5a883407-d63d-4158-aba7-6bc5367a4536' OR (EntityID = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND Name = 'OwnerUser')) BEGIN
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
            '5a883407-d63d-4158-aba7-6bc5367a4536',
            '1040481A-8759-44C7-B579-5B3FEB1593A6', -- Entity: MJ: Live Kit Room Registries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6'),
            'OwnerUser',
            'Owner User',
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

/* SQL text to sync entity indexes (1 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ee148263-b884-4519-a8c5-f795f60bbffc', '1040481A-8759-44C7-B579-5B3FEB1593A6', 'IDX_AUTO_MJ_FKEY_LiveKitRoomRegistry_OwnerUserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_LiveKitRoomRegistry_OwnerUserID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'edaabda4-d517-428e-81a0-a43d1dd08353', ei.[ID], 'DBBD8D1A-0EEF-49A4-A409-281BE6694349', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1040481A-8759-44C7-B579-5B3FEB1593A6' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_LiveKitRoomRegistry_OwnerUserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

