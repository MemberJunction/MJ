-- Schema migration for unified mobile/web push device registrations (UserPushDevice)
-- and the Push notification channel on UserNotificationType, UserNotificationPreference,
-- and ScopedNotificationConfig.
--
-- Conventions (migrations/CLAUDE.md):
--   - Plain DDL + sp_addextendedproperty only (no existence guards).
--   - COLLATE SQL_Latin1_General_CP1_CI_AS on every string column.
--   - __mj_CreatedAt / __mj_UpdatedAt and single-column FK indexes come from CodeGen.
--   - PostgreSQL counterpart generated via mj migrate convert --split --bake-codegen.

-- 1. Per-user push notification device registrations
CREATE TABLE [${flyway:defaultSchema}].[UserPushDevice] (
    [ID]               UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_UserPushDevice_ID] DEFAULT (NEWSEQUENTIALID()),
    [UserID]           UNIQUEIDENTIFIER NOT NULL,
    [Platform]         NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Provider]         NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_UserPushDevice_Provider] DEFAULT (N'Expo'),
    [DeviceToken]      NVARCHAR(400) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [SubscriptionData] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [InstallationID]   NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [DeviceName]       NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [AppSlug]          NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [IsActive]         BIT NOT NULL
        CONSTRAINT [DF_UserPushDevice_IsActive] DEFAULT (1),
    [LastSeenAt]       DATETIMEOFFSET NOT NULL
        CONSTRAINT [DF_UserPushDevice_LastSeenAt] DEFAULT (GETUTCDATE()),
    [LastError]        NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [LastErrorAt]      DATETIMEOFFSET NULL,
    CONSTRAINT [PK_UserPushDevice] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_UserPushDevice_User] FOREIGN KEY ([UserID])
        REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [UQ_UserPushDevice_User_Provider_Token] UNIQUE ([UserID], [Provider], [DeviceToken]),
    CONSTRAINT [CK_UserPushDevice_Platform] CHECK ([Platform] IN (N'iOS', N'Android', N'Web', N'Desktop')),
    CONSTRAINT [CK_UserPushDevice_Provider] CHECK ([Provider] IN (N'Expo', N'WebPush', N'APNs', N'FCM'))
);
GO

-- 2. Push channel columns on existing User Notification tables
ALTER TABLE [${flyway:defaultSchema}].[UserNotificationType]
    ADD [DefaultPush] BIT NOT NULL CONSTRAINT [DF_UserNotificationType_DefaultPush] DEFAULT (0);
GO

ALTER TABLE [${flyway:defaultSchema}].[UserNotificationPreference]
    ADD [PushEnabled] BIT NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[ScopedNotificationConfig]
    ADD [Push] NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[ScopedNotificationConfig]
    ADD CONSTRAINT [CK_ScopedNotificationConfig_Push] CHECK ([Push] IN (N'Allow', N'Deny'));

ALTER TABLE [${flyway:defaultSchema}].[ScopedNotificationConfig]
    DROP CONSTRAINT [CK_ScopedNotificationConfig_AnyChannel];

ALTER TABLE [${flyway:defaultSchema}].[ScopedNotificationConfig]
    ADD CONSTRAINT [CK_ScopedNotificationConfig_AnyChannel]
        CHECK ([InApp] IS NOT NULL OR [Email] IS NOT NULL OR [SMS] IS NOT NULL OR [Messaging] IS NOT NULL OR [Push] IS NOT NULL);
GO

-- Extended properties: UserPushDevice
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Registered mobile, web, or desktop push notification device endpoints owned by a MemberJunction user.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserPushDevice';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Client operating system or runtime platform for this push device (iOS, Android, Web, or Desktop).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserPushDevice',
    @level2type = N'COLUMN', @level2name = N'Platform';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Push transport provider that accepts DeviceToken (Expo, WebPush, APNs, or FCM).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserPushDevice',
    @level2type = N'COLUMN', @level2name = N'Provider';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Provider-issued push destination token or subscription endpoint (for example ExponentPushToken[...]).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserPushDevice',
    @level2type = N'COLUMN', @level2name = N'DeviceToken';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional JSON payload for providers requiring structured subscription credentials beyond DeviceToken (such as Web Push p256dh/auth keys).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserPushDevice',
    @level2type = N'COLUMN', @level2name = N'SubscriptionData';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional stable per-installation identifier allowing token refreshes to update the same logical device row.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserPushDevice',
    @level2type = N'COLUMN', @level2name = N'InstallationID';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional human-readable device label displayed in user notification settings.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserPushDevice',
    @level2type = N'COLUMN', @level2name = N'DeviceName';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Optional white-label application slug associating this device registration with a specific client app.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserPushDevice',
    @level2type = N'COLUMN', @level2name = N'AppSlug';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether this device is eligible to receive push notifications. Automatically set to 0 when the provider reports DeviceNotRegistered.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserPushDevice',
    @level2type = N'COLUMN', @level2name = N'IsActive';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'UTC timestamp when this device last registered or refreshed its push token.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserPushDevice',
    @level2type = N'COLUMN', @level2name = N'LastSeenAt';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Most recent push delivery error reported for this device, such as DeviceNotRegistered.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserPushDevice',
    @level2type = N'COLUMN', @level2name = N'LastError';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'UTC timestamp of the most recent push delivery error recorded in LastError.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserPushDevice',
    @level2type = N'COLUMN', @level2name = N'LastErrorAt';

-- Extended properties: Notification Push channel columns
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'Whether mobile/web push notifications (Push channel) are enabled by default for this type.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserNotificationType',
    @level2type = N'COLUMN', @level2name = N'DefaultPush';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'User preference for mobile/web push notifications (Push channel) (NULL = use default).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserNotificationPreference',
    @level2type = N'COLUMN', @level2name = N'PushEnabled';
EXEC sp_addextendedproperty @name = N'MS_Description',
    @value = N'The Push channel (mobile/web push notification): Allow, Deny, or NULL to leave it to the next row.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ScopedNotificationConfig',
    @level2type = N'COLUMN', @level2name = N'Push';
GO






















































/*************************************************************************************************
 * EVERYTHING BELOW THIS LINE WAS GENERATED BY THE MEMBERJUNCTION CODEGEN TOOL.
 *
 * It contains Entity and EntityField inserts for MJ: User Push Devices and the new Push channel
 * columns on MJ: User Notification Types (DefaultPush), MJ: User Notification Preferences
 * (PushEnabled), and MJ: Scoped Notification Configs (Push), along with __mj_CreatedAt and
 * __mj_UpdatedAt columns, EntityUniqueKey / EntityIndex / EntityFieldValue / EntityRelationship
 * metadata, foreign key indexes, base views, spCreate / spUpdate / spDelete procedures, update
 * triggers, and permission grants. Unrelated fresh-install regenerations of untouched entities
 * were excluded from this appended block.
 *
 * DO NOT EDIT BY HAND. If the hand-written DDL above changes, re-run CodeGen and replace this
 * entire generated section.
 *************************************************************************************************/

