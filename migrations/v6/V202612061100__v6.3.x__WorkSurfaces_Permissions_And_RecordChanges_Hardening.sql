-- =============================================================================
-- Chief of Staff Work Surfaces Hardening (F7, F8 & R1):
-- Inline Owner-Only Permissions, RLS Filters, Record Changes Hygiene &
-- Enterprise Admin Opt-In Transparency / Sticky User Opt-Out
--
-- Amendment note for shipped Wave 9 migration
-- V202612050900__v6.3.x__WorkSurfaces_And_WorkActivity:
-- 1. Permissions & Record Changes (F7 & F8): V202612050900 created
--    WorkSurfaceType, UserWorkSurfacePreference, and WorkActivity with
--    CodeGen's default EntityPermission rows and TrackRecordChanges = 1,
--    relying on release-time metadata seed for owner-only permissions and
--    caching flags. This forward migration applies those controls inline so
--    any migrations-only database is hardened immediately.
-- 2. Sponsor Ruling R1 (Enterprise Admin Opt-In Amendment): V202612050900's
--    header described UserWorkSurfacePreference as strictly self-only. Per
--    locked Sponsor Ruling R1, organization administrators (User.Type = 'Owner')
--    ARE permitted to opt users into Work Surfaces during enterprise rollouts
--    (while IsEnabled = 0 remains the safe creation default), subject to five
--    non-negotiable invariants enforced by this migration and server code:
--      a) Visible notice to the user naming WHO enabled it and WHEN
--         (server-managed AdminOptedInByUserID + AdminOptedInAt).
--      b) Sticky user opt-out (server-managed UserOptedOutAt): once a user
--         switches a surface off, an administrator cannot switch it back on
--         over their choice (ERR_USER_OPTED_OUT_STICKY); only the user can.
--      c) Durable audit record (AuditLogType 'Work Surface Admin Opt-In')
--         written for every admin opt-in.
--      d) Direct messages stay strictly per-person only (R3), and admins
--         cannot weaken owner exclusions or widen existing channel lists.
--      e) Zero administrator read access to MJ: Work Activities on both
--         SQL Server and PostgreSQL.
--
-- Summary of changes in this migration:
-- 1. (R1) Add server-managed AdminOptedInByUserID, AdminOptedInAt, and
--    UserOptedOutAt columns to UserWorkSurfacePreference.
-- 2. (R1) Seed AuditLogType 'Work Surface Admin Opt-In' inline.
-- 3. (F7) Seed owner-only RowLevelSecurityFilter rows and lock down
--    EntityPermission rows inline for WorkSurfaceType,
--    UserWorkSurfacePreference, and WorkActivity.
--    Note on `OR [Name] =` guards in the hand-written idempotency blocks:
--    databases that ran prior CodeGen/metadata pushes may hold a row under
--    a different UUID for the same canonical unique Name, so matching by
--    ID OR Name prevents duplicate-key failures while remaining idempotent
--    on fresh installs.
-- 4. (F8) Set TrackRecordChanges = 0, AllowCaching = 0, and
--    TrustServerCacheCompletely = 0 on UserWorkSurfacePreference and
--    WorkActivity, and remove any pre-existing RecordChange rows (plus
--    referencing VersionLabelItem / RestoredFromID links).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. (R1) Add server-managed admin opt-in notice & sticky user opt-out columns
-- -----------------------------------------------------------------------------
ALTER TABLE [${flyway:defaultSchema}].[UserWorkSurfacePreference]
ADD [AdminOptedInByUserID] UNIQUEIDENTIFIER NULL
        CONSTRAINT [FK_UserWorkSurfacePreference_AdminOptedInByUser]
        REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    [AdminOptedInAt] DATETIMEOFFSET NULL,
    [UserOptedOutAt] DATETIMEOFFSET NULL;
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Server-managed FK to the organization administrator (User.Type = Owner) who enabled this work surface for the user during an enterprise rollout (R1); NULL when self-enabled or disabled.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserWorkSurfacePreference',
    @level2type = N'COLUMN', @level2name = N'AdminOptedInByUserID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Server-managed UTC timestamp when an organization administrator enabled this work surface for the user (R1); displayed in the user-facing notice.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserWorkSurfacePreference',
    @level2type = N'COLUMN', @level2name = N'AdminOptedInAt';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Server-managed UTC timestamp stamped when the owning user explicitly switches this work surface off (R1 sticky opt-out). While non-NULL, administrators cannot re-enable this surface; cleared only when the user re-enables it themselves.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'UserWorkSurfacePreference',
    @level2type = N'COLUMN', @level2name = N'UserOptedOutAt';
