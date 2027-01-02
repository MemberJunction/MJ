-- =============================================================================
-- Notifications in the Unified Inbox — Wave 0 Schema & Existing User Backfill
-- =============================================================================
--
-- 1. UserNotification (MJ: User Notifications):
--      - Priority (Low | Normal | High), NeedsAction, ActionCompletedAt
--      - Four nullable provenance FKs: SourceApplicationID, SourceAgentID,
--        SourceConversationDetailID, SourceInboxMessageID
--      - Composite indexes for unified server-side feed & view count queries
--
-- 2. UserNotificationType (MJ: User Notification Types):
--      - Keep existing Priority INT (display sort order) untouched
--      - Add DefaultPriority (Low | Normal | High), DefaultNeedsAction,
--        CardDriverClass, WrapInBrandKit, BrandKitID (FK -> BrandKit)
--
-- 3. UserNotificationPreference (MJ: User Notification Preferences):
--      - Add UserPriority (Low | Normal | High, nullable = inherit)
--
-- 4. BrandKitAsset (MJ: Brand Kit Assets):
--      - Make FileID nullable
--      - Add ExternalURL NVARCHAR(2048) NULL
--      - Add CHECK constraints enforcing (FileID IS NOT NULL OR ExternalURL IS NOT NULL)
--        and HTTPS-only ExternalURL
--
-- 5. Existing active users -> Inbox app (idempotent Edge 10 backfill):
--      - Grant MJ: User Applications (IsActive = 1) for Inbox
--        (78B0C46C-2E66-4956-9FBF-71B204FEFB68) to active users who have no
--        existing UserApplication row for Inbox (respecting explicit opt-outs).
-- =============================================================================

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

-- =============================================================================
-- 1. UserNotification additions, constraints & composite indexes
-- =============================================================================

ALTER TABLE [${flyway:defaultSchema}].[UserNotification]
ADD [Priority] NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_UserNotification_Priority] DEFAULT (N'Normal'),
    [NeedsAction] BIT NOT NULL
        CONSTRAINT [DF_UserNotification_NeedsAction] DEFAULT (0),
    [ActionCompletedAt] DATETIMEOFFSET NULL,
    [SourceApplicationID] UNIQUEIDENTIFIER NULL,
    [SourceAgentID] UNIQUEIDENTIFIER NULL,
    [SourceConversationDetailID] UNIQUEIDENTIFIER NULL,
    [SourceInboxMessageID] UNIQUEIDENTIFIER NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[UserNotification]
ADD CONSTRAINT [CK_UserNotification_Priority]
        CHECK ([Priority] IN (N'Low', N'Normal', N'High')),
    CONSTRAINT [FK_UserNotification_SourceApplication]
        FOREIGN KEY ([SourceApplicationID]) REFERENCES [${flyway:defaultSchema}].[Application]([ID]),
    CONSTRAINT [FK_UserNotification_SourceAgent]
        FOREIGN KEY ([SourceAgentID]) REFERENCES [${flyway:defaultSchema}].[AIAgent]([ID]),
    CONSTRAINT [FK_UserNotification_SourceConversationDetail]
        FOREIGN KEY ([SourceConversationDetailID]) REFERENCES [${flyway:defaultSchema}].[ConversationDetail]([ID]),
    CONSTRAINT [FK_UserNotification_SourceInboxMessage]
        FOREIGN KEY ([SourceInboxMessageID]) REFERENCES [${flyway:defaultSchema}].[InboxMessage]([ID]);
GO

CREATE NONCLUSTERED INDEX [IDX_UserNotification_User_CreatedAt]
    ON [${flyway:defaultSchema}].[UserNotification] ([UserID], [__mj_CreatedAt] DESC, [ID] DESC);
GO

CREATE NONCLUSTERED INDEX [IDX_UserNotification_User_Unread_NeedsAction]
    ON [${flyway:defaultSchema}].[UserNotification] ([UserID], [NeedsAction], [ActionCompletedAt], [Unread]);
GO

-- =============================================================================
-- 2. UserNotificationType additions & constraints (keep existing Priority INT)
-- =============================================================================

ALTER TABLE [${flyway:defaultSchema}].[UserNotificationType]
ADD [DefaultPriority] NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_UserNotificationType_DefaultPriority] DEFAULT (N'Normal'),
    [DefaultNeedsAction] BIT NOT NULL
        CONSTRAINT [DF_UserNotificationType_DefaultNeedsAction] DEFAULT (0),
    [CardDriverClass] NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [WrapInBrandKit] BIT NOT NULL
        CONSTRAINT [DF_UserNotificationType_WrapInBrandKit] DEFAULT (1),
    [BrandKitID] UNIQUEIDENTIFIER NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[UserNotificationType]
ADD CONSTRAINT [CK_UserNotificationType_DefaultPriority]
        CHECK ([DefaultPriority] IN (N'Low', N'Normal', N'High')),
    CONSTRAINT [FK_UserNotificationType_BrandKit]
        FOREIGN KEY ([BrandKitID]) REFERENCES [${flyway:defaultSchema}].[BrandKit]([ID]);
GO

-- =============================================================================
-- 3. UserNotificationPreference additions & constraints
-- =============================================================================

ALTER TABLE [${flyway:defaultSchema}].[UserNotificationPreference]
ADD [UserPriority] NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[UserNotificationPreference]
ADD CONSTRAINT [CK_UserNotificationPreference_UserPriority]
        CHECK ([UserPriority] IN (N'Low', N'Normal', N'High'));
GO

-- =============================================================================
-- 4. BrandKitAsset: nullable FileID + ExternalURL + source/HTTPS checks
-- =============================================================================

DROP INDEX [IDX_AUTO_MJ_FKEY_BrandKitAsset_FileID]
    ON [${flyway:defaultSchema}].[BrandKitAsset];
GO

-- On a database that already has native Row-Level Security applied, the read policy on File is
-- compiled into SCHEMABINDING functions that read BrandKitAsset.FileID, and SQL Server refuses to
-- alter a column that such a function depends on (error 4922). Drop the policy and functions that
-- depend on it, and nothing else. `mj migrate` compiles them again after the last migration.
-- They are looked up instead of named, because the policy compiler numbers the functions and an
-- install can change the filter they come from. A new database has none, so nothing is dropped.
DECLARE @assetTable INT = OBJECT_ID(N'[${flyway:defaultSchema}].[BrandKitAsset]');
DECLARE @dependents TABLE ([ObjectID] INT NOT NULL PRIMARY KEY, [Depth] INT NOT NULL);
DECLARE @dropSql NVARCHAR(MAX);

-- Depth 1 reads the column directly. Each further level is schema-bound to the one before.
WITH [Chain] AS (
    SELECT d.[referencing_id] AS [ObjectID], 1 AS [Depth]
    FROM sys.sql_expression_dependencies d
    WHERE d.[referenced_class] = 1 -- objects and columns only
      AND d.[referencing_class] = 1
      AND d.[referenced_id] = @assetTable
      AND d.[referenced_minor_id] = COLUMNPROPERTY(@assetTable, N'FileID', 'ColumnId')
      AND d.[is_schema_bound_reference] = 1
    UNION ALL
    SELECT d.[referencing_id], c.[Depth] + 1
    FROM [Chain] c
    INNER JOIN sys.sql_expression_dependencies d
        ON d.[referenced_class] = 1
       AND d.[referencing_class] = 1
       AND d.[referenced_id] = c.[ObjectID]
       AND d.[referencing_id] <> c.[ObjectID]
       AND d.[is_schema_bound_reference] = 1
)
INSERT INTO @dependents ([ObjectID], [Depth])
SELECT c.[ObjectID], MAX(c.[Depth])
FROM [Chain] c
INNER JOIN sys.objects o ON o.[object_id] = c.[ObjectID]
WHERE o.[schema_id] = SCHEMA_ID(N'${flyway:defaultSchema}')
  AND (
        (o.[type] = 'SP' AND LEFT(o.[name], 7) = N'sp_rls_')
     OR (o.[type] IN ('FN', 'IF', 'TF') AND LEFT(o.[name], 7) = N'fn_rls_')
  )