/* SQL generated to create new entity MJ: User Push Devices */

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
         '4fc30a03-fc6e-4fb6-a2d4-94518815310b',
         'MJ: User Push Devices',
         'User Push Devices',
         'Registered mobile, web, or desktop push notification device endpoints owned by a MemberJunction user.',
         NULL,
         'UserPushDevice',
         'vwUserPushDevices',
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

/* SQL generated to add entity MJ: User Push Devices to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '4fc30a03-fc6e-4fb6-a2d4-94518815310b', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: User Push Devices for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('4fc30a03-fc6e-4fb6-a2d4-94518815310b' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('4fc30a03-fc6e-4fb6-a2d4-94518815310b' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: User Push Devices for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('4fc30a03-fc6e-4fb6-a2d4-94518815310b' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('4fc30a03-fc6e-4fb6-a2d4-94518815310b' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: User Push Devices for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('4fc30a03-fc6e-4fb6-a2d4-94518815310b' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('4fc30a03-fc6e-4fb6-a2d4-94518815310b' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserPushDevice */
ALTER TABLE [${flyway:defaultSchema}].[UserPushDevice] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserPushDevice */
UPDATE [${flyway:defaultSchema}].[UserPushDevice] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserPushDevice */
ALTER TABLE [${flyway:defaultSchema}].[UserPushDevice] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.UserPushDevice */
ALTER TABLE [${flyway:defaultSchema}].[UserPushDevice] ADD CONSTRAINT [DF___mj_UserPushDevice___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserPushDevice */
ALTER TABLE [${flyway:defaultSchema}].[UserPushDevice] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserPushDevice */
UPDATE [${flyway:defaultSchema}].[UserPushDevice] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserPushDevice */
ALTER TABLE [${flyway:defaultSchema}].[UserPushDevice] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.UserPushDevice */
ALTER TABLE [${flyway:defaultSchema}].[UserPushDevice] ADD CONSTRAINT [DF___mj_UserPushDevice___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to insert 18 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9ca12e63-1ea1-4db8-8cdc-5300de7b46cc' OR (EntityID = '4B35F25F-D5E7-4489-B722-29B75AF384A8' AND Name = 'PushEnabled')) BEGIN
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
            '9ca12e63-1ea1-4db8-8cdc-5300de7b46cc',
            '4B35F25F-D5E7-4489-B722-29B75AF384A8', -- Entity: MJ: User Notification Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4B35F25F-D5E7-4489-B722-29B75AF384A8'),
            'PushEnabled',
            'Push Enabled',
            'User preference for mobile/web push notifications (Push channel) (NULL = use default).',
            'bit',
            1,
            1,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1af24a4c-0707-4f37-8323-faa13d8a15d0' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = 'ID')) BEGIN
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
            '1af24a4c-0707-4f37-8323-faa13d8a15d0',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4551b63a-455e-4772-ba80-71135cfffa98' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = 'UserID')) BEGIN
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
            '4551b63a-455e-4772-ba80-71135cfffa98',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
            'UserID',
            'User ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '86cc5b4f-fd5a-4185-ba91-199832ac345a' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = 'Platform')) BEGIN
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
            '86cc5b4f-fd5a-4185-ba91-199832ac345a',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
            'Platform',
            'Platform',
            'Client operating system or runtime platform for this push device (iOS, Android, Web, or Desktop).',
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd9945374-002b-495f-83fb-d06fc9cf4ca8' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = 'Provider')) BEGIN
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
            'd9945374-002b-495f-83fb-d06fc9cf4ca8',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
            'Provider',
            'Provider',
            'Push transport provider that accepts DeviceToken (Expo, WebPush, APNs, or FCM).',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Expo',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c6899bdb-41e1-4f2f-acd7-0a21a07333d5' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = 'DeviceToken')) BEGIN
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
            'c6899bdb-41e1-4f2f-acd7-0a21a07333d5',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
            'DeviceToken',
            'Device Token',
            'Provider-issued push destination token or subscription endpoint (for example ExponentPushToken[...]).',
            'nvarchar',
            800,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '10a0a339-8ab1-4683-8d11-d5d5a8cf4e57' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = 'SubscriptionData')) BEGIN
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
            '10a0a339-8ab1-4683-8d11-d5d5a8cf4e57',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
            'SubscriptionData',
            'Subscription Data',
            'Optional JSON payload for providers requiring structured subscription credentials beyond DeviceToken (such as Web Push p256dh/auth keys).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bbd2fbfd-4f43-47a3-84fb-7a04d68ffd96' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = 'InstallationID')) BEGIN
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
            'bbd2fbfd-4f43-47a3-84fb-7a04d68ffd96',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
            'InstallationID',
            'Installation ID',
            'Optional stable per-installation identifier allowing token refreshes to update the same logical device row.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7194f403-35b7-4336-9f36-69e734586d4c' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = 'DeviceName')) BEGIN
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
            '7194f403-35b7-4336-9f36-69e734586d4c',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
            'DeviceName',
            'Device Name',
            'Optional human-readable device label displayed in user notification settings.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '537d16e8-e925-4aa0-94f7-974702f8bb0d' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = 'AppSlug')) BEGIN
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
            '537d16e8-e925-4aa0-94f7-974702f8bb0d',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
            'AppSlug',
            'App Slug',
            'Optional white-label application slug associating this device registration with a specific client app.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3834771e-2240-4443-8471-18e989058978' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = 'IsActive')) BEGIN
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
            '3834771e-2240-4443-8471-18e989058978',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
            'IsActive',
            'Is Active',
            'Whether this device is eligible to receive push notifications. Automatically set to 0 when the provider reports DeviceNotRegistered.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9acec751-54ac-4092-8b53-845b20f50942' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = 'LastSeenAt')) BEGIN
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
            '9acec751-54ac-4092-8b53-845b20f50942',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
            'LastSeenAt',
            'Last Seen At',
            'UTC timestamp when this device last registered or refreshed its push token.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e107a8eb-4777-46de-bc17-24ff0e5cfb9e' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = 'LastError')) BEGIN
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
            'e107a8eb-4777-46de-bc17-24ff0e5cfb9e',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
            'LastError',
            'Last Error',
            'Most recent push delivery error reported for this device, such as DeviceNotRegistered.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '466f9d7e-07db-45ef-9cac-c7a9d50592a8' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = 'LastErrorAt')) BEGIN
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
            '466f9d7e-07db-45ef-9cac-c7a9d50592a8',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
            'LastErrorAt',
            'Last Error At',
            'UTC timestamp of the most recent push delivery error recorded in LastError.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a3b128d6-0058-4321-af83-7f57f2762c53' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = '__mj_CreatedAt')) BEGIN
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
            'a3b128d6-0058-4321-af83-7f57f2762c53',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '00f31658-a882-4182-89e2-3b90d7744f5e' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '00f31658-a882-4182-89e2-3b90d7744f5e',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'dff116a7-020c-4d9d-b5f6-06e820848d76' OR (EntityID = '7AA13345-ACE3-403F-8F5A-CB742AB1C631' AND Name = 'DefaultPush')) BEGIN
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
            'dff116a7-020c-4d9d-b5f6-06e820848d76',
            '7AA13345-ACE3-403F-8F5A-CB742AB1C631', -- Entity: MJ: User Notification Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7AA13345-ACE3-403F-8F5A-CB742AB1C631'),
            'DefaultPush',
            'Default Push',
            'Whether mobile/web push notifications (Push channel) are enabled by default for this type.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f73c2c77-e5f3-4683-8c6c-d3c061821973' OR (EntityID = '05323DF8-34B1-43B0-9D2F-F8BD8E366883' AND Name = 'Push')) BEGIN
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
            'f73c2c77-e5f3-4683-8c6c-d3c061821973',
            '05323DF8-34B1-43B0-9D2F-F8BD8E366883', -- Entity: MJ: Scoped Notification Configs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '05323DF8-34B1-43B0-9D2F-F8BD8E366883'),
            'Push',
            'Push',
            'The Push channel (mobile/web push notification): Allow, Deny, or NULL to leave it to the next row.',
            'nvarchar',
            40,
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