GO

-- -----------------------------------------------------------------------------
-- 2. (R1) Seed AuditLogType 'Work Surface Admin Opt-In' inline
-- -----------------------------------------------------------------------------
INSERT INTO [${flyway:defaultSchema}].[AuditLogType] ([ID], [Name], [Description])
SELECT
    'C4100003-8A2B-4E91-9D31-000000000001',
    N'Work Surface Admin Opt-In',
    N'Logged when an organization administrator (Owner) enables a Work Surface for another user during enterprise rollout (R1). Details JSON captures adminUserId, targetUserId, workSurfaceTypeId, preferenceId, and optedInAt.'
WHERE NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].[AuditLogType]
    WHERE [ID] = 'C4100003-8A2B-4E91-9D31-000000000001' OR [Name] = N'Work Surface Admin Opt-In'
);
GO

-- -----------------------------------------------------------------------------
-- 3. (F7) Seed owner-only RowLevelSecurityFilter rows inline
-- -----------------------------------------------------------------------------
INSERT INTO [${flyway:defaultSchema}].[RowLevelSecurityFilter] ([ID], [Name], [Description], [FilterText], [PlatformVariants])
SELECT
    'A2E5F3D9-4B78-4F62-9C83-7F5D2B0A8142',
    N'UI: User Work Surface Preferences - Owner Rows',
    N'Restricts UserWorkSurfacePreference rows strictly to the owning user.',
    N'[UserID] = ''{{UserID}}''',
    N'{"FilterText":{"postgresql":"\"UserID\" = ''{{UserID}}''"},"_meta":{"translatedBy":"generator","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE [ID] = 'A2E5F3D9-4B78-4F62-9C83-7F5D2B0A8142' OR [Name] = N'UI: User Work Surface Preferences - Owner Rows'
);

INSERT INTO [${flyway:defaultSchema}].[RowLevelSecurityFilter] ([ID], [Name], [Description], [FilterText], [PlatformVariants])
SELECT
    'B3F604EA-5C89-4073-AD94-806E3C1B9253',
    N'UI: Work Activities - Owner Rows',
    N'Restricts WorkActivity rows strictly to the owning user with zero administrator read path.',
    N'[OwnerUserID] = ''{{UserID}}''',
    N'{"FilterText":{"postgresql":"\"OwnerUserID\" = ''{{UserID}}''"},"_meta":{"translatedBy":"generator","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE [ID] = 'B3F604EA-5C89-4073-AD94-806E3C1B9253' OR [Name] = N'UI: Work Activities - Owner Rows'
);
GO

-- -----------------------------------------------------------------------------
-- 2. (F7) Lock down EntityPermission rows inline for all three entities
-- -----------------------------------------------------------------------------