GROUP BY c.[ObjectID];

-- Deepest first, so each object is dropped before the ones it depends on.
SELECT @dropSql = STRING_AGG(
    CAST(
        CASE o.[type] WHEN 'SP' THEN N'DROP SECURITY POLICY ' ELSE N'DROP FUNCTION ' END
        + QUOTENAME(SCHEMA_NAME(o.[schema_id])) + N'.' + QUOTENAME(o.[name]) + N';'
    AS NVARCHAR(MAX)), CHAR(10)
) WITHIN GROUP (ORDER BY d.[Depth] DESC, o.[name])
FROM @dependents d
INNER JOIN sys.objects o ON o.[object_id] = d.[ObjectID];

IF @dropSql IS NOT NULL
    EXEC sys.sp_executesql @dropSql;
GO

ALTER TABLE [${flyway:defaultSchema}].[BrandKitAsset]
ALTER COLUMN [FileID] UNIQUEIDENTIFIER NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[BrandKitAsset]
ADD [ExternalURL] NVARCHAR(2048) COLLATE SQL_Latin1_General_CP1_CI_AS NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[BrandKitAsset]
ADD CONSTRAINT [CK_BrandKitAsset_FileOrExternalURL]
        CHECK ([FileID] IS NOT NULL OR ([ExternalURL] IS NOT NULL AND LTRIM(RTRIM([ExternalURL])) <> N'')),
    CONSTRAINT [CK_BrandKitAsset_ExternalURL_Https]
        CHECK ([ExternalURL] IS NULL OR [ExternalURL] LIKE N'https://%');
GO

-- =============================================================================
-- 5. Idempotent Edge 10 Backfill: Grant Inbox App to Existing Active Users
-- =============================================================================

IF EXISTS (
    SELECT 1
    FROM [${flyway:defaultSchema}].[Application]
    WHERE [ID] = '78B0C46C-2E66-4956-9FBF-71B204FEFB68'
)
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[UserApplication] ([UserID], [ApplicationID], [Sequence], [IsActive])
    SELECT
        u.[ID],
        '78B0C46C-2E66-4956-9FBF-71B204FEFB68',
        COALESCE((
            SELECT MAX(ua2.[Sequence])
            FROM [${flyway:defaultSchema}].[UserApplication] ua2
            WHERE ua2.[UserID] = u.[ID]
        ), 0) + 1,
        1
    FROM [${flyway:defaultSchema}].[User] u
    WHERE u.[IsActive] = 1
      AND NOT EXISTS (
          SELECT 1
          FROM [${flyway:defaultSchema}].[UserApplication] ua
          WHERE ua.[UserID] = u.[ID]
            AND ua.[ApplicationID] = '78B0C46C-2E66-4956-9FBF-71B204FEFB68'
      );
END;
GO

-- =============================================================================
-- 6. Extended Properties (Column Descriptions)
-- =============================================================================

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Semantic priority level for this notification (Low, Normal, or High). Stamped at creation from user preference override, caller priority, or notification type default.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'UserNotification',
    @level2type = N'COLUMN', @level2name = N'Priority';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'When true, this notification requires an explicit user action (such as answering an Agent Request) and appears in the Unified Inbox Needs you group until ActionCompletedAt is set.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'UserNotification',
    @level2type = N'COLUMN', @level2name = N'NeedsAction';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Timestamp when the user completed the required action or marked the notification done. Clears the item from the Needs you group while preserving history.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'UserNotification',
    @level2type = N'COLUMN', @level2name = N'ActionCompletedAt';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional provenance reference to the MJ: Applications record that originated this notification, enabling indexed application filtering in Unified Inbox.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'UserNotification',
    @level2type = N'COLUMN', @level2name = N'SourceApplicationID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional provenance reference to the MJ: AI Agents record that originated this notification.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'UserNotification',
    @level2type = N'COLUMN', @level2name = N'SourceAgentID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional provenance reference to the MJ: Conversation Details message that originated this notification.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'UserNotification',
    @level2type = N'COLUMN', @level2name = N'SourceConversationDetailID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional provenance reference to the MJ: Inbox Messages record associated with or originating this notification.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'UserNotification',
    @level2type = N'COLUMN', @level2name = N'SourceInboxMessageID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Default semantic priority level (Low, Normal, or High) applied to newly created notifications of this type unless overridden by user preference or caller.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'UserNotificationType',
    @level2type = N'COLUMN', @level2name = N'DefaultPriority';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'When true, notifications of this type default to NeedsAction = 1 and surface in the Unified Inbox Needs you group.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'UserNotificationType',
    @level2type = N'COLUMN', @level2name = N'DefaultNeedsAction';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional @RegisterClass driver key for rendering a custom notification card in Unified Inbox. When NULL, the standard notification card is rendered.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'UserNotificationType',
    @level2type = N'COLUMN', @level2name = N'CardDriverClass';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'When true, email notifications of this type are wrapped in the resolved Brand Kit HTML chrome (inline CSS, dark-mode safe).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'UserNotificationType',
    @level2type = N'COLUMN', @level2name = N'WrapInBrandKit';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional explicit Brand Kit used when wrapping email notifications of this type. Resolution order: BrandKitID -> company default kit -> org default kit -> neutral fallback.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'UserNotificationType',
    @level2type = N'COLUMN', @level2name = N'BrandKitID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional per-user priority override (Low, Normal, or High) for this notification type. NULL inherits the notification or type default priority.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'UserNotificationPreference',
    @level2type = N'COLUMN', @level2name = N'UserPriority';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional public HTTPS URL pointing to an externally hosted image asset (for example a CDN-hosted logo). Validated against SSRF/private IP rules and image MIME checks; at least one of FileID or ExternalURL must be populated.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'BrandKitAsset',
    @level2type = N'COLUMN', @level2name = N'ExternalURL';
GO























































-- =============================================================================
-- GENERATED BY MemberJunction CodeGen — DO NOT EDIT BY HAND
-- =============================================================================
-- Everything below this banner was produced by MemberJunction CodeGen for the
-- four tables modified above (UserNotification, UserNotificationType,
-- UserNotificationPreference, BrandKitAsset):
--   - EntityField inserts (with apply-time dynamic Sequence subqueries)
--   - EntityFieldValue syncs + ValueListType updates for Priority/DefaultPriority/UserPriority
--   - EntityRelationship rows for the 5 new foreign keys
--   - Foreign key indexes, regenerated base views, spCreate/spUpdate/spDelete
--     stored procedures, and role permission grants
--   - Virtual related-entity name EntityField inserts and EntityIndex metadata
-- Unrelated fresh-install regenerations for untouched entities were excluded.
-- If the hand-written DDL above changes, re-run CodeGen and replace this section.
-- =============================================================================