/* SQL text to sync entity unique keys (1 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('a7e13b8a-c9b1-4962-a9b1-5956d43189a2', '4FC30A03-FC6E-4FB6-A2D4-94518815310B', 'UQ_UserPushDevice_User_Provider_Token', 'UserID,Provider,DeviceToken', NULL);

/* SQL text to sync entity indexes for MJ: User Push Devices */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'a3699416-eb2c-4509-b6e4-a65dc5e542a6', '4FC30A03-FC6E-4FB6-A2D4-94518815310B', 'PK_UserPushDevice', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND existing.[Name] = 'PK_UserPushDevice');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '587758bb-21bb-4415-beb6-540ceed7623c', ei.[ID], '1AF24A4C-0707-4F37-8323-FAA13D8A15D0', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND ei.[Name] = 'PK_UserPushDevice' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '6ac037a7-dac1-4114-a927-401bb3663a4b', '4FC30A03-FC6E-4FB6-A2D4-94518815310B', 'UQ_UserPushDevice_User_Provider_Token', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND existing.[Name] = 'UQ_UserPushDevice_User_Provider_Token');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0f4a2cd2-6fc9-4bc0-ba97-95de0afc561c', ei.[ID], '4551B63A-455E-4772-BA80-71135CFFFA98', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND ei.[Name] = 'UQ_UserPushDevice_User_Provider_Token' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a19fca83-fd19-403b-9ee3-44aa38d1ea27', ei.[ID], 'D9945374-002B-495F-83FB-D06FC9CF4CA8', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND ei.[Name] = 'UQ_UserPushDevice_User_Provider_Token' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c891e9a2-8ddd-4723-9e05-e6c0260d342c', ei.[ID], 'C6899BDB-41E1-4F2F-ACD7-0A21A07333D5', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND ei.[Name] = 'UQ_UserPushDevice_User_Provider_Token' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);

/* SQL text to sync 4 entity field value row(s) for entity field ID 86CC5B4F-FD5A-4185-BA91-199832AC345A */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('621a2664-5c30-46a5-9c00-629c10765b71', '86CC5B4F-FD5A-4185-BA91-199832AC345A', 1, 'Android', 'Android', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4512f197-c7d5-42a1-a32c-dd548c2a67e2', '86CC5B4F-FD5A-4185-BA91-199832AC345A', 2, 'Desktop', 'Desktop', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8d5a8002-2d0d-4424-a366-97bf9b967a29', '86CC5B4F-FD5A-4185-BA91-199832AC345A', 3, 'Web', 'Web', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('75cd5a97-6d64-4290-9645-fa5d6ea3b4d9', '86CC5B4F-FD5A-4185-BA91-199832AC345A', 4, 'iOS', 'iOS', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 86CC5B4F-FD5A-4185-BA91-199832AC345A */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='86CC5B4F-FD5A-4185-BA91-199832AC345A';

/* SQL text to sync 4 entity field value row(s) for entity field ID D9945374-002B-495F-83FB-D06FC9CF4CA8 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e24ece06-4cca-4e9c-aead-6c5ab13a7566', 'D9945374-002B-495F-83FB-D06FC9CF4CA8', 1, 'APNs', 'APNs', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('85467c85-d9fb-4ecd-bf59-d0cc7767804a', 'D9945374-002B-495F-83FB-D06FC9CF4CA8', 2, 'Expo', 'Expo', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4dca6508-a202-49dc-b489-774fb85247fb', 'D9945374-002B-495F-83FB-D06FC9CF4CA8', 3, 'FCM', 'FCM', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('663479c1-e2de-4de9-bdc3-dd3c10b8904e', 'D9945374-002B-495F-83FB-D06FC9CF4CA8', 4, 'WebPush', 'WebPush', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID D9945374-002B-495F-83FB-D06FC9CF4CA8 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='D9945374-002B-495F-83FB-D06FC9CF4CA8';

/* SQL text to sync 2 entity field value row(s) for entity field ID F73C2C77-E5F3-4683-8C6C-D3C061821973 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d049cd6e-0e89-41b1-a87e-9f1a7911a2a5', 'F73C2C77-E5F3-4683-8C6C-D3C061821973', 1, 'Allow', 'Allow', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('fad461cc-c265-413d-92af-b9b894d4c2db', 'F73C2C77-E5F3-4683-8C6C-D3C061821973', 2, 'Deny', 'Deny', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID F73C2C77-E5F3-4683-8C6C-D3C061821973 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='F73C2C77-E5F3-4683-8C6C-D3C061821973';

/* Create Entity Relationship: MJ: Users -> MJ: User Push Devices (One To Many via UserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'a7737a31-7c09-4e87-bcec-6262b8a00ea3' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND [RelatedEntityJoinField] = 'UserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('a7737a31-7c09-4e87-bcec-6262b8a00ea3', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '4FC30A03-FC6E-4FB6-A2D4-94518815310B', 'UserID', 'One To Many', 1, 1, 177, GETUTCDATE(), GETUTCDATE())
   END;

/* Index for Foreign Keys for ScopedNotificationConfig */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scoped Notification Configs
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key NotificationTypeID in table ScopedNotificationConfig
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ScopedNotificationConfig_NotificationTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ScopedNotificationConfig]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ScopedNotificationConfig]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'NotificationTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ScopedNotificationConfig_NotificationTypeID ON [${flyway:defaultSchema}].[ScopedNotificationConfig] ([NotificationTypeID]);

-- Index for foreign key PrimaryScopeEntityID in table ScopedNotificationConfig
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ScopedNotificationConfig_PrimaryScopeEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ScopedNotificationConfig]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ScopedNotificationConfig]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'PrimaryScopeEntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ScopedNotificationConfig_PrimaryScopeEntityID ON [${flyway:defaultSchema}].[ScopedNotificationConfig] ([PrimaryScopeEntityID]);

-- Index for foreign key PrimaryScopeRecordID in table ScopedNotificationConfig
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_ScopedNotificationConfig_PrimaryScopeRecordID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[ScopedNotificationConfig]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[ScopedNotificationConfig]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'PrimaryScopeRecordID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_ScopedNotificationConfig_PrimaryScopeRecordID ON [${flyway:defaultSchema}].[ScopedNotificationConfig] ([PrimaryScopeRecordID]);