-- MJ: Work Surface Types (D51BB773-621F-4C0B-A945-0B284F9D2055)
UPDATE [${flyway:defaultSchema}].[EntityPermission]
SET [CanRead] = 1, [CanCreate] = 0, [CanUpdate] = 0, [CanDelete] = 0
WHERE [EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055'
  AND [Type] = N'Allow'
  AND [RoleID] IN (SELECT [ID] FROM [${flyway:defaultSchema}].[Role] WHERE [Name] IN (N'UI', N'Integration'));

UPDATE [${flyway:defaultSchema}].[EntityPermission]
SET [CanRead] = 1, [CanCreate] = 1, [CanUpdate] = 1, [CanDelete] = 0
WHERE [EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055'
  AND [Type] = N'Allow'
  AND [RoleID] IN (SELECT [ID] FROM [${flyway:defaultSchema}].[Role] WHERE [Name] = N'Developer');

-- MJ: User Work Surface Preferences (FE0748AD-CE46-4B79-AAAC-BD39B752F581)
UPDATE [${flyway:defaultSchema}].[EntityPermission]
SET [CanRead] = 1,
    [CanCreate] = 1,
    [CanUpdate] = 1,
    [CanDelete] = 1,
    [ReadRLSFilterID] = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter] WHERE [ID] = 'A2E5F3D9-4B78-4F62-9C83-7F5D2B0A8142' OR [Name] = N'UI: User Work Surface Preferences - Owner Rows'),
    [CreateRLSFilterID] = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter] WHERE [ID] = 'A2E5F3D9-4B78-4F62-9C83-7F5D2B0A8142' OR [Name] = N'UI: User Work Surface Preferences - Owner Rows'),
    [UpdateRLSFilterID] = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter] WHERE [ID] = 'A2E5F3D9-4B78-4F62-9C83-7F5D2B0A8142' OR [Name] = N'UI: User Work Surface Preferences - Owner Rows'),
    [DeleteRLSFilterID] = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter] WHERE [ID] = 'A2E5F3D9-4B78-4F62-9C83-7F5D2B0A8142' OR [Name] = N'UI: User Work Surface Preferences - Owner Rows')
WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'
  AND [Type] = N'Allow'
  AND [RoleID] IN (SELECT [ID] FROM [${flyway:defaultSchema}].[Role] WHERE [Name] = N'UI');

UPDATE [${flyway:defaultSchema}].[EntityPermission]
SET [CanRead] = 0,
    [CanCreate] = 0,
    [CanUpdate] = 0,
    [CanDelete] = 0,
    [ReadRLSFilterID] = NULL,
    [CreateRLSFilterID] = NULL,
    [UpdateRLSFilterID] = NULL,
    [DeleteRLSFilterID] = NULL
WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'
  AND [Type] = N'Allow'
  AND [RoleID] IN (SELECT [ID] FROM [${flyway:defaultSchema}].[Role] WHERE [Name] IN (N'Developer', N'Integration'));

-- MJ: Work Activities (C3438C1A-E6C6-44D2-8B6B-C121681388A2)
UPDATE [${flyway:defaultSchema}].[EntityPermission]
SET [CanRead] = 1,
    [CanCreate] = 0,
    [CanUpdate] = 1,
    [CanDelete] = 1,
    [ReadRLSFilterID] = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter] WHERE [ID] = 'B3F604EA-5C89-4073-AD94-806E3C1B9253' OR [Name] = N'UI: Work Activities - Owner Rows'),
    [CreateRLSFilterID] = NULL,
    [UpdateRLSFilterID] = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter] WHERE [ID] = 'B3F604EA-5C89-4073-AD94-806E3C1B9253' OR [Name] = N'UI: Work Activities - Owner Rows'),
    [DeleteRLSFilterID] = (SELECT TOP 1 [ID] FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter] WHERE [ID] = 'B3F604EA-5C89-4073-AD94-806E3C1B9253' OR [Name] = N'UI: Work Activities - Owner Rows')
WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'
  AND [Type] = N'Allow'
  AND [RoleID] IN (SELECT [ID] FROM [${flyway:defaultSchema}].[Role] WHERE [Name] = N'UI');

UPDATE [${flyway:defaultSchema}].[EntityPermission]
SET [CanRead] = 0,
    [CanCreate] = 0,
    [CanUpdate] = 0,
    [CanDelete] = 0,
    [ReadRLSFilterID] = NULL,
    [CreateRLSFilterID] = NULL,
    [UpdateRLSFilterID] = NULL,
    [DeleteRLSFilterID] = NULL
WHERE [EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2'
  AND [Type] = N'Allow'
  AND [RoleID] IN (SELECT [ID] FROM [${flyway:defaultSchema}].[Role] WHERE [Name] IN (N'Developer', N'Integration'));

-- Ensure System role has full CRUD on all three entities
INSERT INTO [${flyway:defaultSchema}].[EntityPermission] ([ID], [EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete])
SELECT 'C4100002-8A2B-4E91-9D31-000000000001', 'D51BB773-621F-4C0B-A945-0B284F9D2055', r.[ID], N'Allow', 1, 1, 1, 1
FROM [${flyway:defaultSchema}].[Role] r
WHERE r.[Name] = N'System'
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = 'D51BB773-621F-4C0B-A945-0B284F9D2055' AND ep.[RoleID] = r.[ID] AND ep.[Type] = N'Allow'
  );