/* SQL text to insert 14 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7fbce781-82c1-4640-95fc-a968ec3e9cff' OR (EntityID = '4B35F25F-D5E7-4489-B722-29B75AF384A8' AND Name = 'UserPriority')) BEGIN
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
            '7fbce781-82c1-4640-95fc-a968ec3e9cff',
            '4B35F25F-D5E7-4489-B722-29B75AF384A8', -- Entity: MJ: User Notification Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '4B35F25F-D5E7-4489-B722-29B75AF384A8'),
            'UserPriority',
            'User Priority',
            'Optional per-user priority override (Low, Normal, or High) for this notification type. NULL inherits the notification or type default priority.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '929599cf-087d-4865-8381-a683a6ff1052' OR (EntityID = '712D12AA-7673-4221-A3FB-2BB7E4E50677' AND Name = 'ExternalURL')) BEGIN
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
            '929599cf-087d-4865-8381-a683a6ff1052',
            '712D12AA-7673-4221-A3FB-2BB7E4E50677', -- Entity: MJ: Brand Kit Assets
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '712D12AA-7673-4221-A3FB-2BB7E4E50677'),
            'ExternalURL',
            'External URL',
            'Optional public HTTPS URL pointing to an externally hosted image asset (for example a CDN-hosted logo). Validated against SSRF/private IP rules and image MIME checks; at least one of FileID or ExternalURL must be populated.',
            'nvarchar',
            4096,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '304f1eb9-90c6-4a11-b821-3fd85ada2bd3' OR (EntityID = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'Priority')) BEGIN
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
            '304f1eb9-90c6-4a11-b821-3fd85ada2bd3',
            '14248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: User Notifications
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6'),
            'Priority',
            'Priority',
            'Semantic priority level for this notification (Low, Normal, or High). Stamped at creation from user preference override, caller priority, or notification type default.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Normal',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0e54570f-9cfb-43a1-9acc-22332feae7b2' OR (EntityID = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'NeedsAction')) BEGIN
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
            '0e54570f-9cfb-43a1-9acc-22332feae7b2',
            '14248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: User Notifications
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6'),
            'NeedsAction',
            'Needs Action',
            'When true, this notification requires an explicit user action (such as answering an Agent Request) and appears in the Unified Inbox Needs you group until ActionCompletedAt is set.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'eb62cf19-ac0d-4d06-8392-1bc84434c0b2' OR (EntityID = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'ActionCompletedAt')) BEGIN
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
            'eb62cf19-ac0d-4d06-8392-1bc84434c0b2',
            '14248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: User Notifications
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6'),
            'ActionCompletedAt',
            'Action Completed At',
            'Timestamp when the user completed the required action or marked the notification done. Clears the item from the Needs you group while preserving history.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ea43716e-a3c6-46f9-a16c-f4b7ad8d34b1' OR (EntityID = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'SourceApplicationID')) BEGIN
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
            'ea43716e-a3c6-46f9-a16c-f4b7ad8d34b1',
            '14248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: User Notifications
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6'),
            'SourceApplicationID',
            'Source Application ID',
            'Optional provenance reference to the MJ: Applications record that originated this notification, enabling indexed application filtering in Unified Inbox.',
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
            'E8238F34-2837-EF11-86D4-6045BDEE16E6',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ad43effe-c428-43a2-b099-367079376f58' OR (EntityID = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'SourceAgentID')) BEGIN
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
            'ad43effe-c428-43a2-b099-367079376f58',
            '14248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: User Notifications
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6'),
            'SourceAgentID',
            'Source Agent ID',
            'Optional provenance reference to the MJ: AI Agents record that originated this notification.',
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
            'CDB135CC-6D3C-480B-90AE-25B7805F82C1',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '14d8dfd2-58a5-42a3-8b21-3e9106ac431d' OR (EntityID = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'SourceConversationDetailID')) BEGIN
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
            '14d8dfd2-58a5-42a3-8b21-3e9106ac431d',
            '14248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: User Notifications
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6'),
            'SourceConversationDetailID',
            'Source Conversation Detail ID',
            'Optional provenance reference to the MJ: Conversation Details message that originated this notification.',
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
            '12248F34-2837-EF11-86D4-6045BDEE16E6',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7abcf2e0-de51-4af3-9394-ebedfeedfa93' OR (EntityID = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'SourceInboxMessageID')) BEGIN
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
            '7abcf2e0-de51-4af3-9394-ebedfeedfa93',
            '14248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: User Notifications
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6'),
            'SourceInboxMessageID',
            'Source Inbox Message ID',
            'Optional provenance reference to the MJ: Inbox Messages record associated with or originating this notification.',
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
            '70907986-0493-4DF3-BB58-F475214FABE3',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ecd6e7c0-6e4b-4855-8014-02d98109d3b6' OR (EntityID = '7AA13345-ACE3-403F-8F5A-CB742AB1C631' AND Name = 'DefaultPriority')) BEGIN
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
            'ecd6e7c0-6e4b-4855-8014-02d98109d3b6',
            '7AA13345-ACE3-403F-8F5A-CB742AB1C631', -- Entity: MJ: User Notification Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7AA13345-ACE3-403F-8F5A-CB742AB1C631'),
            'DefaultPriority',
            'Default Priority',
            'Default semantic priority level (Low, Normal, or High) applied to newly created notifications of this type unless overridden by user preference or caller.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Normal',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0855f901-0a53-4885-b8d1-c1085e1f2ab3' OR (EntityID = '7AA13345-ACE3-403F-8F5A-CB742AB1C631' AND Name = 'DefaultNeedsAction')) BEGIN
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
            '0855f901-0a53-4885-b8d1-c1085e1f2ab3',
            '7AA13345-ACE3-403F-8F5A-CB742AB1C631', -- Entity: MJ: User Notification Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7AA13345-ACE3-403F-8F5A-CB742AB1C631'),
            'DefaultNeedsAction',
            'Default Needs Action',
            'When true, notifications of this type default to NeedsAction = 1 and surface in the Unified Inbox Needs you group.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '52b8f4ad-f66a-4de3-9c37-1d3d4bce3232' OR (EntityID = '7AA13345-ACE3-403F-8F5A-CB742AB1C631' AND Name = 'CardDriverClass')) BEGIN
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
            '52b8f4ad-f66a-4de3-9c37-1d3d4bce3232',
            '7AA13345-ACE3-403F-8F5A-CB742AB1C631', -- Entity: MJ: User Notification Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7AA13345-ACE3-403F-8F5A-CB742AB1C631'),
            'CardDriverClass',
            'Card Driver Class',
            'Optional @RegisterClass driver key for rendering a custom notification card in Unified Inbox. When NULL, the standard notification card is rendered.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '88c41aef-f5fc-404a-bd79-5855275c2035' OR (EntityID = '7AA13345-ACE3-403F-8F5A-CB742AB1C631' AND Name = 'WrapInBrandKit')) BEGIN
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
            '88c41aef-f5fc-404a-bd79-5855275c2035',
            '7AA13345-ACE3-403F-8F5A-CB742AB1C631', -- Entity: MJ: User Notification Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7AA13345-ACE3-403F-8F5A-CB742AB1C631'),
            'WrapInBrandKit',
            'Wrap In Brand Kit',
            'When true, email notifications of this type are wrapped in the resolved Brand Kit HTML chrome (inline CSS, dark-mode safe).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3bc0c559-9f00-4a67-992a-2da0d3bfd9e8' OR (EntityID = '7AA13345-ACE3-403F-8F5A-CB742AB1C631' AND Name = 'BrandKitID')) BEGIN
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
            '3bc0c559-9f00-4a67-992a-2da0d3bfd9e8',
            '7AA13345-ACE3-403F-8F5A-CB742AB1C631', -- Entity: MJ: User Notification Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7AA13345-ACE3-403F-8F5A-CB742AB1C631'),
            'BrandKitID',
            'Brand Kit ID',
            'Optional explicit Brand Kit used when wrapping email notifications of this type. Resolution order: BrandKitID -> company default kit -> org default kit -> neutral fallback.',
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
            '370063B4-E662-43C2-BAB6-88868597AEBD',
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

/* SQL text to sync 3 entity field value row(s) for entity field ID 304F1EB9-90C6-4A11-B821-3FD85ADA2BD3 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('aa907443-7837-4929-b7b5-ebeda4f9fa47', '304F1EB9-90C6-4A11-B821-3FD85ADA2BD3', 1, 'High', 'High', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d5205d61-b6b8-499f-be1e-a2ad4957d554', '304F1EB9-90C6-4A11-B821-3FD85ADA2BD3', 2, 'Low', 'Low', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d1d7f965-7cce-407a-9365-303e5e9fee77', '304F1EB9-90C6-4A11-B821-3FD85ADA2BD3', 3, 'Normal', 'Normal', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 304F1EB9-90C6-4A11-B821-3FD85ADA2BD3 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='304F1EB9-90C6-4A11-B821-3FD85ADA2BD3';

/* SQL text to sync 3 entity field value row(s) for entity field ID ECD6E7C0-6E4B-4855-8014-02D98109D3B6 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('b1490d34-1733-429d-bb31-f38f30596117', 'ECD6E7C0-6E4B-4855-8014-02D98109D3B6', 1, 'High', 'High', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('86bba3b3-60db-4c73-a809-9157cdad88c6', 'ECD6E7C0-6E4B-4855-8014-02D98109D3B6', 2, 'Low', 'Low', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('a6e579c8-84d9-4ad2-a4d5-2c62e5e44240', 'ECD6E7C0-6E4B-4855-8014-02D98109D3B6', 3, 'Normal', 'Normal', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID ECD6E7C0-6E4B-4855-8014-02D98109D3B6 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='ECD6E7C0-6E4B-4855-8014-02D98109D3B6';

/* SQL text to sync 3 entity field value row(s) for entity field ID 7FBCE781-82C1-4640-95FC-A968EC3E9CFF */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('eec382a4-5cee-4e28-9c36-3cfdfe080354', '7FBCE781-82C1-4640-95FC-A968EC3E9CFF', 1, 'High', 'High', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('eb2756b5-b4d7-43b3-a3e0-7de5d57420a3', '7FBCE781-82C1-4640-95FC-A968EC3E9CFF', 2, 'Low', 'Low', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('91ecfb1b-0d51-4c31-8872-af534a219d93', '7FBCE781-82C1-4640-95FC-A968EC3E9CFF', 3, 'Normal', 'Normal', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 7FBCE781-82C1-4640-95FC-A968EC3E9CFF */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='7FBCE781-82C1-4640-95FC-A968EC3E9CFF';

/* Create Entity Relationship: MJ: AI Agents -> MJ: User Notifications (One To Many via SourceAgentID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'b31eb2f2-2412-4cac-b346-15fcd8368d44' OR ([EntityID] = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND [RelatedEntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityJoinField] = 'SourceAgentID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('b31eb2f2-2412-4cac-b346-15fcd8368d44', 'CDB135CC-6D3C-480B-90AE-25B7805F82C1', '14248F34-2837-EF11-86D4-6045BDEE16E6', 'SourceAgentID', 'One To Many', 1, 1, 58, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Applications -> MJ: User Notifications (One To Many via SourceApplicationID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'f71d0e15-f4fa-4371-8ab3-aab7e0777360' OR ([EntityID] = 'E8238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityJoinField] = 'SourceApplicationID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('f71d0e15-f4fa-4371-8ab3-aab7e0777360', 'E8238F34-2837-EF11-86D4-6045BDEE16E6', '14248F34-2837-EF11-86D4-6045BDEE16E6', 'SourceApplicationID', 'One To Many', 1, 1, 16, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Conversation Details -> MJ: User Notifications (One To Many via SourceConversationDetailID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'ff204743-d8ee-465e-ab32-530e32dc6def' OR ([EntityID] = '12248F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityJoinField] = 'SourceConversationDetailID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('ff204743-d8ee-465e-ab32-530e32dc6def', '12248F34-2837-EF11-86D4-6045BDEE16E6', '14248F34-2837-EF11-86D4-6045BDEE16E6', 'SourceConversationDetailID', 'One To Many', 1, 1, 14, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Brand Kits -> MJ: User Notification Types (One To Many via BrandKitID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'fdf24cc4-3ce4-4d08-baa3-9185a3377a95' OR ([EntityID] = '370063B4-E662-43C2-BAB6-88868597AEBD' AND [RelatedEntityID] = '7AA13345-ACE3-403F-8F5A-CB742AB1C631' AND [RelatedEntityJoinField] = 'BrandKitID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('fdf24cc4-3ce4-4d08-baa3-9185a3377a95', '370063B4-E662-43C2-BAB6-88868597AEBD', '7AA13345-ACE3-403F-8F5A-CB742AB1C631', 'BrandKitID', 'One To Many', 1, 1, 6, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Inbox Messages -> MJ: User Notifications (One To Many via SourceInboxMessageID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'a66170d5-6f08-4b57-935c-6839aa65b1fb' OR ([EntityID] = '70907986-0493-4DF3-BB58-F475214FABE3' AND [RelatedEntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityJoinField] = 'SourceInboxMessageID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('a66170d5-6f08-4b57-935c-6839aa65b1fb', '70907986-0493-4DF3-BB58-F475214FABE3', '14248F34-2837-EF11-86D4-6045BDEE16E6', 'SourceInboxMessageID', 'One To Many', 1, 1, 2, GETUTCDATE(), GETUTCDATE())
   END;

/* SQL text to update entity field related entity name field map for entity field ID 3BC0C559-9F00-4A67-992A-2DA0D3BFD9E8 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='3BC0C559-9F00-4A67-992A-2DA0D3BFD9E8', @RelatedEntityNameFieldMap='BrandKit';

/* SQL text to update entity field related entity name field map for entity field ID EA43716E-A3C6-46F9-A16C-F4B7AD8D34B1 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='EA43716E-A3C6-46F9-A16C-F4B7AD8D34B1', @RelatedEntityNameFieldMap='SourceApplication';

/* SQL text to update entity field related entity name field map for entity field ID AD43EFFE-C428-43A2-B099-367079376F58 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='AD43EFFE-C428-43A2-B099-367079376F58', @RelatedEntityNameFieldMap='SourceAgent';

/* SQL text to update entity field related entity name field map for entity field ID 14D8DFD2-58A5-42A3-8B21-3E9106AC431D */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='14D8DFD2-58A5-42A3-8B21-3E9106AC431D', @RelatedEntityNameFieldMap='SourceConversationDetail';

/* Index for Foreign Keys for BrandKitAsset */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Brand Kit Assets
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key BrandKitID in table BrandKitAsset
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_BrandKitAsset_BrandKitID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[BrandKitAsset]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[BrandKitAsset]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_BrandKitAsset_BrandKitID ON [${flyway:defaultSchema}].[BrandKitAsset] ([BrandKitID]);

-- Index for foreign key FileID in table BrandKitAsset
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_BrandKitAsset_FileID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[BrandKitAsset]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[BrandKitAsset]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'FileID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_BrandKitAsset_FileID ON [${flyway:defaultSchema}].[BrandKitAsset] ([FileID]);

/* Base View SQL for MJ: Brand Kit Assets */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Brand Kit Assets
-- Item: vwBrandKitAssets
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Brand Kit Assets
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  BrandKitAsset
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwBrandKitAssets]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwBrandKitAssets];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwBrandKitAssets]
AS
SELECT
    b.*,
    MJBrandKit_BrandKitID.[Name] AS [BrandKit],
    MJFile_FileID.[Name] AS [File]