/* Base View SQL for MJ: Scoped Notification Configs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scoped Notification Configs
-- Item: vwScopedNotificationConfigs
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Scoped Notification Configs
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  ScopedNotificationConfig
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwScopedNotificationConfigs]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwScopedNotificationConfigs];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwScopedNotificationConfigs]
AS
SELECT
    s.*,
    MJUserNotificationType_NotificationTypeID.[Name] AS [NotificationType],
    MJEntity_PrimaryScopeEntityID.[Name] AS [PrimaryScopeEntity]
FROM
    [${flyway:defaultSchema}].[ScopedNotificationConfig] AS s
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[UserNotificationType] AS MJUserNotificationType_NotificationTypeID
  ON
    [s].[NotificationTypeID] = MJUserNotificationType_NotificationTypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_PrimaryScopeEntityID
  ON
    [s].[PrimaryScopeEntityID] = MJEntity_PrimaryScopeEntityID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwScopedNotificationConfigs] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwScopedNotificationConfigs] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwScopedNotificationConfigs] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwScopedNotificationConfigs] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Scoped Notification Configs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scoped Notification Configs
-- Item: Permissions for vwScopedNotificationConfigs
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwScopedNotificationConfigs] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwScopedNotificationConfigs] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwScopedNotificationConfigs] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwScopedNotificationConfigs] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Scoped Notification Configs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scoped Notification Configs
-- Item: spCreateScopedNotificationConfig
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR ScopedNotificationConfig
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateScopedNotificationConfig]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateScopedNotificationConfig];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateScopedNotificationConfig]
    @ID uniqueidentifier = NULL,
    @NotificationTypeID uniqueidentifier,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @PrimaryScopeEntityID_Clear bit = 0,
    @PrimaryScopeEntityID uniqueidentifier = NULL,
    @PrimaryScopeRecordID_Clear bit = 0,
    @PrimaryScopeRecordID nvarchar(100) = NULL,
    @SecondaryScopes_Clear bit = 0,
    @SecondaryScopes nvarchar(MAX) = NULL,
    @InApp_Clear bit = 0,
    @InApp nvarchar(20) = NULL,
    @Email_Clear bit = 0,
    @Email nvarchar(20) = NULL,
    @SMS_Clear bit = 0,
    @SMS nvarchar(20) = NULL,
    @IsLocked bit = NULL,
    @Priority int = NULL,
    @Status nvarchar(20) = NULL,
    @Messaging_Clear bit = 0,
    @Messaging nvarchar(20) = NULL,
    @Push_Clear bit = 0,
    @Push nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[ScopedNotificationConfig]
            (
                [ID],
                [NotificationTypeID],
                [Description],
                [PrimaryScopeEntityID],
                [PrimaryScopeRecordID],
                [SecondaryScopes],
                [InApp],
                [Email],
                [SMS],
                [IsLocked],
                [Priority],
                [Status],
                [Messaging],
                [Push]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @NotificationTypeID,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @PrimaryScopeEntityID_Clear = 1 THEN NULL ELSE ISNULL(@PrimaryScopeEntityID, NULL) END,
                CASE WHEN @PrimaryScopeRecordID_Clear = 1 THEN NULL ELSE ISNULL(@PrimaryScopeRecordID, NULL) END,
                CASE WHEN @SecondaryScopes_Clear = 1 THEN NULL ELSE ISNULL(@SecondaryScopes, NULL) END,
                CASE WHEN @InApp_Clear = 1 THEN NULL ELSE ISNULL(@InApp, NULL) END,
                CASE WHEN @Email_Clear = 1 THEN NULL ELSE ISNULL(@Email, NULL) END,
                CASE WHEN @SMS_Clear = 1 THEN NULL ELSE ISNULL(@SMS, NULL) END,
                ISNULL(@IsLocked, 0),
                ISNULL(@Priority, 0),
                ISNULL(@Status, 'Active'),
                CASE WHEN @Messaging_Clear = 1 THEN NULL ELSE ISNULL(@Messaging, NULL) END,
                CASE WHEN @Push_Clear = 1 THEN NULL ELSE ISNULL(@Push, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[ScopedNotificationConfig]
            (
                [NotificationTypeID],
                [Description],
                [PrimaryScopeEntityID],
                [PrimaryScopeRecordID],
                [SecondaryScopes],
                [InApp],
                [Email],
                [SMS],
                [IsLocked],
                [Priority],
                [Status],
                [Messaging],
                [Push]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @NotificationTypeID,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @PrimaryScopeEntityID_Clear = 1 THEN NULL ELSE ISNULL(@PrimaryScopeEntityID, NULL) END,
                CASE WHEN @PrimaryScopeRecordID_Clear = 1 THEN NULL ELSE ISNULL(@PrimaryScopeRecordID, NULL) END,
                CASE WHEN @SecondaryScopes_Clear = 1 THEN NULL ELSE ISNULL(@SecondaryScopes, NULL) END,
                CASE WHEN @InApp_Clear = 1 THEN NULL ELSE ISNULL(@InApp, NULL) END,
                CASE WHEN @Email_Clear = 1 THEN NULL ELSE ISNULL(@Email, NULL) END,
                CASE WHEN @SMS_Clear = 1 THEN NULL ELSE ISNULL(@SMS, NULL) END,
                ISNULL(@IsLocked, 0),
                ISNULL(@Priority, 0),
                ISNULL(@Status, 'Active'),
                CASE WHEN @Messaging_Clear = 1 THEN NULL ELSE ISNULL(@Messaging, NULL) END,
                CASE WHEN @Push_Clear = 1 THEN NULL ELSE ISNULL(@Push, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwScopedNotificationConfigs] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateScopedNotificationConfig] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateScopedNotificationConfig] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateScopedNotificationConfig] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Scoped Notification Configs */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateScopedNotificationConfig] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateScopedNotificationConfig] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateScopedNotificationConfig] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Scoped Notification Configs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scoped Notification Configs