INSERT INTO [${flyway:defaultSchema}].[EntityPermission] ([ID], [EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete])
SELECT 'C4100002-8A2B-4E91-9D31-000000000002', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581', r.[ID], N'Allow', 1, 1, 1, 1
FROM [${flyway:defaultSchema}].[Role] r
WHERE r.[Name] = N'System'
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND ep.[RoleID] = r.[ID] AND ep.[Type] = N'Allow'
  );

INSERT INTO [${flyway:defaultSchema}].[EntityPermission] ([ID], [EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete])
SELECT 'C4100002-8A2B-4E91-9D31-000000000003', 'C3438C1A-E6C6-44D2-8B6B-C121681388A2', r.[ID], N'Allow', 1, 1, 1, 1
FROM [${flyway:defaultSchema}].[Role] r
WHERE r.[Name] = N'System'
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = 'C3438C1A-E6C6-44D2-8B6B-C121681388A2' AND ep.[RoleID] = r.[ID] AND ep.[Type] = N'Allow'
  );
GO

-- -----------------------------------------------------------------------------
-- 4. (F8) Disable Record Changes & server caching and purge pre-existing rows
-- -----------------------------------------------------------------------------
UPDATE [${flyway:defaultSchema}].[Entity]
SET [TrackRecordChanges] = 0,
    [AllowCaching] = 0,
    [TrustServerCacheCompletely] = 0
WHERE [ID] IN (
    'FE0748AD-CE46-4B79-AAAC-BD39B752F581',
    'C3438C1A-E6C6-44D2-8B6B-C121681388A2'
);

DELETE FROM [${flyway:defaultSchema}].[VersionLabelItem]
WHERE [RecordChangeID] IN (
    SELECT [ID] FROM [${flyway:defaultSchema}].[RecordChange]
    WHERE [EntityID] IN (
        'FE0748AD-CE46-4B79-AAAC-BD39B752F581',
        'C3438C1A-E6C6-44D2-8B6B-C121681388A2'
    )
);

UPDATE [${flyway:defaultSchema}].[RecordChange]
SET [RestoredFromID] = NULL
WHERE [RestoredFromID] IN (
    SELECT [ID] FROM [${flyway:defaultSchema}].[RecordChange]
    WHERE [EntityID] IN (
        'FE0748AD-CE46-4B79-AAAC-BD39B752F581',
        'C3438C1A-E6C6-44D2-8B6B-C121681388A2'
    )
);

DELETE FROM [${flyway:defaultSchema}].[RecordChange]
WHERE [EntityID] IN (
    'FE0748AD-CE46-4B79-AAAC-BD39B752F581',
    'C3438C1A-E6C6-44D2-8B6B-C121681388A2'
);
GO



















































-- =============================================================================
-- This was generated by the MemberJunction CodeGen tool.
-- =============================================================================

/* SQL text to insert 3 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '775f371f-1761-4b73-86d3-31fab2f4219c' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'AdminOptedInByUserID')) BEGIN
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
            '775f371f-1761-4b73-86d3-31fab2f4219c',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'AdminOptedInByUserID',
            'Admin Opted In By User ID',
            'Server-managed FK to the organization administrator (User.Type = Owner) who enabled this work surface for the user during an enterprise rollout (R1); NULL when self-enabled or disabled.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '092daccc-be42-4ab1-8d04-926f18aadea6' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'AdminOptedInAt')) BEGIN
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
            '092daccc-be42-4ab1-8d04-926f18aadea6',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'AdminOptedInAt',
            'Admin Opted In At',
            'Server-managed UTC timestamp when an organization administrator enabled this work surface for the user (R1); displayed in the user-facing notice.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd03bb883-50ed-49c7-96f2-79d75a322f8c' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'UserOptedOutAt')) BEGIN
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
            'd03bb883-50ed-49c7-96f2-79d75a322f8c',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'UserOptedOutAt',
            'User Opted Out At',
            'Server-managed UTC timestamp stamped when the owning user explicitly switches this work surface off (R1 sticky opt-out). While non-NULL, administrators cannot re-enable this surface; cleared only when the user re-enables it themselves.',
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


/* Create Entity Relationship: MJ: Users -> MJ: User Work Surface Preferences (One To Many via AdminOptedInByUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '0d75cd0f-f684-4d77-8899-6a91e03acbe1' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND [RelatedEntityJoinField] = 'AdminOptedInByUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('0d75cd0f-f684-4d77-8899-6a91e03acbe1', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'AdminOptedInByUserID', 'One To Many', 1, 1, 165, GETUTCDATE(), GETUTCDATE())
   END;

/* SQL text to update entity field related entity name field map for entity field ID 775F371F-1761-4B73-86D3-31FAB2F4219C */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='775F371F-1761-4B73-86D3-31FAB2F4219C', @RelatedEntityNameFieldMap='AdminOptedInByUser';