FROM
    [${flyway:defaultSchema}].[BrandKitAsset] AS b
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[BrandKit] AS MJBrandKit_BrandKitID
  ON
    [b].[BrandKitID] = MJBrandKit_BrandKitID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[File] AS MJFile_FileID
  ON
    [b].[FileID] = MJFile_FileID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwBrandKitAssets] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwBrandKitAssets] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwBrandKitAssets] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwBrandKitAssets] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Brand Kit Assets */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Brand Kit Assets
-- Item: Permissions for vwBrandKitAssets
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwBrandKitAssets] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwBrandKitAssets] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwBrandKitAssets] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwBrandKitAssets] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Brand Kit Assets */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Brand Kit Assets
-- Item: spCreateBrandKitAsset
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR BrandKitAsset
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateBrandKitAsset]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateBrandKitAsset];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateBrandKitAsset]
    @ID uniqueidentifier = NULL,
    @BrandKitID uniqueidentifier,
    @Name nvarchar(255),
    @AssetType nvarchar(30),
    @FileID_Clear bit = 0,
    @FileID uniqueidentifier = NULL,
    @Usage_Clear bit = 0,
    @Usage nvarchar(MAX) = NULL,
    @IsPrimary bit = NULL,
    @Sequence int = NULL,
    @LicenseNotes_Clear bit = 0,
    @LicenseNotes nvarchar(500) = NULL,
    @IsGenerationReference bit = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @ExternalURL_Clear bit = 0,
    @ExternalURL nvarchar(2048) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[BrandKitAsset]
            (
                [ID],
                [BrandKitID],
                [Name],
                [AssetType],
                [FileID],
                [Usage],
                [IsPrimary],
                [Sequence],
                [LicenseNotes],
                [IsGenerationReference],
                [Configuration],
                [ExternalURL]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @BrandKitID,
                @Name,
                @AssetType,
                CASE WHEN @FileID_Clear = 1 THEN NULL ELSE ISNULL(@FileID, NULL) END,
                CASE WHEN @Usage_Clear = 1 THEN NULL ELSE ISNULL(@Usage, NULL) END,
                ISNULL(@IsPrimary, 0),
                ISNULL(@Sequence, 0),
                CASE WHEN @LicenseNotes_Clear = 1 THEN NULL ELSE ISNULL(@LicenseNotes, NULL) END,
                ISNULL(@IsGenerationReference, 0),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @ExternalURL_Clear = 1 THEN NULL ELSE ISNULL(@ExternalURL, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[BrandKitAsset]
            (
                [BrandKitID],
                [Name],
                [AssetType],
                [FileID],
                [Usage],
                [IsPrimary],
                [Sequence],
                [LicenseNotes],
                [IsGenerationReference],
                [Configuration],
                [ExternalURL]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @BrandKitID,
                @Name,
                @AssetType,
                CASE WHEN @FileID_Clear = 1 THEN NULL ELSE ISNULL(@FileID, NULL) END,
                CASE WHEN @Usage_Clear = 1 THEN NULL ELSE ISNULL(@Usage, NULL) END,
                ISNULL(@IsPrimary, 0),
                ISNULL(@Sequence, 0),
                CASE WHEN @LicenseNotes_Clear = 1 THEN NULL ELSE ISNULL(@LicenseNotes, NULL) END,
                ISNULL(@IsGenerationReference, 0),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @ExternalURL_Clear = 1 THEN NULL ELSE ISNULL(@ExternalURL, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwBrandKitAssets] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateBrandKitAsset] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateBrandKitAsset] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateBrandKitAsset] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Brand Kit Assets */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateBrandKitAsset] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateBrandKitAsset] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateBrandKitAsset] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Brand Kit Assets */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Brand Kit Assets