-- Item: spUpdateScopedNotificationConfig
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR ScopedNotificationConfig
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateScopedNotificationConfig]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateScopedNotificationConfig];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateScopedNotificationConfig]
    @ID uniqueidentifier,
    @NotificationTypeID uniqueidentifier = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @PrimaryScopeEntityID_Clear bit = 0,
    @PrimaryScopeEntityID uniqueidentifier = NULL,
    @PrimaryScopeRecordID_Clear bit = 0,
    @PrimaryScopeRecordID nvarchar(100) = NULL,
    @SecondaryScopes_Clear bit = 0,
    @SecondaryScopes nvarchar(MAX) = NULL,
    @InApp_Clear bit = 0,
    @InApp nvarchar(20) = NULL,
    @Email_Clear bit = 0,
    @Email nvarchar(20) = NULL,
    @SMS_Clear bit = 0,
    @SMS nvarchar(20) = NULL,
    @IsLocked bit = NULL,
    @Priority int = NULL,
    @Status nvarchar(20) = NULL,
    @Messaging_Clear bit = 0,
    @Messaging nvarchar(20) = NULL,
    @Push_Clear bit = 0,
    @Push nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[ScopedNotificationConfig]
    SET
        [NotificationTypeID] = ISNULL(@NotificationTypeID, [NotificationTypeID]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [PrimaryScopeEntityID] = CASE WHEN @PrimaryScopeEntityID_Clear = 1 THEN NULL ELSE ISNULL(@PrimaryScopeEntityID, [PrimaryScopeEntityID]) END,
        [PrimaryScopeRecordID] = CASE WHEN @PrimaryScopeRecordID_Clear = 1 THEN NULL ELSE ISNULL(@PrimaryScopeRecordID, [PrimaryScopeRecordID]) END,
        [SecondaryScopes] = CASE WHEN @SecondaryScopes_Clear = 1 THEN NULL ELSE ISNULL(@SecondaryScopes, [SecondaryScopes]) END,
        [InApp] = CASE WHEN @InApp_Clear = 1 THEN NULL ELSE ISNULL(@InApp, [InApp]) END,
        [Email] = CASE WHEN @Email_Clear = 1 THEN NULL ELSE ISNULL(@Email, [Email]) END,
        [SMS] = CASE WHEN @SMS_Clear = 1 THEN NULL ELSE ISNULL(@SMS, [SMS]) END,
        [IsLocked] = ISNULL(@IsLocked, [IsLocked]),
        [Priority] = ISNULL(@Priority, [Priority]),
        [Status] = ISNULL(@Status, [Status]),
        [Messaging] = CASE WHEN @Messaging_Clear = 1 THEN NULL ELSE ISNULL(@Messaging, [Messaging]) END,
        [Push] = CASE WHEN @Push_Clear = 1 THEN NULL ELSE ISNULL(@Push, [Push]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwScopedNotificationConfigs] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwScopedNotificationConfigs]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateScopedNotificationConfig] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateScopedNotificationConfig] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateScopedNotificationConfig] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the ScopedNotificationConfig table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateScopedNotificationConfig]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateScopedNotificationConfig];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateScopedNotificationConfig
ON [${flyway:defaultSchema}].[ScopedNotificationConfig]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[ScopedNotificationConfig]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[ScopedNotificationConfig] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Scoped Notification Configs */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateScopedNotificationConfig] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateScopedNotificationConfig] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateScopedNotificationConfig] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Scoped Notification Configs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scoped Notification Configs
-- Item: spDeleteScopedNotificationConfig
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR ScopedNotificationConfig
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteScopedNotificationConfig]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteScopedNotificationConfig];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteScopedNotificationConfig]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[ScopedNotificationConfig]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteScopedNotificationConfig] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteScopedNotificationConfig] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteScopedNotificationConfig] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Scoped Notification Configs */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteScopedNotificationConfig] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteScopedNotificationConfig] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteScopedNotificationConfig] TO [cdp_Developer], [cdp_Integration];

/* SQL text to update entity field related entity name field map for entity field ID 4551B63A-455E-4772-BA80-71135CFFFA98 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='4551B63A-455E-4772-BA80-71135CFFFA98', @RelatedEntityNameFieldMap='User';

/* Index for Foreign Keys for UserNotificationPreference */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Notification Preferences
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key UserID in table UserNotificationPreference
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserNotificationPreference_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotificationPreference]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotificationPreference]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_UserNotificationPreference_UserID ON [${flyway:defaultSchema}].[UserNotificationPreference] ([UserID]);

-- Index for foreign key NotificationTypeID in table UserNotificationPreference
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserNotificationPreference_NotificationTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotificationPreference]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotificationPreference]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'NotificationTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_UserNotificationPreference_NotificationTypeID ON [${flyway:defaultSchema}].[UserNotificationPreference] ([NotificationTypeID]);

/* Base View SQL for MJ: User Notification Preferences */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Notification Preferences
-- Item: vwUserNotificationPreferences
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: User Notification Preferences
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  UserNotificationPreference
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwUserNotificationPreferences]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwUserNotificationPreferences];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwUserNotificationPreferences]
AS
SELECT
    u.*,
    MJUser_UserID.[Name] AS [User],
    MJUserNotificationType_NotificationTypeID.[Name] AS [NotificationType]
FROM
    [${flyway:defaultSchema}].[UserNotificationPreference] AS u
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [u].[UserID] = MJUser_UserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[UserNotificationType] AS MJUserNotificationType_NotificationTypeID
  ON
    [u].[NotificationTypeID] = MJUserNotificationType_NotificationTypeID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotificationPreferences] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotificationPreferences] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotificationPreferences] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserNotificationPreferences] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: User Notification Preferences */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Notification Preferences
-- Item: Permissions for vwUserNotificationPreferences
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotificationPreferences] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotificationPreferences] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotificationPreferences] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserNotificationPreferences] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: User Notification Preferences */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Notification Preferences
-- Item: spCreateUserNotificationPreference
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR UserNotificationPreference
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateUserNotificationPreference]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateUserNotificationPreference];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateUserNotificationPreference]
    @ID uniqueidentifier = NULL,
    @UserID uniqueidentifier,
    @NotificationTypeID uniqueidentifier,
    @InAppEnabled_Clear bit = 0,
    @InAppEnabled bit = NULL,
    @EmailEnabled_Clear bit = 0,
    @EmailEnabled bit = NULL,
    @SMSEnabled_Clear bit = 0,
    @SMSEnabled bit = NULL,
    @Enabled_Clear bit = 0,
    @Enabled bit = NULL,
    @MessagingEnabled_Clear bit = 0,
    @MessagingEnabled bit = NULL,
    @PushEnabled_Clear bit = 0,
    @PushEnabled bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[UserNotificationPreference]
            (
                [ID],
                [UserID],
                [NotificationTypeID],
                [InAppEnabled],
                [EmailEnabled],
                [SMSEnabled],
                [Enabled],
                [MessagingEnabled],
                [PushEnabled]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @UserID,
                @NotificationTypeID,
                CASE WHEN @InAppEnabled_Clear = 1 THEN NULL ELSE ISNULL(@InAppEnabled, NULL) END,
                CASE WHEN @EmailEnabled_Clear = 1 THEN NULL ELSE ISNULL(@EmailEnabled, NULL) END,
                CASE WHEN @SMSEnabled_Clear = 1 THEN NULL ELSE ISNULL(@SMSEnabled, NULL) END,
                CASE WHEN @Enabled_Clear = 1 THEN NULL ELSE ISNULL(@Enabled, 1) END,
                CASE WHEN @MessagingEnabled_Clear = 1 THEN NULL ELSE ISNULL(@MessagingEnabled, NULL) END,
                CASE WHEN @PushEnabled_Clear = 1 THEN NULL ELSE ISNULL(@PushEnabled, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[UserNotificationPreference]
            (
                [UserID],
                [NotificationTypeID],
                [InAppEnabled],
                [EmailEnabled],
                [SMSEnabled],
                [Enabled],
                [MessagingEnabled],
                [PushEnabled]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @UserID,
                @NotificationTypeID,
                CASE WHEN @InAppEnabled_Clear = 1 THEN NULL ELSE ISNULL(@InAppEnabled, NULL) END,
                CASE WHEN @EmailEnabled_Clear = 1 THEN NULL ELSE ISNULL(@EmailEnabled, NULL) END,
                CASE WHEN @SMSEnabled_Clear = 1 THEN NULL ELSE ISNULL(@SMSEnabled, NULL) END,
                CASE WHEN @Enabled_Clear = 1 THEN NULL ELSE ISNULL(@Enabled, 1) END,
                CASE WHEN @MessagingEnabled_Clear = 1 THEN NULL ELSE ISNULL(@MessagingEnabled, NULL) END,
                CASE WHEN @PushEnabled_Clear = 1 THEN NULL ELSE ISNULL(@PushEnabled, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwUserNotificationPreferences] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotificationPreference] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotificationPreference] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotificationPreference] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotificationPreference] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: User Notification Preferences */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotificationPreference] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotificationPreference] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotificationPreference] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotificationPreference] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: User Notification Preferences */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Notification Preferences