/* Index for Foreign Keys for UserWorkSurfacePreference */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Work Surface Preferences
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key UserID in table UserWorkSurfacePreference
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserWorkSurfacePreference]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserWorkSurfacePreference]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_UserID ON [${flyway:defaultSchema}].[UserWorkSurfacePreference] ([UserID]);

-- Index for foreign key WorkSurfaceTypeID in table UserWorkSurfacePreference
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_WorkSurfaceTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserWorkSurfacePreference]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserWorkSurfacePreference]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'WorkSurfaceTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_WorkSurfaceTypeID ON [${flyway:defaultSchema}].[UserWorkSurfacePreference] ([WorkSurfaceTypeID]);

-- Index for foreign key UserConnectedAccountID in table UserWorkSurfacePreference
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_UserConnectedAccountID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserWorkSurfacePreference]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserWorkSurfacePreference]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'UserConnectedAccountID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_UserConnectedAccountID ON [${flyway:defaultSchema}].[UserWorkSurfacePreference] ([UserConnectedAccountID]);

-- Index for foreign key SubscriptionID in table UserWorkSurfacePreference
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_SubscriptionID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserWorkSurfacePreference]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserWorkSurfacePreference]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SubscriptionID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_SubscriptionID ON [${flyway:defaultSchema}].[UserWorkSurfacePreference] ([SubscriptionID]);

-- Index for foreign key AdminOptedInByUserID in table UserWorkSurfacePreference
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_AdminOptedInByUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserWorkSurfacePreference]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[UserWorkSurfacePreference]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AdminOptedInByUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_AdminOptedInByUserID ON [${flyway:defaultSchema}].[UserWorkSurfacePreference] ([AdminOptedInByUserID]);

/* Base View SQL for MJ: User Work Surface Preferences */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Work Surface Preferences
-- Item: vwUserWorkSurfacePreferences
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: User Work Surface Preferences
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  UserWorkSurfacePreference
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwUserWorkSurfacePreferences]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences]
AS
SELECT
    u.*,
    MJUser_UserID.[Name] AS [User],
    MJWorkSurfaceType_WorkSurfaceTypeID.[Name] AS [WorkSurfaceType],
    MJUser_AdminOptedInByUserID.[Name] AS [AdminOptedInByUser]
FROM
    [${flyway:defaultSchema}].[UserWorkSurfacePreference] AS u
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [u].[UserID] = MJUser_UserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[WorkSurfaceType] AS MJWorkSurfaceType_WorkSurfaceTypeID
  ON
    [u].[WorkSurfaceTypeID] = MJWorkSurfaceType_WorkSurfaceTypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_AdminOptedInByUserID
  ON
    [u].[AdminOptedInByUserID] = MJUser_AdminOptedInByUserID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: User Work Surface Preferences */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Work Surface Preferences