-- Item: spUpdateBrandKitAsset
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR BrandKitAsset
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateBrandKitAsset]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateBrandKitAsset];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateBrandKitAsset]
    @ID uniqueidentifier,
    @BrandKitID uniqueidentifier = NULL,
    @Name nvarchar(255) = NULL,
    @AssetType nvarchar(30) = NULL,
    @FileID_Clear bit = 0,
    @FileID uniqueidentifier = NULL,
    @Usage_Clear bit = 0,
    @Usage nvarchar(MAX) = NULL,
    @IsPrimary bit = NULL,
    @Sequence int = NULL,
    @LicenseNotes_Clear bit = 0,
    @LicenseNotes nvarchar(500) = NULL,
    @IsGenerationReference bit = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @ExternalURL_Clear bit = 0,
    @ExternalURL nvarchar(2048) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[BrandKitAsset]
    SET
        [BrandKitID] = ISNULL(@BrandKitID, [BrandKitID]),
        [Name] = ISNULL(@Name, [Name]),
        [AssetType] = ISNULL(@AssetType, [AssetType]),
        [FileID] = CASE WHEN @FileID_Clear = 1 THEN NULL ELSE ISNULL(@FileID, [FileID]) END,
        [Usage] = CASE WHEN @Usage_Clear = 1 THEN NULL ELSE ISNULL(@Usage, [Usage]) END,
        [IsPrimary] = ISNULL(@IsPrimary, [IsPrimary]),
        [Sequence] = ISNULL(@Sequence, [Sequence]),
        [LicenseNotes] = CASE WHEN @LicenseNotes_Clear = 1 THEN NULL ELSE ISNULL(@LicenseNotes, [LicenseNotes]) END,
        [IsGenerationReference] = ISNULL(@IsGenerationReference, [IsGenerationReference]),
        [Configuration] = CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, [Configuration]) END,
        [ExternalURL] = CASE WHEN @ExternalURL_Clear = 1 THEN NULL ELSE ISNULL(@ExternalURL, [ExternalURL]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwBrandKitAssets] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwBrandKitAssets]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateBrandKitAsset] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateBrandKitAsset] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateBrandKitAsset] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the BrandKitAsset table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateBrandKitAsset]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateBrandKitAsset];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateBrandKitAsset
ON [${flyway:defaultSchema}].[BrandKitAsset]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[BrandKitAsset]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[BrandKitAsset] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Brand Kit Assets */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateBrandKitAsset] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateBrandKitAsset] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateBrandKitAsset] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Brand Kit Assets */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Brand Kit Assets
-- Item: spDeleteBrandKitAsset
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR BrandKitAsset
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteBrandKitAsset]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteBrandKitAsset];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteBrandKitAsset]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[BrandKitAsset]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteBrandKitAsset] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteBrandKitAsset] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteBrandKitAsset] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Brand Kit Assets */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteBrandKitAsset] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteBrandKitAsset] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteBrandKitAsset] TO [cdp_Developer], [cdp_Integration];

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
    @UserPriority nvarchar(20) = NULL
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
                [UserPriority]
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
                CASE WHEN @UserPriority_Clear = 1 THEN NULL ELSE ISNULL(@UserPriority, NULL) END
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
                [UserPriority]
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
                CASE WHEN @UserPriority_Clear = 1 THEN NULL ELSE ISNULL(@UserPriority, NULL) END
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
    @UserPriority nvarchar(20) = NULL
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
    @BrandKitID uniqueidentifier = NULL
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
                [BrandKitID]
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
                CASE WHEN @BrandKitID_Clear = 1 THEN NULL ELSE ISNULL(@BrandKitID, NULL) END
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
                [BrandKitID]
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
                CASE WHEN @BrandKitID_Clear = 1 THEN NULL ELSE ISNULL(@BrandKitID, NULL) END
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
    @BrandKitID uniqueidentifier = NULL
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