-- Item: spUpdateUserNotificationPreference
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR UserNotificationPreference
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateUserNotificationPreference]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateUserNotificationPreference];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateUserNotificationPreference]
    @ID uniqueidentifier,
    @UserID uniqueidentifier = NULL,
    @NotificationTypeID uniqueidentifier = NULL,
    @InAppEnabled_Clear bit = 0,
    @InAppEnabled bit = NULL,
    @EmailEnabled_Clear bit = 0,
    @EmailEnabled bit = NULL,
    @SMSEnabled_Clear bit = 0,
    @SMSEnabled bit = NULL,
    @Enabled_Clear bit = 0,
    @Enabled bit = NULL,
    @MessagingEnabled_Clear bit = 0,
    @MessagingEnabled bit = NULL,
    @PushEnabled_Clear bit = 0,
    @PushEnabled bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[UserNotificationPreference]
    SET
        [UserID] = ISNULL(@UserID, [UserID]),
        [NotificationTypeID] = ISNULL(@NotificationTypeID, [NotificationTypeID]),
        [InAppEnabled] = CASE WHEN @InAppEnabled_Clear = 1 THEN NULL ELSE ISNULL(@InAppEnabled, [InAppEnabled]) END,
        [EmailEnabled] = CASE WHEN @EmailEnabled_Clear = 1 THEN NULL ELSE ISNULL(@EmailEnabled, [EmailEnabled]) END,
        [SMSEnabled] = CASE WHEN @SMSEnabled_Clear = 1 THEN NULL ELSE ISNULL(@SMSEnabled, [SMSEnabled]) END,
        [Enabled] = CASE WHEN @Enabled_Clear = 1 THEN NULL ELSE ISNULL(@Enabled, [Enabled]) END,
        [MessagingEnabled] = CASE WHEN @MessagingEnabled_Clear = 1 THEN NULL ELSE ISNULL(@MessagingEnabled, [MessagingEnabled]) END,
        [PushEnabled] = CASE WHEN @PushEnabled_Clear = 1 THEN NULL ELSE ISNULL(@PushEnabled, [PushEnabled]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwUserNotificationPreferences] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwUserNotificationPreferences]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotificationPreference] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotificationPreference] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotificationPreference] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotificationPreference] TO [cdp_UI], [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the UserNotificationPreference table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateUserNotificationPreference]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateUserNotificationPreference];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateUserNotificationPreference
ON [${flyway:defaultSchema}].[UserNotificationPreference]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[UserNotificationPreference]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[UserNotificationPreference] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: User Notification Preferences */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotificationPreference] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotificationPreference] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotificationPreference] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotificationPreference] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: User Notification Preferences */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Notification Preferences
-- Item: spDeleteUserNotificationPreference
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR UserNotificationPreference
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteUserNotificationPreference]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteUserNotificationPreference];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteUserNotificationPreference]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[UserNotificationPreference]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserNotificationPreference] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserNotificationPreference] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserNotificationPreference] TO [cdp_UI], [cdp_Integration];

/* spDelete Permissions for MJ: User Notification Preferences */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserNotificationPreference] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserNotificationPreference] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserNotificationPreference] TO [cdp_UI], [cdp_Integration];

/* Index for Foreign Keys for UserNotificationType */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Notification Types
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key EmailTemplateID in table UserNotificationType
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserNotificationType_EmailTemplateID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotificationType]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotificationType]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EmailTemplateID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_UserNotificationType_EmailTemplateID ON [${flyway:defaultSchema}].[UserNotificationType] ([EmailTemplateID]);

-- Index for foreign key SMSTemplateID in table UserNotificationType
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserNotificationType_SMSTemplateID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotificationType]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotificationType]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SMSTemplateID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_UserNotificationType_SMSTemplateID ON [${flyway:defaultSchema}].[UserNotificationType] ([SMSTemplateID]);