-- Item: Permissions for vwUserWorkSurfacePreferences
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: User Work Surface Preferences */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Work Surface Preferences
-- Item: spCreateUserWorkSurfacePreference
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR UserWorkSurfacePreference
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference]
    @ID uniqueidentifier = NULL,
    @UserID uniqueidentifier,
    @WorkSurfaceTypeID uniqueidentifier,
    @UserConnectedAccountID_Clear bit = 0,
    @UserConnectedAccountID uniqueidentifier = NULL,
    @IsEnabled bit = NULL,
    @IncludeDirectMessages bit = NULL,
    @SelectedChannelsJSON_Clear bit = 0,
    @SelectedChannelsJSON nvarchar(MAX) = NULL,
    @ExclusionsJSON_Clear bit = 0,
    @ExclusionsJSON nvarchar(MAX) = NULL,
    @DailyCostCapUSD decimal(10, 4) = NULL,
    @DailySpendUSD decimal(10, 4) = NULL,
    @DailySpendDate_Clear bit = 0,
    @DailySpendDate date = NULL,
    @SyncCursor_Clear bit = 0,
    @SyncCursor nvarchar(1000) = NULL,
    @SubscriptionID_Clear bit = 0,
    @SubscriptionID uniqueidentifier = NULL,
    @LastSyncedAt_Clear bit = 0,
    @LastSyncedAt datetimeoffset = NULL,
    @LastError_Clear bit = 0,
    @LastError nvarchar(MAX) = NULL,
    @AdminOptedInByUserID_Clear bit = 0,
    @AdminOptedInByUserID uniqueidentifier = NULL,
    @AdminOptedInAt_Clear bit = 0,
    @AdminOptedInAt datetimeoffset = NULL,
    @UserOptedOutAt_Clear bit = 0,
    @UserOptedOutAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[UserWorkSurfacePreference]
            (
                [ID],
                [UserID],
                [WorkSurfaceTypeID],
                [UserConnectedAccountID],
                [IsEnabled],
                [IncludeDirectMessages],
                [SelectedChannelsJSON],
                [ExclusionsJSON],
                [DailyCostCapUSD],
                [DailySpendUSD],
                [DailySpendDate],
                [SyncCursor],
                [SubscriptionID],
                [LastSyncedAt],
                [LastError],
                [AdminOptedInByUserID],
                [AdminOptedInAt],
                [UserOptedOutAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @UserID,
                @WorkSurfaceTypeID,
                CASE WHEN @UserConnectedAccountID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountID, NULL) END,
                ISNULL(@IsEnabled, 0),
                ISNULL(@IncludeDirectMessages, 0),
                CASE WHEN @SelectedChannelsJSON_Clear = 1 THEN NULL ELSE ISNULL(@SelectedChannelsJSON, NULL) END,
                CASE WHEN @ExclusionsJSON_Clear = 1 THEN NULL ELSE ISNULL(@ExclusionsJSON, NULL) END,
                ISNULL(@DailyCostCapUSD, 1.0000),
                ISNULL(@DailySpendUSD, 0.0000),
                CASE WHEN @DailySpendDate_Clear = 1 THEN NULL ELSE ISNULL(@DailySpendDate, NULL) END,
                CASE WHEN @SyncCursor_Clear = 1 THEN NULL ELSE ISNULL(@SyncCursor, NULL) END,
                CASE WHEN @SubscriptionID_Clear = 1 THEN NULL ELSE ISNULL(@SubscriptionID, NULL) END,
                CASE WHEN @LastSyncedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastSyncedAt, NULL) END,
                CASE WHEN @LastError_Clear = 1 THEN NULL ELSE ISNULL(@LastError, NULL) END,
                CASE WHEN @AdminOptedInByUserID_Clear = 1 THEN NULL ELSE ISNULL(@AdminOptedInByUserID, NULL) END,
                CASE WHEN @AdminOptedInAt_Clear = 1 THEN NULL ELSE ISNULL(@AdminOptedInAt, NULL) END,
                CASE WHEN @UserOptedOutAt_Clear = 1 THEN NULL ELSE ISNULL(@UserOptedOutAt, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[UserWorkSurfacePreference]
            (
                [UserID],
                [WorkSurfaceTypeID],
                [UserConnectedAccountID],
                [IsEnabled],
                [IncludeDirectMessages],
                [SelectedChannelsJSON],
                [ExclusionsJSON],
                [DailyCostCapUSD],
                [DailySpendUSD],
                [DailySpendDate],
                [SyncCursor],
                [SubscriptionID],
                [LastSyncedAt],
                [LastError],
                [AdminOptedInByUserID],
                [AdminOptedInAt],
                [UserOptedOutAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @UserID,
                @WorkSurfaceTypeID,
                CASE WHEN @UserConnectedAccountID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountID, NULL) END,
                ISNULL(@IsEnabled, 0),
                ISNULL(@IncludeDirectMessages, 0),
                CASE WHEN @SelectedChannelsJSON_Clear = 1 THEN NULL ELSE ISNULL(@SelectedChannelsJSON, NULL) END,
                CASE WHEN @ExclusionsJSON_Clear = 1 THEN NULL ELSE ISNULL(@ExclusionsJSON, NULL) END,
                ISNULL(@DailyCostCapUSD, 1.0000),
                ISNULL(@DailySpendUSD, 0.0000),
                CASE WHEN @DailySpendDate_Clear = 1 THEN NULL ELSE ISNULL(@DailySpendDate, NULL) END,
                CASE WHEN @SyncCursor_Clear = 1 THEN NULL ELSE ISNULL(@SyncCursor, NULL) END,
                CASE WHEN @SubscriptionID_Clear = 1 THEN NULL ELSE ISNULL(@SubscriptionID, NULL) END,
                CASE WHEN @LastSyncedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastSyncedAt, NULL) END,
                CASE WHEN @LastError_Clear = 1 THEN NULL ELSE ISNULL(@LastError, NULL) END,
                CASE WHEN @AdminOptedInByUserID_Clear = 1 THEN NULL ELSE ISNULL(@AdminOptedInByUserID, NULL) END,
                CASE WHEN @AdminOptedInAt_Clear = 1 THEN NULL ELSE ISNULL(@AdminOptedInAt, NULL) END,
                CASE WHEN @UserOptedOutAt_Clear = 1 THEN NULL ELSE ISNULL(@UserOptedOutAt, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    SELECT * FROM [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] WHERE [ID] = (SELECT [ID] FROM @InsertedRow)
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference] TO [cdp_UI];

/* spCreate Permissions for MJ: User Work Surface Preferences */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateUserWorkSurfacePreference] TO [cdp_UI];