/* Index for Foreign Keys for UserNotification */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Notifications
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key UserID in table UserNotification
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserNotification_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotification]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotification]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_UserNotification_UserID ON [${flyway:defaultSchema}].[UserNotification] ([UserID]);

-- Index for foreign key ResourceTypeID in table UserNotification
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserNotification_ResourceTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotification]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotification]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ResourceTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_UserNotification_ResourceTypeID ON [${flyway:defaultSchema}].[UserNotification] ([ResourceTypeID]);

-- Index for foreign key NotificationTypeID in table UserNotification
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserNotification_NotificationTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotification]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotification]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_UserNotification_NotificationTypeID ON [${flyway:defaultSchema}].[UserNotification] ([NotificationTypeID]);

-- Index for foreign key SourceApplicationID in table UserNotification
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserNotification_SourceApplicationID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotification]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotification]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SourceApplicationID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_UserNotification_SourceApplicationID ON [${flyway:defaultSchema}].[UserNotification] ([SourceApplicationID]);

-- Index for foreign key SourceAgentID in table UserNotification
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserNotification_SourceAgentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotification]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotification]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SourceAgentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_UserNotification_SourceAgentID ON [${flyway:defaultSchema}].[UserNotification] ([SourceAgentID]);

-- Index for foreign key SourceConversationDetailID in table UserNotification
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserNotification_SourceConversationDetailID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotification]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotification]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SourceConversationDetailID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_UserNotification_SourceConversationDetailID ON [${flyway:defaultSchema}].[UserNotification] ([SourceConversationDetailID]);

-- Index for foreign key SourceInboxMessageID in table UserNotification
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserNotification_SourceInboxMessageID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotification]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserNotification]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SourceInboxMessageID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_UserNotification_SourceInboxMessageID ON [${flyway:defaultSchema}].[UserNotification] ([SourceInboxMessageID]);

/* Base View SQL for MJ: User Notifications */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Notifications
-- Item: vwUserNotifications
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: User Notifications
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  UserNotification
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwUserNotifications]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwUserNotifications];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwUserNotifications]
AS
SELECT
    u.*,
    MJUser_UserID.[Name] AS [User],
    MJResourceType_ResourceTypeID.[Name] AS [ResourceType],
    MJUserNotificationType_NotificationTypeID.[Name] AS [NotificationType],
    MJApplication_SourceApplicationID.[Name] AS [SourceApplication],
    MJAIAgent_SourceAgentID.[Name] AS [SourceAgent],
    MJConversationDetail_SourceConversationDetailID.[ExternalID] AS [SourceConversationDetail]
FROM
    [${flyway:defaultSchema}].[UserNotification] AS u
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [u].[UserID] = MJUser_UserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ResourceType] AS MJResourceType_ResourceTypeID
  ON
    [u].[ResourceTypeID] = MJResourceType_ResourceTypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[UserNotificationType] AS MJUserNotificationType_NotificationTypeID
  ON
    [u].[NotificationTypeID] = MJUserNotificationType_NotificationTypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Application] AS MJApplication_SourceApplicationID
  ON
    [u].[SourceApplicationID] = MJApplication_SourceApplicationID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgent] AS MJAIAgent_SourceAgentID
  ON
    [u].[SourceAgentID] = MJAIAgent_SourceAgentID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[ConversationDetail] AS MJConversationDetail_SourceConversationDetailID
  ON
    [u].[SourceConversationDetailID] = MJConversationDetail_SourceConversationDetailID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotifications] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotifications] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotifications] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserNotifications] TO [cdp_Integration], [cdp_Developer], [cdp_UI];

/* Base View Permissions SQL for MJ: User Notifications */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Notifications
-- Item: Permissions for vwUserNotifications
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotifications] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotifications] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserNotifications] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserNotifications] TO [cdp_Integration], [cdp_Developer], [cdp_UI];

/* spCreate SQL for MJ: User Notifications */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Notifications
-- Item: spCreateUserNotification
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR UserNotification
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateUserNotification]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateUserNotification];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateUserNotification]
    @ID uniqueidentifier = NULL,
    @UserID uniqueidentifier,
    @Title_Clear bit = 0,
    @Title nvarchar(255) = NULL,
    @Message_Clear bit = 0,
    @Message nvarchar(MAX) = NULL,
    @ResourceTypeID_Clear bit = 0,
    @ResourceTypeID uniqueidentifier = NULL,
    @ResourceConfiguration_Clear bit = 0,
    @ResourceConfiguration nvarchar(MAX) = NULL,
    @Unread bit = NULL,
    @ReadAt_Clear bit = 0,
    @ReadAt datetimeoffset = NULL,
    @ResourceRecordID_Clear bit = 0,
    @ResourceRecordID uniqueidentifier = NULL,
    @NotificationTypeID_Clear bit = 0,
    @NotificationTypeID uniqueidentifier = NULL,
    @Priority nvarchar(20) = NULL,
    @NeedsAction bit = NULL,
    @ActionCompletedAt_Clear bit = 0,
    @ActionCompletedAt datetimeoffset = NULL,
    @SourceApplicationID_Clear bit = 0,
    @SourceApplicationID uniqueidentifier = NULL,
    @SourceAgentID_Clear bit = 0,
    @SourceAgentID uniqueidentifier = NULL,
    @SourceConversationDetailID_Clear bit = 0,
    @SourceConversationDetailID uniqueidentifier = NULL,
    @SourceInboxMessageID_Clear bit = 0,
    @SourceInboxMessageID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[UserNotification]
            (
                [ID],
                [UserID],
                [Title],
                [Message],
                [ResourceTypeID],
                [ResourceConfiguration],
                [Unread],
                [ReadAt],
                [ResourceRecordID],
                [NotificationTypeID],
                [Priority],
                [NeedsAction],
                [ActionCompletedAt],
                [SourceApplicationID],
                [SourceAgentID],
                [SourceConversationDetailID],
                [SourceInboxMessageID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @UserID,
                CASE WHEN @Title_Clear = 1 THEN NULL ELSE ISNULL(@Title, NULL) END,
                CASE WHEN @Message_Clear = 1 THEN NULL ELSE ISNULL(@Message, NULL) END,
                CASE WHEN @ResourceTypeID_Clear = 1 THEN NULL ELSE ISNULL(@ResourceTypeID, NULL) END,
                CASE WHEN @ResourceConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@ResourceConfiguration, NULL) END,
                ISNULL(@Unread, 1),
                CASE WHEN @ReadAt_Clear = 1 THEN NULL ELSE ISNULL(@ReadAt, NULL) END,
                CASE WHEN @ResourceRecordID_Clear = 1 THEN NULL ELSE ISNULL(@ResourceRecordID, NULL) END,
                CASE WHEN @NotificationTypeID_Clear = 1 THEN NULL ELSE ISNULL(@NotificationTypeID, NULL) END,
                ISNULL(@Priority, 'Normal'),
                ISNULL(@NeedsAction, 0),
                CASE WHEN @ActionCompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@ActionCompletedAt, NULL) END,
                CASE WHEN @SourceApplicationID_Clear = 1 THEN NULL ELSE ISNULL(@SourceApplicationID, NULL) END,
                CASE WHEN @SourceAgentID_Clear = 1 THEN NULL ELSE ISNULL(@SourceAgentID, NULL) END,
                CASE WHEN @SourceConversationDetailID_Clear = 1 THEN NULL ELSE ISNULL(@SourceConversationDetailID, NULL) END,
                CASE WHEN @SourceInboxMessageID_Clear = 1 THEN NULL ELSE ISNULL(@SourceInboxMessageID, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[UserNotification]
            (
                [UserID],
                [Title],
                [Message],
                [ResourceTypeID],
                [ResourceConfiguration],
                [Unread],
                [ReadAt],
                [ResourceRecordID],
                [NotificationTypeID],
                [Priority],
                [NeedsAction],
                [ActionCompletedAt],
                [SourceApplicationID],
                [SourceAgentID],
                [SourceConversationDetailID],
                [SourceInboxMessageID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @UserID,
                CASE WHEN @Title_Clear = 1 THEN NULL ELSE ISNULL(@Title, NULL) END,
                CASE WHEN @Message_Clear = 1 THEN NULL ELSE ISNULL(@Message, NULL) END,
                CASE WHEN @ResourceTypeID_Clear = 1 THEN NULL ELSE ISNULL(@ResourceTypeID, NULL) END,
                CASE WHEN @ResourceConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@ResourceConfiguration, NULL) END,
                ISNULL(@Unread, 1),
                CASE WHEN @ReadAt_Clear = 1 THEN NULL ELSE ISNULL(@ReadAt, NULL) END,
                CASE WHEN @ResourceRecordID_Clear = 1 THEN NULL ELSE ISNULL(@ResourceRecordID, NULL) END,
                CASE WHEN @NotificationTypeID_Clear = 1 THEN NULL ELSE ISNULL(@NotificationTypeID, NULL) END,
                ISNULL(@Priority, 'Normal'),
                ISNULL(@NeedsAction, 0),
                CASE WHEN @ActionCompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@ActionCompletedAt, NULL) END,
                CASE WHEN @SourceApplicationID_Clear = 1 THEN NULL ELSE ISNULL(@SourceApplicationID, NULL) END,
                CASE WHEN @SourceAgentID_Clear = 1 THEN NULL ELSE ISNULL(@SourceAgentID, NULL) END,
                CASE WHEN @SourceConversationDetailID_Clear = 1 THEN NULL ELSE ISNULL(@SourceConversationDetailID, NULL) END,
                CASE WHEN @SourceInboxMessageID_Clear = 1 THEN NULL ELSE ISNULL(@SourceInboxMessageID, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwUserNotifications] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotification] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotification] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotification] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotification] TO [cdp_Integration], [cdp_Developer], [cdp_UI];