/* Base View SQL for MJ: User Notification Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Notification Types
-- Item: vwUserNotificationTypes
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: User Notification Types
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  UserNotificationType
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwUserNotificationTypes]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwUserNotificationTypes];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwUserNotificationTypes]
AS
SELECT
    u.*,
    MJTemplate_EmailTemplateID.[Name] AS [EmailTemplate],
    MJTemplate_SMSTemplateID.[Name] AS [SMSTemplate]
FROM
    [${flyway:defaultSchema}].[UserNotificationType] AS u
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Template] AS MJTemplate_EmailTemplateID
  ON
    [u].[EmailTemplateID] = MJTemplate_EmailTemplateID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Template] AS MJTemplate_SMSTemplateID
  ON
    [u].[SMSTemplateID] = MJTemplate_SMSTemplateID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotificationTypes] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotificationTypes] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotificationTypes] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserNotificationTypes] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: User Notification Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Notification Types
-- Item: Permissions for vwUserNotificationTypes
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotificationTypes] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotificationTypes] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotificationTypes] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserNotificationTypes] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: User Notification Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Notification Types
-- Item: spCreateUserNotificationType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR UserNotificationType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateUserNotificationType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateUserNotificationType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateUserNotificationType]
    @ID uniqueidentifier = NULL,
    @Name nvarchar(100),
    @Description_Clear bit = 0,
    @Description nvarchar(500) = NULL,
    @DefaultInApp bit = NULL,
    @DefaultEmail bit = NULL,
    @DefaultSMS bit = NULL,
    @AllowUserPreference_Clear bit = 0,
    @AllowUserPreference bit = NULL,
    @EmailTemplateID_Clear bit = 0,
    @EmailTemplateID uniqueidentifier = NULL,
    @SMSTemplateID_Clear bit = 0,
    @SMSTemplateID uniqueidentifier = NULL,
    @Icon_Clear bit = 0,
    @Icon nvarchar(100) = NULL,
    @Color_Clear bit = 0,
    @Color nvarchar(50) = NULL,
    @AutoExpireDays_Clear bit = 0,
    @AutoExpireDays int = NULL,
    @Priority_Clear bit = 0,
    @Priority int = NULL,
    @DefaultMessaging bit = NULL,
    @DefaultPush bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[UserNotificationType]
            (
                [ID],
                [Name],
                [Description],
                [DefaultInApp],
                [DefaultEmail],
                [DefaultSMS],
                [AllowUserPreference],
                [EmailTemplateID],
                [SMSTemplateID],
                [Icon],
                [Color],
                [AutoExpireDays],
                [Priority],
                [DefaultMessaging],
                [DefaultPush]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@DefaultInApp, 1),
                ISNULL(@DefaultEmail, 0),
                ISNULL(@DefaultSMS, 0),
                CASE WHEN @AllowUserPreference_Clear = 1 THEN NULL ELSE ISNULL(@AllowUserPreference, 1) END,
                CASE WHEN @EmailTemplateID_Clear = 1 THEN NULL ELSE ISNULL(@EmailTemplateID, NULL) END,
                CASE WHEN @SMSTemplateID_Clear = 1 THEN NULL ELSE ISNULL(@SMSTemplateID, NULL) END,
                CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, NULL) END,
                CASE WHEN @Color_Clear = 1 THEN NULL ELSE ISNULL(@Color, NULL) END,
                CASE WHEN @AutoExpireDays_Clear = 1 THEN NULL ELSE ISNULL(@AutoExpireDays, NULL) END,
                CASE WHEN @Priority_Clear = 1 THEN NULL ELSE ISNULL(@Priority, 0) END,
                ISNULL(@DefaultMessaging, 0),
                ISNULL(@DefaultPush, 0)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[UserNotificationType]
            (
                [Name],
                [Description],
                [DefaultInApp],
                [DefaultEmail],
                [DefaultSMS],
                [AllowUserPreference],
                [EmailTemplateID],
                [SMSTemplateID],
                [Icon],
                [Color],
                [AutoExpireDays],
                [Priority],
                [DefaultMessaging],
                [DefaultPush]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@DefaultInApp, 1),
                ISNULL(@DefaultEmail, 0),
                ISNULL(@DefaultSMS, 0),
                CASE WHEN @AllowUserPreference_Clear = 1 THEN NULL ELSE ISNULL(@AllowUserPreference, 1) END,
                CASE WHEN @EmailTemplateID_Clear = 1 THEN NULL ELSE ISNULL(@EmailTemplateID, NULL) END,
                CASE WHEN @SMSTemplateID_Clear = 1 THEN NULL ELSE ISNULL(@SMSTemplateID, NULL) END,
                CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, NULL) END,
                CASE WHEN @Color_Clear = 1 THEN NULL ELSE ISNULL(@Color, NULL) END,
                CASE WHEN @AutoExpireDays_Clear = 1 THEN NULL ELSE ISNULL(@AutoExpireDays, NULL) END,
                CASE WHEN @Priority_Clear = 1 THEN NULL ELSE ISNULL(@Priority, 0) END,
                ISNULL(@DefaultMessaging, 0),
                ISNULL(@DefaultPush, 0)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwUserNotificationTypes] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotificationType] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotificationType] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotificationType] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: User Notification Types */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotificationType] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotificationType] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotificationType] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: User Notification Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Notification Types
-- Item: spUpdateUserNotificationType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR UserNotificationType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateUserNotificationType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateUserNotificationType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateUserNotificationType]
    @ID uniqueidentifier,
    @Name nvarchar(100) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(500) = NULL,
    @DefaultInApp bit = NULL,
    @DefaultEmail bit = NULL,
    @DefaultSMS bit = NULL,
    @AllowUserPreference_Clear bit = 0,
    @AllowUserPreference bit = NULL,
    @EmailTemplateID_Clear bit = 0,
    @EmailTemplateID uniqueidentifier = NULL,
    @SMSTemplateID_Clear bit = 0,
    @SMSTemplateID uniqueidentifier = NULL,
    @Icon_Clear bit = 0,
    @Icon nvarchar(100) = NULL,
    @Color_Clear bit = 0,
    @Color nvarchar(50) = NULL,
    @AutoExpireDays_Clear bit = 0,
    @AutoExpireDays int = NULL,
    @Priority_Clear bit = 0,
    @Priority int = NULL,
    @DefaultMessaging bit = NULL,
    @DefaultPush bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[UserNotificationType]
    SET
        [Name] = ISNULL(@Name, [Name]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [DefaultInApp] = ISNULL(@DefaultInApp, [DefaultInApp]),
        [DefaultEmail] = ISNULL(@DefaultEmail, [DefaultEmail]),
        [DefaultSMS] = ISNULL(@DefaultSMS, [DefaultSMS]),
        [AllowUserPreference] = CASE WHEN @AllowUserPreference_Clear = 1 THEN NULL ELSE ISNULL(@AllowUserPreference, [AllowUserPreference]) END,
        [EmailTemplateID] = CASE WHEN @EmailTemplateID_Clear = 1 THEN NULL ELSE ISNULL(@EmailTemplateID, [EmailTemplateID]) END,
        [SMSTemplateID] = CASE WHEN @SMSTemplateID_Clear = 1 THEN NULL ELSE ISNULL(@SMSTemplateID, [SMSTemplateID]) END,
        [Icon] = CASE WHEN @Icon_Clear = 1 THEN NULL ELSE ISNULL(@Icon, [Icon]) END,
        [Color] = CASE WHEN @Color_Clear = 1 THEN NULL ELSE ISNULL(@Color, [Color]) END,
        [AutoExpireDays] = CASE WHEN @AutoExpireDays_Clear = 1 THEN NULL ELSE ISNULL(@AutoExpireDays, [AutoExpireDays]) END,
        [Priority] = CASE WHEN @Priority_Clear = 1 THEN NULL ELSE ISNULL(@Priority, [Priority]) END,
        [DefaultMessaging] = ISNULL(@DefaultMessaging, [DefaultMessaging]),
        [DefaultPush] = ISNULL(@DefaultPush, [DefaultPush]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwUserNotificationTypes] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwUserNotificationTypes]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotificationType] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotificationType] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotificationType] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the UserNotificationType table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateUserNotificationType]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateUserNotificationType];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateUserNotificationType
ON [${flyway:defaultSchema}].[UserNotificationType]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[UserNotificationType]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[UserNotificationType] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: User Notification Types */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotificationType] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotificationType] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotificationType] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: User Notification Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Notification Types
-- Item: spDeleteUserNotificationType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR UserNotificationType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteUserNotificationType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteUserNotificationType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteUserNotificationType]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[UserNotificationType]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserNotificationType] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserNotificationType] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserNotificationType] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: User Notification Types */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserNotificationType] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserNotificationType] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserNotificationType] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for UserPushDevice */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Push Devices
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key UserID in table UserPushDevice
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserPushDevice_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserPushDevice]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserPushDevice]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_UserPushDevice_UserID ON [${flyway:defaultSchema}].[UserPushDevice] ([UserID]);

/* Base View SQL for MJ: User Push Devices */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Push Devices
-- Item: vwUserPushDevices
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: User Push Devices
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  UserPushDevice
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwUserPushDevices]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwUserPushDevices];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwUserPushDevices]
AS
SELECT
    u.*,
    MJUser_UserID.[Name] AS [User]