/* spUpdate SQL for MJ: User Work Surface Preferences */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Work Surface Preferences
-- Item: spUpdateUserWorkSurfacePreference
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR UserWorkSurfacePreference
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference]
    @ID uniqueidentifier,
    @UserID uniqueidentifier = NULL,
    @WorkSurfaceTypeID uniqueidentifier = NULL,
    @UserConnectedAccountID_Clear bit = 0,
    @UserConnectedAccountID uniqueidentifier = NULL,
    @IsEnabled bit = NULL,
    @IncludeDirectMessages bit = NULL,
    @SelectedChannelsJSON_Clear bit = 0,
    @SelectedChannelsJSON nvarchar(MAX) = NULL,
    @ExclusionsJSON_Clear bit = 0,
    @ExclusionsJSON nvarchar(MAX) = NULL,
    @DailyCostCapUSD decimal(10, 4) = NULL,
    @DailySpendUSD decimal(10, 4) = NULL,
    @DailySpendDate_Clear bit = 0,
    @DailySpendDate date = NULL,
    @SyncCursor_Clear bit = 0,
    @SyncCursor nvarchar(1000) = NULL,
    @SubscriptionID_Clear bit = 0,
    @SubscriptionID uniqueidentifier = NULL,
    @LastSyncedAt_Clear bit = 0,
    @LastSyncedAt datetimeoffset = NULL,
    @LastError_Clear bit = 0,
    @LastError nvarchar(MAX) = NULL,
    @AdminOptedInByUserID_Clear bit = 0,
    @AdminOptedInByUserID uniqueidentifier = NULL,
    @AdminOptedInAt_Clear bit = 0,
    @AdminOptedInAt datetimeoffset = NULL,
    @UserOptedOutAt_Clear bit = 0,
    @UserOptedOutAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[UserWorkSurfacePreference]
    SET
        [UserID] = ISNULL(@UserID, [UserID]),
        [WorkSurfaceTypeID] = ISNULL(@WorkSurfaceTypeID, [WorkSurfaceTypeID]),
        [UserConnectedAccountID] = CASE WHEN @UserConnectedAccountID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountID, [UserConnectedAccountID]) END,
        [IsEnabled] = ISNULL(@IsEnabled, [IsEnabled]),
        [IncludeDirectMessages] = ISNULL(@IncludeDirectMessages, [IncludeDirectMessages]),
        [SelectedChannelsJSON] = CASE WHEN @SelectedChannelsJSON_Clear = 1 THEN NULL ELSE ISNULL(@SelectedChannelsJSON, [SelectedChannelsJSON]) END,
        [ExclusionsJSON] = CASE WHEN @ExclusionsJSON_Clear = 1 THEN NULL ELSE ISNULL(@ExclusionsJSON, [ExclusionsJSON]) END,
        [DailyCostCapUSD] = ISNULL(@DailyCostCapUSD, [DailyCostCapUSD]),
        [DailySpendUSD] = ISNULL(@DailySpendUSD, [DailySpendUSD]),
        [DailySpendDate] = CASE WHEN @DailySpendDate_Clear = 1 THEN NULL ELSE ISNULL(@DailySpendDate, [DailySpendDate]) END,
        [SyncCursor] = CASE WHEN @SyncCursor_Clear = 1 THEN NULL ELSE ISNULL(@SyncCursor, [SyncCursor]) END,
        [SubscriptionID] = CASE WHEN @SubscriptionID_Clear = 1 THEN NULL ELSE ISNULL(@SubscriptionID, [SubscriptionID]) END,
        [LastSyncedAt] = CASE WHEN @LastSyncedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastSyncedAt, [LastSyncedAt]) END,
        [LastError] = CASE WHEN @LastError_Clear = 1 THEN NULL ELSE ISNULL(@LastError, [LastError]) END,
        [AdminOptedInByUserID] = CASE WHEN @AdminOptedInByUserID_Clear = 1 THEN NULL ELSE ISNULL(@AdminOptedInByUserID, [AdminOptedInByUserID]) END,
        [AdminOptedInAt] = CASE WHEN @AdminOptedInAt_Clear = 1 THEN NULL ELSE ISNULL(@AdminOptedInAt, [AdminOptedInAt]) END,
        [UserOptedOutAt] = CASE WHEN @UserOptedOutAt_Clear = 1 THEN NULL ELSE ISNULL(@UserOptedOutAt, [UserOptedOutAt]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwUserWorkSurfacePreferences]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference] TO [cdp_UI]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the UserWorkSurfacePreference table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateUserWorkSurfacePreference]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateUserWorkSurfacePreference];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateUserWorkSurfacePreference
ON [${flyway:defaultSchema}].[UserWorkSurfacePreference]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[UserWorkSurfacePreference]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[UserWorkSurfacePreference] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: User Work Surface Preferences */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateUserWorkSurfacePreference] TO [cdp_UI];

/* spDelete SQL for MJ: User Work Surface Preferences */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: User Work Surface Preferences
-- Item: spDeleteUserWorkSurfacePreference
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR UserWorkSurfacePreference
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[UserWorkSurfacePreference]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference] TO [cdp_UI];

/* spDelete Permissions for MJ: User Work Surface Preferences */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference] FROM [cdp_UI]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteUserWorkSurfacePreference] TO [cdp_UI];

/* SQL text to insert 1 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2eb1a6fc-8b08-429d-b8a9-db451c920501' OR (EntityID = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND Name = 'AdminOptedInByUser')) BEGIN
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
            '2eb1a6fc-8b08-429d-b8a9-db451c920501',
            'FE0748AD-CE46-4B79-AAAC-BD39B752F581', -- Entity: MJ: User Work Surface Preferences
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581'),
            'AdminOptedInByUser',
            'Admin Opted In By User',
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
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'f0900e34-1497-43ef-8de6-55e9dfaf4401', 'FE0748AD-CE46-4B79-AAAC-BD39B752F581', 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_AdminOptedInByUserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_AdminOptedInByUserID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3d8b349c-8c22-4125-8398-3ccb5ec86056', ei.[ID], '775F371F-1761-4B73-86D3-31FAB2F4219C', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FE0748AD-CE46-4B79-AAAC-BD39B752F581' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_UserWorkSurfacePreference_AdminOptedInByUserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