/* spCreate Permissions for MJ: User Notifications */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotification] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotification] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotification] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserNotification] TO [cdp_Integration], [cdp_Developer], [cdp_UI];

/* spUpdate SQL for MJ: User Notifications */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Notifications
-- Item: spUpdateUserNotification
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR UserNotification
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateUserNotification]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateUserNotification];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateUserNotification]
    @ID uniqueidentifier,
    @UserID uniqueidentifier = NULL,
    @Title_Clear bit = 0,
    @Title nvarchar(255) = NULL,
    @Message_Clear bit = 0,
    @Message nvarchar(MAX) = NULL,
    @ResourceTypeID_Clear bit = 0,
    @ResourceTypeID uniqueidentifier = NULL,
    @ResourceConfiguration_Clear bit = 0,
    @ResourceConfiguration nvarchar(MAX) = NULL,
    @Unread bit = NULL,
    @ReadAt_Clear bit = 0,
    @ReadAt datetimeoffset = NULL,
    @ResourceRecordID_Clear bit = 0,
    @ResourceRecordID uniqueidentifier = NULL,
    @NotificationTypeID_Clear bit = 0,
    @NotificationTypeID uniqueidentifier = NULL,
    @Priority nvarchar(20) = NULL,
    @NeedsAction bit = NULL,
    @ActionCompletedAt_Clear bit = 0,
    @ActionCompletedAt datetimeoffset = NULL,
    @SourceApplicationID_Clear bit = 0,
    @SourceApplicationID uniqueidentifier = NULL,
    @SourceAgentID_Clear bit = 0,
    @SourceAgentID uniqueidentifier = NULL,
    @SourceConversationDetailID_Clear bit = 0,
    @SourceConversationDetailID uniqueidentifier = NULL,
    @SourceInboxMessageID_Clear bit = 0,
    @SourceInboxMessageID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[UserNotification]
    SET
        [UserID] = ISNULL(@UserID, [UserID]),
        [Title] = CASE WHEN @Title_Clear = 1 THEN NULL ELSE ISNULL(@Title, [Title]) END,
        [Message] = CASE WHEN @Message_Clear = 1 THEN NULL ELSE ISNULL(@Message, [Message]) END,
        [ResourceTypeID] = CASE WHEN @ResourceTypeID_Clear = 1 THEN NULL ELSE ISNULL(@ResourceTypeID, [ResourceTypeID]) END,
        [ResourceConfiguration] = CASE WHEN @ResourceConfiguration_Clear = 1 THEN NULL ELSE ISNULL(@ResourceConfiguration, [ResourceConfiguration]) END,
        [Unread] = ISNULL(@Unread, [Unread]),
        [ReadAt] = CASE WHEN @ReadAt_Clear = 1 THEN NULL ELSE ISNULL(@ReadAt, [ReadAt]) END,
        [ResourceRecordID] = CASE WHEN @ResourceRecordID_Clear = 1 THEN NULL ELSE ISNULL(@ResourceRecordID, [ResourceRecordID]) END,
        [NotificationTypeID] = CASE WHEN @NotificationTypeID_Clear = 1 THEN NULL ELSE ISNULL(@NotificationTypeID, [NotificationTypeID]) END,
        [Priority] = ISNULL(@Priority, [Priority]),
        [NeedsAction] = ISNULL(@NeedsAction, [NeedsAction]),
        [ActionCompletedAt] = CASE WHEN @ActionCompletedAt_Clear = 1 THEN NULL ELSE ISNULL(@ActionCompletedAt, [ActionCompletedAt]) END,
        [SourceApplicationID] = CASE WHEN @SourceApplicationID_Clear = 1 THEN NULL ELSE ISNULL(@SourceApplicationID, [SourceApplicationID]) END,
        [SourceAgentID] = CASE WHEN @SourceAgentID_Clear = 1 THEN NULL ELSE ISNULL(@SourceAgentID, [SourceAgentID]) END,
        [SourceConversationDetailID] = CASE WHEN @SourceConversationDetailID_Clear = 1 THEN NULL ELSE ISNULL(@SourceConversationDetailID, [SourceConversationDetailID]) END,
        [SourceInboxMessageID] = CASE WHEN @SourceInboxMessageID_Clear = 1 THEN NULL ELSE ISNULL(@SourceInboxMessageID, [SourceInboxMessageID]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [${flyway:defaultSchema}].[UserNotification] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT [ID], [__mj_CreatedAt], [__mj_UpdatedAt] FROM [${flyway:defaultSchema}].[UserNotification] WHERE [ID] = @ID
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotification] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotification] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotification] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotification] TO [cdp_Integration], [cdp_Developer], [cdp_UI]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the UserNotification table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateUserNotification]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateUserNotification];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateUserNotification
ON [${flyway:defaultSchema}].[UserNotification]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[UserNotification]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[UserNotification] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: User Notifications */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotification] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotification] FROM [cdp_Integration]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotification] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserNotification] TO [cdp_Integration], [cdp_Developer], [cdp_UI];