FROM
    [${flyway:defaultSchema}].[UserPushDevice] AS u
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [u].[UserID] = MJUser_UserID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserPushDevices] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: User Push Devices */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Push Devices
-- Item: Permissions for vwUserPushDevices
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwUserPushDevices] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: User Push Devices */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Push Devices
-- Item: spCreateUserPushDevice
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR UserPushDevice
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateUserPushDevice]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateUserPushDevice];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateUserPushDevice]
    @ID uniqueidentifier = NULL,
    @UserID uniqueidentifier,
    @Platform nvarchar(20),
    @Provider nvarchar(20) = NULL,
    @DeviceToken nvarchar(400),
    @SubscriptionData_Clear bit = 0,
    @SubscriptionData nvarchar(MAX) = NULL,
    @InstallationID_Clear bit = 0,
    @InstallationID nvarchar(255) = NULL,
    @DeviceName_Clear bit = 0,
    @DeviceName nvarchar(255) = NULL,
    @AppSlug_Clear bit = 0,
    @AppSlug nvarchar(100) = NULL,
    @IsActive bit = NULL,
    @LastSeenAt datetimeoffset = NULL,
    @LastError_Clear bit = 0,
    @LastError nvarchar(MAX) = NULL,
    @LastErrorAt_Clear bit = 0,
    @LastErrorAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[UserPushDevice]
            (
                [ID],
                [UserID],
                [Platform],
                [Provider],
                [DeviceToken],
                [SubscriptionData],
                [InstallationID],
                [DeviceName],
                [AppSlug],
                [IsActive],
                [LastSeenAt],
                [LastError],
                [LastErrorAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @UserID,
                @Platform,
                ISNULL(@Provider, 'Expo'),
                @DeviceToken,
                CASE WHEN @SubscriptionData_Clear = 1 THEN NULL ELSE ISNULL(@SubscriptionData, NULL) END,
                CASE WHEN @InstallationID_Clear = 1 THEN NULL ELSE ISNULL(@InstallationID, NULL) END,
                CASE WHEN @DeviceName_Clear = 1 THEN NULL ELSE ISNULL(@DeviceName, NULL) END,
                CASE WHEN @AppSlug_Clear = 1 THEN NULL ELSE ISNULL(@AppSlug, NULL) END,
                ISNULL(@IsActive, 1),
                ISNULL(@LastSeenAt, getutcdate()),
                CASE WHEN @LastError_Clear = 1 THEN NULL ELSE ISNULL(@LastError, NULL) END,
                CASE WHEN @LastErrorAt_Clear = 1 THEN NULL ELSE ISNULL(@LastErrorAt, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[UserPushDevice]
            (
                [UserID],
                [Platform],
                [Provider],
                [DeviceToken],
                [SubscriptionData],
                [InstallationID],
                [DeviceName],
                [AppSlug],
                [IsActive],
                [LastSeenAt],
                [LastError],
                [LastErrorAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @UserID,
                @Platform,
                ISNULL(@Provider, 'Expo'),
                @DeviceToken,
                CASE WHEN @SubscriptionData_Clear = 1 THEN NULL ELSE ISNULL(@SubscriptionData, NULL) END,
                CASE WHEN @InstallationID_Clear = 1 THEN NULL ELSE ISNULL(@InstallationID, NULL) END,
                CASE WHEN @DeviceName_Clear = 1 THEN NULL ELSE ISNULL(@DeviceName, NULL) END,
                CASE WHEN @AppSlug_Clear = 1 THEN NULL ELSE ISNULL(@AppSlug, NULL) END,
                ISNULL(@IsActive, 1),
                ISNULL(@LastSeenAt, getutcdate()),
                CASE WHEN @LastError_Clear = 1 THEN NULL ELSE ISNULL(@LastError, NULL) END,
                CASE WHEN @LastErrorAt_Clear = 1 THEN NULL ELSE ISNULL(@LastErrorAt, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwUserPushDevices] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserPushDevice] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: User Push Devices */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserPushDevice] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: User Push Devices */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Push Devices
-- Item: spUpdateUserPushDevice
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR UserPushDevice
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateUserPushDevice]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateUserPushDevice];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateUserPushDevice]
    @ID uniqueidentifier,
    @UserID uniqueidentifier = NULL,
    @Platform nvarchar(20) = NULL,
    @Provider nvarchar(20) = NULL,
    @DeviceToken nvarchar(400) = NULL,
    @SubscriptionData_Clear bit = 0,
    @SubscriptionData nvarchar(MAX) = NULL,
    @InstallationID_Clear bit = 0,
    @InstallationID nvarchar(255) = NULL,
    @DeviceName_Clear bit = 0,
    @DeviceName nvarchar(255) = NULL,
    @AppSlug_Clear bit = 0,
    @AppSlug nvarchar(100) = NULL,
    @IsActive bit = NULL,
    @LastSeenAt datetimeoffset = NULL,
    @LastError_Clear bit = 0,
    @LastError nvarchar(MAX) = NULL,
    @LastErrorAt_Clear bit = 0,
    @LastErrorAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[UserPushDevice]
    SET
        [UserID] = ISNULL(@UserID, [UserID]),
        [Platform] = ISNULL(@Platform, [Platform]),
        [Provider] = ISNULL(@Provider, [Provider]),
        [DeviceToken] = ISNULL(@DeviceToken, [DeviceToken]),
        [SubscriptionData] = CASE WHEN @SubscriptionData_Clear = 1 THEN NULL ELSE ISNULL(@SubscriptionData, [SubscriptionData]) END,
        [InstallationID] = CASE WHEN @InstallationID_Clear = 1 THEN NULL ELSE ISNULL(@InstallationID, [InstallationID]) END,
        [DeviceName] = CASE WHEN @DeviceName_Clear = 1 THEN NULL ELSE ISNULL(@DeviceName, [DeviceName]) END,
        [AppSlug] = CASE WHEN @AppSlug_Clear = 1 THEN NULL ELSE ISNULL(@AppSlug, [AppSlug]) END,
        [IsActive] = ISNULL(@IsActive, [IsActive]),
        [LastSeenAt] = ISNULL(@LastSeenAt, [LastSeenAt]),
        [LastError] = CASE WHEN @LastError_Clear = 1 THEN NULL ELSE ISNULL(@LastError, [LastError]) END,
        [LastErrorAt] = CASE WHEN @LastErrorAt_Clear = 1 THEN NULL ELSE ISNULL(@LastErrorAt, [LastErrorAt]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwUserPushDevices] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwUserPushDevices]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserPushDevice] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the UserPushDevice table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateUserPushDevice]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateUserPushDevice];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateUserPushDevice
ON [${flyway:defaultSchema}].[UserPushDevice]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[UserPushDevice]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[UserPushDevice] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: User Push Devices */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserPushDevice] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: User Push Devices */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Push Devices
-- Item: spDeleteUserPushDevice
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR UserPushDevice
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteUserPushDevice]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteUserPushDevice];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteUserPushDevice]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[UserPushDevice]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserPushDevice] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: User Push Devices */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserPushDevice] TO [cdp_Developer], [cdp_Integration];

/* SQL text to insert 1 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7c43edec-09e2-44e6-b83d-5ca36fe29583' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = 'User')) BEGIN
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
            '7c43edec-09e2-44e6-b83d-5ca36fe29583',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
            'User',
            'User',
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
