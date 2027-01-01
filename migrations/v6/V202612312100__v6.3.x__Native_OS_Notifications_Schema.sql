-- =============================================================================
-- Native OS Notifications — PR 1 Schema Additions
-- =============================================================================
--
-- 1. UserPushDevice (MJ: User Push Devices):
--      - Drop UQ_UserPushDevice_User_Provider_Token (NVARCHAR(1000) exceeds SQL
--        Server's 1700-byte nonclustered index key limit)
--      - Widen DeviceToken from NVARCHAR(400) to NVARCHAR(1000) for long Web
--        Push endpoints (FCM / Apple / Mozilla)
--      - Add TokenHash (NVARCHAR(64) NULL) with filtered unique index
--        UQ_UserPushDevice_User_Provider_TokenHash (UserID, Provider, TokenHash)
--      - Add NotificationPrivacyMode (Full | TitleOnly | Generic, nullable =
--        inherit user preference / org minimum floor)
--      - Add UserAgent (NVARCHAR(255) NULL) and OSVersion (NVARCHAR(100) NULL)
--        for Registered Devices diagnostics
--
-- 2. Separate Desktop / Browser OS channel from Mobile Push (Decision A1):
--      - UserNotificationType.DefaultDesktopOS (BIT NOT NULL DEFAULT 0)
--      - UserNotificationPreference.DesktopOSEnabled (BIT NULL)
--      - ScopedNotificationConfig.DesktopOS (NVARCHAR(20) NULL, Allow | Deny)
--        and update CK_ScopedNotificationConfig_AnyChannel
-- =============================================================================

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

-- =============================================================================
-- 1. UserPushDevice: widen DeviceToken + TokenHash + privacy/diagnostics columns
-- =============================================================================

ALTER TABLE [${flyway:defaultSchema}].[UserPushDevice]
    DROP CONSTRAINT [UQ_UserPushDevice_User_Provider_Token];
GO

ALTER TABLE [${flyway:defaultSchema}].[UserPushDevice]
    ALTER COLUMN [DeviceToken] NVARCHAR(1000) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[UserPushDevice]
ADD [TokenHash] NVARCHAR(64) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [NotificationPrivacyMode] NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [UserAgent] NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [OSVersion] NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[UserPushDevice]
ADD CONSTRAINT [CK_UserPushDevice_NotificationPrivacyMode]
        CHECK ([NotificationPrivacyMode] IN (N'Full', N'TitleOnly', N'Generic'));
GO

CREATE UNIQUE INDEX [UQ_UserPushDevice_User_Provider_TokenHash]
    ON [${flyway:defaultSchema}].[UserPushDevice] ([UserID], [Provider], [TokenHash])
    WHERE [TokenHash] IS NOT NULL;
GO

-- =============================================================================
-- 2. Desktop / Browser OS channel columns on notification tables (Decision A1)
-- =============================================================================

ALTER TABLE [${flyway:defaultSchema}].[UserNotificationType]
    ADD [DefaultDesktopOS] BIT NOT NULL
        CONSTRAINT [DF_UserNotificationType_DefaultDesktopOS] DEFAULT (0);
GO

ALTER TABLE [${flyway:defaultSchema}].[UserNotificationPreference]
    ADD [DesktopOSEnabled] BIT NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[ScopedNotificationConfig]
    ADD [DesktopOS] NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[ScopedNotificationConfig]
    ADD CONSTRAINT [CK_ScopedNotificationConfig_DesktopOS]
        CHECK ([DesktopOS] IN (N'Allow', N'Deny'));

ALTER TABLE [${flyway:defaultSchema}].[ScopedNotificationConfig]
    DROP CONSTRAINT [CK_ScopedNotificationConfig_AnyChannel];

ALTER TABLE [${flyway:defaultSchema}].[ScopedNotificationConfig]
    ADD CONSTRAINT [CK_ScopedNotificationConfig_AnyChannel]
        CHECK ([InApp] IS NOT NULL OR [Email] IS NOT NULL OR [SMS] IS NOT NULL OR [Messaging] IS NOT NULL OR [Push] IS NOT NULL OR [DesktopOS] IS NOT NULL);
GO

-- =============================================================================
-- Extended properties for new columns
-- =============================================================================

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'SHA-256 hex digest of DeviceToken used to enforce per-user, per-provider token uniqueness across long Web Push endpoints.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserPushDevice',
    @level2type = N'COLUMN', @level2name = N'TokenHash';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional per-device lock-screen and OS banner privacy override (Full, TitleOnly, or Generic). NULL inherits the user global privacy mode subject to the org minimum floor.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserPushDevice',
    @level2type = N'COLUMN', @level2name = N'NotificationPrivacyMode';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional sanitized browser or runtime User-Agent summary displayed in the user Registered Devices settings list.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserPushDevice',
    @level2type = N'COLUMN', @level2name = N'UserAgent';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional operating system name and version summary for device diagnostics (for example macOS 15.2 or iOS 18.1).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserPushDevice',
    @level2type = N'COLUMN', @level2name = N'OSVersion';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Whether Desktop and Browser OS notifications (Electron banners, Browser alerts, and Browser Web Push) are enabled by default for this notification type.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserNotificationType',
    @level2type = N'COLUMN', @level2name = N'DefaultDesktopOS';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'User preference for Desktop and Browser OS notifications (NULL = inherit notification type default).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserNotificationPreference',
    @level2type = N'COLUMN', @level2name = N'DesktopOSEnabled';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'The Desktop/Browser OS notification channel: Allow, Deny, or NULL to leave it to the next scoped config row.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'ScopedNotificationConfig',
    @level2type = N'COLUMN', @level2name = N'DesktopOS';
GO






















































-- =============================================================================
-- GENERATED BY MemberJunction CodeGen — DO NOT EDIT BY HAND
-- =============================================================================
-- Everything below this banner was produced by MemberJunction CodeGen for the
-- four tables modified above (ScopedNotificationConfig,
-- UserNotificationPreference, UserNotificationType, and UserPushDevice):
--   - EntityField inserts (apply-time MAX(Sequence)+1)
--   - EntityUniqueKey & EntityIndex metadata sync (UQ_UserPushDevice_User_Provider_TokenHash
--     and IDX_AUTO_MJ_FKEY_UserPushDevice_UserID)
--   - EntityFieldValue & ValueListType sync (NotificationPrivacyMode, DesktopOS)
--   - Regenerated base views, spCreate/spUpdate/spDelete procedures, triggers,
--     and role permissions
-- Unrelated base-DB regenerations (Conversations/Comments additionalSchemaInfo
-- and ProcessRunItem/RecordDigest FK index checks) were excluded.
-- If the hand-written DDL above changes, re-run CodeGen and replace this entire
-- generated section.
-- =============================================================================

/* SQL text to insert 7 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e4b33a3d-4f34-4fe6-9639-67b35c75b484' OR (EntityID = '4B35F25F-D5E7-4489-B722-29B75AF384A8' AND Name = 'DesktopOSEnabled')) BEGIN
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
            'e4b33a3d-4f34-4fe6-9639-67b35c75b484',
            '4B35F25F-D5E7-4489-B722-29B75AF384A8', -- Entity: MJ: User Notification Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4B35F25F-D5E7-4489-B722-29B75AF384A8'),
            'DesktopOSEnabled',
            'Desktop OS Enabled',
            'User preference for Desktop and Browser OS notifications (NULL = inherit notification type default).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5172cc1c-db54-442f-ad34-3bc081d90774' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = 'TokenHash')) BEGIN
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
            '5172cc1c-db54-442f-ad34-3bc081d90774',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
            'TokenHash',
            'Token Hash',
            'SHA-256 hex digest of DeviceToken used to enforce per-user, per-provider token uniqueness across long Web Push endpoints.',
            'nvarchar',
            128,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fed2b954-b21e-46f1-a83b-3735b91e2155' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = 'NotificationPrivacyMode')) BEGIN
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
            'fed2b954-b21e-46f1-a83b-3735b91e2155',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
            'NotificationPrivacyMode',
            'Notification Privacy Mode',
            'Optional per-device lock-screen and OS banner privacy override (Full, TitleOnly, or Generic). NULL inherits the user global privacy mode subject to the org minimum floor.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a21d68ec-2b0a-4e0d-bbff-8d85ee6d13ac' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = 'UserAgent')) BEGIN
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
            'a21d68ec-2b0a-4e0d-bbff-8d85ee6d13ac',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
            'UserAgent',
            'User Agent',
            'Optional sanitized browser or runtime User-Agent summary displayed in the user Registered Devices settings list.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9f48d132-ccde-46ee-a44b-1a0321cec156' OR (EntityID = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND Name = 'OSVersion')) BEGIN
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
            '9f48d132-ccde-46ee-a44b-1a0321cec156',
            '4FC30A03-FC6E-4FB6-A2D4-94518815310B', -- Entity: MJ: User Push Devices
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B'),
            'OSVersion',
            'OS Version',
            'Optional operating system name and version summary for device diagnostics (for example macOS 15.2 or iOS 18.1).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd8ef2449-c675-4175-93be-21b32dd9c2f9' OR (EntityID = '7AA13345-ACE3-403F-8F5A-CB742AB1C631' AND Name = 'DefaultDesktopOS')) BEGIN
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
            'd8ef2449-c675-4175-93be-21b32dd9c2f9',
            '7AA13345-ACE3-403F-8F5A-CB742AB1C631', -- Entity: MJ: User Notification Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7AA13345-ACE3-403F-8F5A-CB742AB1C631'),
            'DefaultDesktopOS',
            'Default Desktop OS',
            'Whether Desktop and Browser OS notifications (Electron banners, Browser alerts, and Browser Web Push) are enabled by default for this notification type.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '52397475-b056-4727-a495-df6f1c7d97f0' OR (EntityID = '05323DF8-34B1-43B0-9D2F-F8BD8E366883' AND Name = 'DesktopOS')) BEGIN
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
            '52397475-b056-4727-a495-df6f1c7d97f0',
            '05323DF8-34B1-43B0-9D2F-F8BD8E366883', -- Entity: MJ: Scoped Notification Configs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '05323DF8-34B1-43B0-9D2F-F8BD8E366883'),
            'DesktopOS',
            'Desktop OS',
            'The Desktop/Browser OS notification channel: Allow, Deny, or NULL to leave it to the next scoped config row.',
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

/* SQL text to sync entity unique keys (1 added, 0 updated, 1 removed) */
DELETE FROM [${flyway:defaultSchema}].[EntityUniqueKey] WHERE [ID] = 'A7E13B8A-C9B1-4962-A9B1-5956D43189A2';
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('bd034557-bb65-4009-b212-60cbcd3e2353', '4FC30A03-FC6E-4FB6-A2D4-94518815310B', 'UQ_UserPushDevice_User_Provider_TokenHash', 'UserID,Provider,TokenHash', '([TokenHash] IS NOT NULL)');

/* SQL text to sync entity indexes (1 added, 0 updated, 1 removed) */
DELETE FROM [${flyway:defaultSchema}].[EntityIndex] WHERE [EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND [Name] = 'UQ_UserPushDevice_User_Provider_Token' AND [Status] = 'Active';
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '5d35f370-d00c-49d2-961d-f86bea4b44d8', '4FC30A03-FC6E-4FB6-A2D4-94518815310B', 'UQ_UserPushDevice_User_Provider_TokenHash', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([TokenHash] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND existing.[Name] = 'UQ_UserPushDevice_User_Provider_TokenHash');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5a4da074-70db-42ef-ab51-668c0889f69f', ei.[ID], '4551B63A-455E-4772-BA80-71135CFFFA98', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND ei.[Name] = 'UQ_UserPushDevice_User_Provider_TokenHash' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8b8c48f4-dbf0-44e5-b048-47c35b24de1f', ei.[ID], 'D9945374-002B-495F-83FB-D06FC9CF4CA8', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND ei.[Name] = 'UQ_UserPushDevice_User_Provider_TokenHash' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bcb1a92f-0c0e-41eb-aade-ed16a4acf604', ei.[ID], '5172CC1C-DB54-442F-AD34-3BC081D90774', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND ei.[Name] = 'UQ_UserPushDevice_User_Provider_TokenHash' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);

/* SQL text to sync 3 entity field value row(s) for entity field ID FED2B954-B21E-46F1-A83B-3735B91E2155 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('47ce7c2c-5885-415b-815a-5958123e7200', 'FED2B954-B21E-46F1-A83B-3735B91E2155', 1, 'Full', 'Full', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d5b27fb9-3bf9-49dd-b691-3c1e63768309', 'FED2B954-B21E-46F1-A83B-3735B91E2155', 2, 'Generic', 'Generic', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e91db195-c809-48af-9a36-6efcc6a6cb09', 'FED2B954-B21E-46F1-A83B-3735B91E2155', 3, 'TitleOnly', 'TitleOnly', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID FED2B954-B21E-46F1-A83B-3735B91E2155 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='FED2B954-B21E-46F1-A83B-3735B91E2155';

/* SQL text to sync 2 entity field value row(s) for entity field ID 52397475-B056-4727-A495-DF6F1C7D97F0 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('29350940-4bb0-40f8-ba0f-cd06fc7563f7', '52397475-B056-4727-A495-DF6F1C7D97F0', 1, 'Allow', 'Allow', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('1002b9aa-ecdd-45ab-beaf-cf22fabbe804', '52397475-B056-4727-A495-DF6F1C7D97F0', 2, 'Deny', 'Deny', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 52397475-B056-4727-A495-DF6F1C7D97F0 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='52397475-B056-4727-A495-DF6F1C7D97F0';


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
    @Push nvarchar(20) = NULL,
    @DesktopOS_Clear bit = 0,
    @DesktopOS nvarchar(20) = NULL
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
                [Push],
                [DesktopOS]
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
                CASE WHEN @Push_Clear = 1 THEN NULL ELSE ISNULL(@Push, NULL) END,
                CASE WHEN @DesktopOS_Clear = 1 THEN NULL ELSE ISNULL(@DesktopOS, NULL) END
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
                [Push],
                [DesktopOS]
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
                CASE WHEN @Push_Clear = 1 THEN NULL ELSE ISNULL(@Push, NULL) END,
                CASE WHEN @DesktopOS_Clear = 1 THEN NULL ELSE ISNULL(@DesktopOS, NULL) END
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
    @Push nvarchar(20) = NULL,
    @DesktopOS_Clear bit = 0,
    @DesktopOS nvarchar(20) = NULL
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
        [DesktopOS] = CASE WHEN @DesktopOS_Clear = 1 THEN NULL ELSE ISNULL(@DesktopOS, [DesktopOS]) END,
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
    @PushEnabled bit = NULL,
    @UserPriority_Clear bit = 0,
    @UserPriority nvarchar(20) = NULL,
    @DesktopOSEnabled_Clear bit = 0,
    @DesktopOSEnabled bit = NULL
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
                [PushEnabled],
                [UserPriority],
                [DesktopOSEnabled]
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
                CASE WHEN @PushEnabled_Clear = 1 THEN NULL ELSE ISNULL(@PushEnabled, NULL) END,
                CASE WHEN @UserPriority_Clear = 1 THEN NULL ELSE ISNULL(@UserPriority, NULL) END,
                CASE WHEN @DesktopOSEnabled_Clear = 1 THEN NULL ELSE ISNULL(@DesktopOSEnabled, NULL) END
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
                [PushEnabled],
                [UserPriority],
                [DesktopOSEnabled]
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
                CASE WHEN @PushEnabled_Clear = 1 THEN NULL ELSE ISNULL(@PushEnabled, NULL) END,
                CASE WHEN @UserPriority_Clear = 1 THEN NULL ELSE ISNULL(@UserPriority, NULL) END,
                CASE WHEN @DesktopOSEnabled_Clear = 1 THEN NULL ELSE ISNULL(@DesktopOSEnabled, NULL) END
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
    @PushEnabled bit = NULL,
    @UserPriority_Clear bit = 0,
    @UserPriority nvarchar(20) = NULL,
    @DesktopOSEnabled_Clear bit = 0,
    @DesktopOSEnabled bit = NULL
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
        [UserPriority] = CASE WHEN @UserPriority_Clear = 1 THEN NULL ELSE ISNULL(@UserPriority, [UserPriority]) END,
        [DesktopOSEnabled] = CASE WHEN @DesktopOSEnabled_Clear = 1 THEN NULL ELSE ISNULL(@DesktopOSEnabled, [DesktopOSEnabled]) END,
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

-- Index for foreign key BrandKitID in table UserNotificationType
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserNotificationType_BrandKitID'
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
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'BrandKitID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_UserNotificationType_BrandKitID ON [${flyway:defaultSchema}].[UserNotificationType] ([BrandKitID]);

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
    MJTemplate_SMSTemplateID.[Name] AS [SMSTemplate],
    MJBrandKit_BrandKitID.[Name] AS [BrandKit]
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
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[BrandKit] AS MJBrandKit_BrandKitID
  ON
    [u].[BrandKitID] = MJBrandKit_BrandKitID.[ID]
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
    @DefaultPush bit = NULL,
    @DefaultPriority nvarchar(20) = NULL,
    @DefaultNeedsAction bit = NULL,
    @CardDriverClass_Clear bit = 0,
    @CardDriverClass nvarchar(255) = NULL,
    @WrapInBrandKit bit = NULL,
    @BrandKitID_Clear bit = 0,
    @BrandKitID uniqueidentifier = NULL,
    @DefaultDesktopOS bit = NULL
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
                [DefaultPush],
                [DefaultPriority],
                [DefaultNeedsAction],
                [CardDriverClass],
                [WrapInBrandKit],
                [BrandKitID],
                [DefaultDesktopOS]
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
                ISNULL(@DefaultPush, 0),
                ISNULL(@DefaultPriority, 'Normal'),
                ISNULL(@DefaultNeedsAction, 0),
                CASE WHEN @CardDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@CardDriverClass, NULL) END,
                ISNULL(@WrapInBrandKit, 1),
                CASE WHEN @BrandKitID_Clear = 1 THEN NULL ELSE ISNULL(@BrandKitID, NULL) END,
                ISNULL(@DefaultDesktopOS, 0)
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
                [DefaultPush],
                [DefaultPriority],
                [DefaultNeedsAction],
                [CardDriverClass],
                [WrapInBrandKit],
                [BrandKitID],
                [DefaultDesktopOS]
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
                ISNULL(@DefaultPush, 0),
                ISNULL(@DefaultPriority, 'Normal'),
                ISNULL(@DefaultNeedsAction, 0),
                CASE WHEN @CardDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@CardDriverClass, NULL) END,
                ISNULL(@WrapInBrandKit, 1),
                CASE WHEN @BrandKitID_Clear = 1 THEN NULL ELSE ISNULL(@BrandKitID, NULL) END,
                ISNULL(@DefaultDesktopOS, 0)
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
    @DefaultPush bit = NULL,
    @DefaultPriority nvarchar(20) = NULL,
    @DefaultNeedsAction bit = NULL,
    @CardDriverClass_Clear bit = 0,
    @CardDriverClass nvarchar(255) = NULL,
    @WrapInBrandKit bit = NULL,
    @BrandKitID_Clear bit = 0,
    @BrandKitID uniqueidentifier = NULL,
    @DefaultDesktopOS bit = NULL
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
        [DefaultPriority] = ISNULL(@DefaultPriority, [DefaultPriority]),
        [DefaultNeedsAction] = ISNULL(@DefaultNeedsAction, [DefaultNeedsAction]),
        [CardDriverClass] = CASE WHEN @CardDriverClass_Clear = 1 THEN NULL ELSE ISNULL(@CardDriverClass, [CardDriverClass]) END,
        [WrapInBrandKit] = ISNULL(@WrapInBrandKit, [WrapInBrandKit]),
        [BrandKitID] = CASE WHEN @BrandKitID_Clear = 1 THEN NULL ELSE ISNULL(@BrandKitID, [BrandKitID]) END,
        [DefaultDesktopOS] = ISNULL(@DefaultDesktopOS, [DefaultDesktopOS]),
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
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserPushDevices] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserPushDevices] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserPushDevices] FROM [cdp_UI]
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

REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserPushDevices] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserPushDevices] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserPushDevices] FROM [cdp_UI]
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
    @DeviceToken nvarchar(1000),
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
    @LastErrorAt datetimeoffset = NULL,
    @TokenHash_Clear bit = 0,
    @TokenHash nvarchar(64) = NULL,
    @NotificationPrivacyMode_Clear bit = 0,
    @NotificationPrivacyMode nvarchar(20) = NULL,
    @UserAgent_Clear bit = 0,
    @UserAgent nvarchar(255) = NULL,
    @OSVersion_Clear bit = 0,
    @OSVersion nvarchar(100) = NULL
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
                [LastErrorAt],
                [TokenHash],
                [NotificationPrivacyMode],
                [UserAgent],
                [OSVersion]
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
                CASE WHEN @LastErrorAt_Clear = 1 THEN NULL ELSE ISNULL(@LastErrorAt, NULL) END,
                CASE WHEN @TokenHash_Clear = 1 THEN NULL ELSE ISNULL(@TokenHash, NULL) END,
                CASE WHEN @NotificationPrivacyMode_Clear = 1 THEN NULL ELSE ISNULL(@NotificationPrivacyMode, NULL) END,
                CASE WHEN @UserAgent_Clear = 1 THEN NULL ELSE ISNULL(@UserAgent, NULL) END,
                CASE WHEN @OSVersion_Clear = 1 THEN NULL ELSE ISNULL(@OSVersion, NULL) END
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
                [LastErrorAt],
                [TokenHash],
                [NotificationPrivacyMode],
                [UserAgent],
                [OSVersion]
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
                CASE WHEN @LastErrorAt_Clear = 1 THEN NULL ELSE ISNULL(@LastErrorAt, NULL) END,
                CASE WHEN @TokenHash_Clear = 1 THEN NULL ELSE ISNULL(@TokenHash, NULL) END,
                CASE WHEN @NotificationPrivacyMode_Clear = 1 THEN NULL ELSE ISNULL(@NotificationPrivacyMode, NULL) END,
                CASE WHEN @UserAgent_Clear = 1 THEN NULL ELSE ISNULL(@UserAgent, NULL) END,
                CASE WHEN @OSVersion_Clear = 1 THEN NULL ELSE ISNULL(@OSVersion, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwUserPushDevices] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserPushDevice] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserPushDevice] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserPushDevice] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserPushDevice] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: User Push Devices */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserPushDevice] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserPushDevice] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserPushDevice] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserPushDevice] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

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
    @DeviceToken nvarchar(1000) = NULL,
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
    @LastErrorAt datetimeoffset = NULL,
    @TokenHash_Clear bit = 0,
    @TokenHash nvarchar(64) = NULL,
    @NotificationPrivacyMode_Clear bit = 0,
    @NotificationPrivacyMode nvarchar(20) = NULL,
    @UserAgent_Clear bit = 0,
    @UserAgent nvarchar(255) = NULL,
    @OSVersion_Clear bit = 0,
    @OSVersion nvarchar(100) = NULL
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
        [TokenHash] = CASE WHEN @TokenHash_Clear = 1 THEN NULL ELSE ISNULL(@TokenHash, [TokenHash]) END,
        [NotificationPrivacyMode] = CASE WHEN @NotificationPrivacyMode_Clear = 1 THEN NULL ELSE ISNULL(@NotificationPrivacyMode, [NotificationPrivacyMode]) END,
        [UserAgent] = CASE WHEN @UserAgent_Clear = 1 THEN NULL ELSE ISNULL(@UserAgent, [UserAgent]) END,
        [OSVersion] = CASE WHEN @OSVersion_Clear = 1 THEN NULL ELSE ISNULL(@OSVersion, [OSVersion]) END,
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

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserPushDevice] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserPushDevice] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserPushDevice] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserPushDevice] TO [cdp_UI], [cdp_Developer], [cdp_Integration]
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

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserPushDevice] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserPushDevice] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserPushDevice] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserPushDevice] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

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
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserPushDevice] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserPushDevice] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserPushDevice] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserPushDevice] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: User Push Devices */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserPushDevice] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserPushDevice] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserPushDevice] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserPushDevice] TO [cdp_UI], [cdp_Developer], [cdp_Integration];


/* SQL text to sync entity indexes (1 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '90ad3c23-43c6-4869-9d1a-836d3768c7cc', '4FC30A03-FC6E-4FB6-A2D4-94518815310B', 'IDX_AUTO_MJ_FKEY_UserPushDevice_UserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_UserPushDevice_UserID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7874a5a2-dcea-4748-954a-6f19db422387', ei.[ID], '4551B63A-455E-4772-BA80-71135CFFFA98', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '4FC30A03-FC6E-4FB6-A2D4-94518815310B' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_UserPushDevice_UserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