/* spDelete SQL for MJ: User Notifications */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Notifications
-- Item: spDeleteUserNotification
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR UserNotification
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteUserNotification]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteUserNotification];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteUserNotification]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[UserNotification]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

/* spDelete Permissions for MJ: User Notifications */;

/* SQL text to insert 4 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b053d95a-aec1-420d-8ddb-e32975b4d236' OR (EntityID = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'SourceApplication')) BEGIN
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
            'b053d95a-aec1-420d-8ddb-e32975b4d236',
            '14248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: User Notifications
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6'),
            'SourceApplication',
            'Source Application',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '292ed9b9-d9e1-4a23-8a53-b86158230388' OR (EntityID = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'SourceAgent')) BEGIN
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
            '292ed9b9-d9e1-4a23-8a53-b86158230388',
            '14248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: User Notifications
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6'),
            'SourceAgent',
            'Source Agent',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9d8dc6a1-24b6-4a42-b12a-d6159c1ec6f9' OR (EntityID = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND Name = 'SourceConversationDetail')) BEGIN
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
            '9d8dc6a1-24b6-4a42-b12a-d6159c1ec6f9',
            '14248F34-2837-EF11-86D4-6045BDEE16E6', -- Entity: MJ: User Notifications
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6'),
            'SourceConversationDetail',
            'Source Conversation Detail',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '393c46cb-b00a-416d-b52d-dc92f302b24a' OR (EntityID = '7AA13345-ACE3-403F-8F5A-CB742AB1C631' AND Name = 'BrandKit')) BEGIN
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
            '393c46cb-b00a-416d-b52d-dc92f302b24a',
            '7AA13345-ACE3-403F-8F5A-CB742AB1C631', -- Entity: MJ: User Notification Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '7AA13345-ACE3-403F-8F5A-CB742AB1C631'),
            'BrandKit',
            'Brand Kit',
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

INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '6d87fae0-4704-4b36-8adc-566487cd3532', '14248F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_UserNotification_User_CreatedAt', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_UserNotification_User_CreatedAt');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c152d90a-4404-4162-856a-90f79e691f7b', ei.[ID], '554F17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_UserNotification_User_CreatedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0ac5bf8b-7ffd-49d3-b3a8-331b3e41fdb9', ei.[ID], '6D5817F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 2, 'Key', 'DESC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_UserNotification_User_CreatedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ef1db3ae-f723-44a5-a888-a943d5d0d735', ei.[ID], '544F17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 3, 'Key', 'DESC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_UserNotification_User_CreatedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '405a41d9-ad85-4752-ae8d-2fe181df013d', '14248F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_UserNotification_User_Unread_NeedsAction', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_UserNotification_User_Unread_NeedsAction');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8b85b2b9-f420-4cd2-9280-1d46de03765b', ei.[ID], '554F17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_UserNotification_User_Unread_NeedsAction' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1828b2e2-9969-4fc3-bc7d-c1a8b271fc35', ei.[ID], '0E54570F-9CFB-43A1-9ACC-22332FEAE7B2', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_UserNotification_User_Unread_NeedsAction' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f41c2ba3-3584-43b3-952e-a47f7db463d4', ei.[ID], 'EB62CF19-AC0D-4D06-8392-1BC84434C0B2', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_UserNotification_User_Unread_NeedsAction' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4a9a82e6-d377-4799-bfe2-a057eeaffaee', ei.[ID], '5B4F17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_UserNotification_User_Unread_NeedsAction' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '66becf47-bf2e-4361-a7b3-806518e47627', '14248F34-2837-EF11-86D4-6045BDEE16E6', 'IX_UserNotification_UserID_Unread_CreatedAt', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IX_UserNotification_UserID_Unread_CreatedAt');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '68730b72-1266-43e1-924b-ae8573f7bc8c', ei.[ID], '554F17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IX_UserNotification_UserID_Unread_CreatedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '529d1698-91c8-4f81-b9b5-a879382e2973', ei.[ID], '5B4F17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IX_UserNotification_UserID_Unread_CreatedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7d584dfd-e1f2-416a-a604-6a7826d89e10', ei.[ID], '6D5817F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 3, 'Key', 'DESC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IX_UserNotification_UserID_Unread_CreatedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3c50ef02-2e89-41cd-bd75-0afddb953e20', ei.[ID], '564F17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 4, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IX_UserNotification_UserID_Unread_CreatedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7b6307b2-40b0-4449-be72-62796123e8c2', ei.[ID], '584F17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 5, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IX_UserNotification_UserID_Unread_CreatedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 5);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'dbfd0873-9101-404a-a422-721e06e0abce', ei.[ID], '594F17F0-6F36-EF11-86D4-6045BDEE16E6', NULL, 6, 'Include', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IX_UserNotification_UserID_Unread_CreatedAt' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 6);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'c3a16a47-db7b-48f8-b6ea-771c1695c5e6', '14248F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_AUTO_MJ_FKEY_UserNotification_SourceAgentID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_UserNotification_SourceAgentID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6b33f284-8126-43cb-967a-53b1e2cfd4b1', ei.[ID], 'AD43EFFE-C428-43A2-B099-367079376F58', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_UserNotification_SourceAgentID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'c5973b60-b1ed-41a1-b6be-044997b19bc6', '14248F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_AUTO_MJ_FKEY_UserNotification_SourceApplicationID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_UserNotification_SourceApplicationID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0a200a63-28df-42b0-a7b2-46c585a61f13', ei.[ID], 'EA43716E-A3C6-46F9-A16C-F4B7AD8D34B1', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_UserNotification_SourceApplicationID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'e4209655-ceb5-41fd-9958-93faa3ace3bf', '14248F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_AUTO_MJ_FKEY_UserNotification_SourceConversationDetailID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_UserNotification_SourceConversationDetailID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b51f3e1d-2c98-465c-b3d6-4aa7a86f4587', ei.[ID], '14D8DFD2-58A5-42A3-8B21-3E9106AC431D', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_UserNotification_SourceConversationDetailID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'c83a59fb-e37b-4bfa-9673-58b638e63bff', '14248F34-2837-EF11-86D4-6045BDEE16E6', 'IDX_AUTO_MJ_FKEY_UserNotification_SourceInboxMessageID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_UserNotification_SourceInboxMessageID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '418fde03-0502-4bff-a879-9dc2408e8935', ei.[ID], '7ABCF2E0-DE51-4AF3-9394-EBEDFEEDFA93', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '14248F34-2837-EF11-86D4-6045BDEE16E6' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_UserNotification_SourceInboxMessageID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '77dd8361-29f8-4394-a296-06231060db02', '7AA13345-ACE3-403F-8F5A-CB742AB1C631', 'IDX_AUTO_MJ_FKEY_UserNotificationType_BrandKitID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '7AA13345-ACE3-403F-8F5A-CB742AB1C631' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_UserNotificationType_BrandKitID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ad24c93c-2e5c-48ba-826e-abae2e369b9e', ei.[ID], '3BC0C559-9F00-4A67-992A-2DA0D3BFD9E8', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '7AA13345-ACE3-403F-8F5A-CB742AB1C631' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_UserNotificationType_BrandKitID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
