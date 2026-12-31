-- =============================================================================
-- Remote Operation Governance Metadata & Sync-Exempt Operator Override Columns
-- =============================================================================
-- Adds governance policy and operator override columns to [${flyway:defaultSchema}].[RemoteOperation]:
--   - ExposureTier                      : 'Internal' | 'AuthenticatedExternal' | 'PublicAnonymous' (default 'Internal')
--   - ApplicationID                     : optional FK to Application for application-level governance
--   - AuthorizationID                   : optional FK to Authorization for central AuthorizationEvaluator checks
--   - AllowedPrincipalClasses           : optional comma-delimited allowlist (e.g. 'UserJWT,APIKey,MagicLink,PublicAnonymous')
--   - SideEffectClass                   : 'Read' | 'Write' | 'Admin' (default 'Write')
--   - MaxCallsPerMinute                 : optional per-principal sliding-window rate limit ceiling
--   - MaxInputBytes                     : optional serialized payload byte ceiling
--   - DefaultAuditLevel                 : 'None' | 'Errors' | 'Always' (default 'Errors')
--   - OperatorExposureOverride          : sync-exempt operator exposure ceiling demotion
--   - OperatorIsInvokableOverride       : sync-exempt operator emergency kill-switch (0 = disabled)
--   - OperatorMaxCallsPerMinuteOverride : sync-exempt operator rate-limit ceiling override
-- =============================================================================

ALTER TABLE [${flyway:defaultSchema}].[RemoteOperation]
ADD [ExposureTier] NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RemoteOperation_ExposureTier] DEFAULT ('Internal')
        CONSTRAINT [CK_RemoteOperation_ExposureTier] CHECK ([ExposureTier] COLLATE Latin1_General_100_BIN2 IN ('Internal', 'AuthenticatedExternal', 'PublicAnonymous')),
    [ApplicationID] UNIQUEIDENTIFIER NULL
        CONSTRAINT [FK_RemoteOperation_Application] FOREIGN KEY REFERENCES [${flyway:defaultSchema}].[Application]([ID]),
    [AuthorizationID] UNIQUEIDENTIFIER NULL
        CONSTRAINT [FK_RemoteOperation_Authorization] FOREIGN KEY REFERENCES [${flyway:defaultSchema}].[Authorization]([ID]),
    [AllowedPrincipalClasses] NVARCHAR(200) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [SideEffectClass] NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RemoteOperation_SideEffectClass] DEFAULT ('Write')
        CONSTRAINT [CK_RemoteOperation_SideEffectClass] CHECK ([SideEffectClass] COLLATE Latin1_General_100_BIN2 IN ('Read', 'Write', 'Admin')),
    [MaxCallsPerMinute] INT NULL
        CONSTRAINT [CK_RemoteOperation_MaxCallsPerMinute] CHECK ([MaxCallsPerMinute] > 0),
    [MaxInputBytes] INT NULL
        CONSTRAINT [CK_RemoteOperation_MaxInputBytes] CHECK ([MaxInputBytes] > 0),
    [DefaultAuditLevel] NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_RemoteOperation_DefaultAuditLevel] DEFAULT ('Errors')
        CONSTRAINT [CK_RemoteOperation_DefaultAuditLevel] CHECK ([DefaultAuditLevel] COLLATE Latin1_General_100_BIN2 IN ('None', 'Errors', 'Always')),
    [OperatorExposureOverride] NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NULL
        CONSTRAINT [CK_RemoteOperation_OperatorExposureOverride] CHECK ([OperatorExposureOverride] COLLATE Latin1_General_100_BIN2 IN ('Internal', 'AuthenticatedExternal', 'PublicAnonymous')),
    [OperatorIsInvokableOverride] BIT NULL,
    [OperatorMaxCallsPerMinuteOverride] INT NULL
        CONSTRAINT [CK_RemoteOperation_OperatorMaxCallsPerMinuteOverride] CHECK ([OperatorMaxCallsPerMinuteOverride] > 0);
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Publication exposure tier for this Remote Operation: Internal (staff/server only), AuthenticatedExternal (authenticated external surfaces), or PublicAnonymous (publicly callable on external surfaces). Effective policy is Code Floor intersect Release Metadata intersect Operator Override.',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = 'RemoteOperation',
    @level2type = N'COLUMN', @level2name = 'ExposureTier';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional foreign key to Application for application-level Remote Operation governance and scoping.',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = 'RemoteOperation',
    @level2type = N'COLUMN', @level2name = 'ApplicationID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional foreign key to Authorization evaluated centrally via AuthorizationEvaluator before invoking this Remote Operation.',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = 'RemoteOperation',
    @level2type = N'COLUMN', @level2name = 'AuthorizationID';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional comma-delimited allowlist of principal authentication classes permitted to invoke this operation (UserJWT, APIKey, MagicLink, PublicAnonymous, System). NULL inherits tier defaults.',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = 'RemoteOperation',
    @level2type = N'COLUMN', @level2name = 'AllowedPrincipalClasses';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Coarse side-effect classification: Read, Write, or Admin. Drives HTTP GET eligibility (Read + PublicAnonymous only) and public exposure invariants.',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = 'RemoteOperation',
    @level2type = N'COLUMN', @level2name = 'SideEffectClass';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional per-principal sliding-window rate limit (maximum calls per minute) enforced centrally in the Remote Operation dispatcher.',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = 'RemoteOperation',
    @level2type = N'COLUMN', @level2name = 'MaxCallsPerMinute';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Optional maximum serialized input payload size in bytes enforced before scope resolution and handler execution.',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = 'RemoteOperation',
    @level2type = N'COLUMN', @level2name = 'MaxInputBytes';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Default audit-logging verbosity for invocations of this operation: None, Errors (log failures only), or Always (log every invocation).',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = 'RemoteOperation',
    @level2type = N'COLUMN', @level2name = 'DefaultAuditLevel';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Sync-exempt operator exposure ceiling override (Internal, AuthenticatedExternal, or PublicAnonymous). Can only demote below Code Floor and Release Metadata; preserved across metadata sync.',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = 'RemoteOperation',
    @level2type = N'COLUMN', @level2name = 'OperatorExposureOverride';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Sync-exempt operator emergency kill-switch. When 0, invocation is refused across all channels even when Status is Active; preserved across metadata sync.',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = 'RemoteOperation',
    @level2type = N'COLUMN', @level2name = 'OperatorIsInvokableOverride';
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Sync-exempt operator rate-limit ceiling override (maximum calls per minute). Tightens below MaxCallsPerMinute when lower; preserved across metadata sync.',
    @level0type = N'SCHEMA', @level0name = '${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = 'RemoteOperation',
    @level2type = N'COLUMN', @level2name = 'OperatorMaxCallsPerMinuteOverride';
GO

-- Enforce per-user setting uniqueness on (UserID, Setting) so concurrent UserSettings.SetMine
-- upserts are atomic across multi-instance server deployments (retaining the latest row if duplicates exist).
WITH [RankedUserSettings] AS (
    SELECT
        [ID],
        ROW_NUMBER() OVER (
            PARTITION BY [UserID], [Setting]
            ORDER BY [__mj_UpdatedAt] DESC, [ID] DESC
        ) AS [RowNum]
    FROM [${flyway:defaultSchema}].[UserSetting]
)
DELETE FROM [RankedUserSettings]
WHERE [RowNum] > 1;
GO

CREATE UNIQUE NONCLUSTERED INDEX [UQ_UserSetting_UserID_Setting]
    ON [${flyway:defaultSchema}].[UserSetting] ([UserID], [Setting]);
GO























































-- =============================================================================
-- CODEGEN OUTPUT BELOW — DO NOT EDIT BY HAND
-- =============================================================================
-- Generated by MemberJunction CodeGen. If you make schema changes above,
-- re-run CodeGen and replace this entire generated section.
-- =============================================================================
/* SQL text to insert 11 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b78759e6-b3b0-4755-9264-ae2b14ae1a5f' OR (EntityID = '2758D216-C4D2-4FC4-8348-781372736159' AND Name = 'ExposureTier')) BEGIN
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
            'b78759e6-b3b0-4755-9264-ae2b14ae1a5f',
            '2758D216-C4D2-4FC4-8348-781372736159', -- Entity: MJ: Remote Operations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2758D216-C4D2-4FC4-8348-781372736159'),
            'ExposureTier',
            'Exposure Tier',
            'Publication exposure tier for this Remote Operation: Internal (staff/server only), AuthenticatedExternal (authenticated external surfaces), or PublicAnonymous (publicly callable on external surfaces). Effective policy is Code Floor intersect Release Metadata intersect Operator Override.',
            'nvarchar',
            60,
            0,
            0,
            0,
            'Internal',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '490d8b5b-ec6b-48cf-919e-428b0766d53b' OR (EntityID = '2758D216-C4D2-4FC4-8348-781372736159' AND Name = 'ApplicationID')) BEGIN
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
            '490d8b5b-ec6b-48cf-919e-428b0766d53b',
            '2758D216-C4D2-4FC4-8348-781372736159', -- Entity: MJ: Remote Operations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2758D216-C4D2-4FC4-8348-781372736159'),
            'ApplicationID',
            'Application ID',
            'Optional foreign key to Application for application-level Remote Operation governance and scoping.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a8c7651a-a4c1-402d-b09c-4e2a6e4e4b9d' OR (EntityID = '2758D216-C4D2-4FC4-8348-781372736159' AND Name = 'AuthorizationID')) BEGIN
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
            'a8c7651a-a4c1-402d-b09c-4e2a6e4e4b9d',
            '2758D216-C4D2-4FC4-8348-781372736159', -- Entity: MJ: Remote Operations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2758D216-C4D2-4FC4-8348-781372736159'),
            'AuthorizationID',
            'Authorization ID',
            'Optional foreign key to Authorization evaluated centrally via AuthorizationEvaluator before invoking this Remote Operation.',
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
            'F9238F34-2837-EF11-86D4-6045BDEE16E6',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3d3de6e1-0bba-41e8-829f-0723fd318145' OR (EntityID = '2758D216-C4D2-4FC4-8348-781372736159' AND Name = 'AllowedPrincipalClasses')) BEGIN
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
            '3d3de6e1-0bba-41e8-829f-0723fd318145',
            '2758D216-C4D2-4FC4-8348-781372736159', -- Entity: MJ: Remote Operations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2758D216-C4D2-4FC4-8348-781372736159'),
            'AllowedPrincipalClasses',
            'Allowed Principal Classes',
            'Optional comma-delimited allowlist of principal authentication classes permitted to invoke this operation (UserJWT, APIKey, MagicLink, PublicAnonymous, System). NULL inherits tier defaults.',
            'nvarchar',
            400,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1497f630-7124-4f27-a41a-4c3b12164cce' OR (EntityID = '2758D216-C4D2-4FC4-8348-781372736159' AND Name = 'SideEffectClass')) BEGIN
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
            '1497f630-7124-4f27-a41a-4c3b12164cce',
            '2758D216-C4D2-4FC4-8348-781372736159', -- Entity: MJ: Remote Operations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2758D216-C4D2-4FC4-8348-781372736159'),
            'SideEffectClass',
            'Side Effect Class',
            'Coarse side-effect classification: Read, Write, or Admin. Drives HTTP GET eligibility (Read + PublicAnonymous only) and public exposure invariants.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Write',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '68f8c23c-01b7-4516-af5f-30ede9270e96' OR (EntityID = '2758D216-C4D2-4FC4-8348-781372736159' AND Name = 'MaxCallsPerMinute')) BEGIN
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
            '68f8c23c-01b7-4516-af5f-30ede9270e96',
            '2758D216-C4D2-4FC4-8348-781372736159', -- Entity: MJ: Remote Operations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2758D216-C4D2-4FC4-8348-781372736159'),
            'MaxCallsPerMinute',
            'Max Calls Per Minute',
            'Optional per-principal sliding-window rate limit (maximum calls per minute) enforced centrally in the Remote Operation dispatcher.',
            'int',
            4,
            10,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '05a1e4f7-a893-4ac4-a52f-f03d8b0dfaa0' OR (EntityID = '2758D216-C4D2-4FC4-8348-781372736159' AND Name = 'MaxInputBytes')) BEGIN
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
            '05a1e4f7-a893-4ac4-a52f-f03d8b0dfaa0',
            '2758D216-C4D2-4FC4-8348-781372736159', -- Entity: MJ: Remote Operations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2758D216-C4D2-4FC4-8348-781372736159'),
            'MaxInputBytes',
            'Max Input Bytes',
            'Optional maximum serialized input payload size in bytes enforced before scope resolution and handler execution.',
            'int',
            4,
            10,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ba040135-92f4-42b3-aaab-d9fcf5d45519' OR (EntityID = '2758D216-C4D2-4FC4-8348-781372736159' AND Name = 'DefaultAuditLevel')) BEGIN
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
            'ba040135-92f4-42b3-aaab-d9fcf5d45519',
            '2758D216-C4D2-4FC4-8348-781372736159', -- Entity: MJ: Remote Operations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2758D216-C4D2-4FC4-8348-781372736159'),
            'DefaultAuditLevel',
            'Default Audit Level',
            'Default audit-logging verbosity for invocations of this operation: None, Errors (log failures only), or Always (log every invocation).',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Errors',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '73951859-38e5-4873-8320-f8079aafb5be' OR (EntityID = '2758D216-C4D2-4FC4-8348-781372736159' AND Name = 'OperatorExposureOverride')) BEGIN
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
            '73951859-38e5-4873-8320-f8079aafb5be',
            '2758D216-C4D2-4FC4-8348-781372736159', -- Entity: MJ: Remote Operations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2758D216-C4D2-4FC4-8348-781372736159'),
            'OperatorExposureOverride',
            'Operator Exposure Override',
            'Sync-exempt operator exposure ceiling override (Internal, AuthenticatedExternal, or PublicAnonymous). Can only demote below Code Floor and Release Metadata; preserved across metadata sync.',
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a4947982-3593-4f6b-bf9c-8a03edec08f3' OR (EntityID = '2758D216-C4D2-4FC4-8348-781372736159' AND Name = 'OperatorIsInvokableOverride')) BEGIN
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
            'a4947982-3593-4f6b-bf9c-8a03edec08f3',
            '2758D216-C4D2-4FC4-8348-781372736159', -- Entity: MJ: Remote Operations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2758D216-C4D2-4FC4-8348-781372736159'),
            'OperatorIsInvokableOverride',
            'Operator Is Invokable Override',
            'Sync-exempt operator emergency kill-switch. When 0, invocation is refused across all channels even when Status is Active; preserved across metadata sync.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a6116033-fd09-45ea-a267-9e5a189c4e45' OR (EntityID = '2758D216-C4D2-4FC4-8348-781372736159' AND Name = 'OperatorMaxCallsPerMinuteOverride')) BEGIN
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
            'a6116033-fd09-45ea-a267-9e5a189c4e45',
            '2758D216-C4D2-4FC4-8348-781372736159', -- Entity: MJ: Remote Operations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2758D216-C4D2-4FC4-8348-781372736159'),
            'OperatorMaxCallsPerMinuteOverride',
            'Operator Max Calls Per Minute Override',
            'Sync-exempt operator rate-limit ceiling override (maximum calls per minute). Tightens below MaxCallsPerMinute when lower; preserved across metadata sync.',
            'int',
            4,
            10,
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

/* SQL text to sync 3 entity field value row(s) for entity field ID B78759E6-B3B0-4755-9264-AE2B14AE1A5F */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c79d20cd-c063-4c92-b5cd-ddbed165da35', 'B78759E6-B3B0-4755-9264-AE2B14AE1A5F', 1, 'AuthenticatedExternal', 'AuthenticatedExternal', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('b91a8ad8-35b0-4114-8933-d39373592ff1', 'B78759E6-B3B0-4755-9264-AE2B14AE1A5F', 2, 'Internal', 'Internal', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('b659682e-4402-4b35-9eb2-99d89c3ee897', 'B78759E6-B3B0-4755-9264-AE2B14AE1A5F', 3, 'PublicAnonymous', 'PublicAnonymous', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID B78759E6-B3B0-4755-9264-AE2B14AE1A5F */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='B78759E6-B3B0-4755-9264-AE2B14AE1A5F';

/* SQL text to sync 3 entity field value row(s) for entity field ID 1497F630-7124-4F27-A41A-4C3B12164CCE */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('b47de1b2-68a8-4a44-aaa6-96204c993da2', '1497F630-7124-4F27-A41A-4C3B12164CCE', 1, 'Admin', 'Admin', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('5ea96493-141f-45c9-b25b-b4d427f5e382', '1497F630-7124-4F27-A41A-4C3B12164CCE', 2, 'Read', 'Read', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('3f544f2c-fd0d-4712-b97d-4cd6f2750f33', '1497F630-7124-4F27-A41A-4C3B12164CCE', 3, 'Write', 'Write', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 1497F630-7124-4F27-A41A-4C3B12164CCE */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='1497F630-7124-4F27-A41A-4C3B12164CCE';

/* SQL text to sync 3 entity field value row(s) for entity field ID BA040135-92F4-42B3-AAAB-D9FCF5D45519 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e6893c56-215a-4201-a2d1-747ed4fe5169', 'BA040135-92F4-42B3-AAAB-D9FCF5D45519', 1, 'Always', 'Always', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ebb4fd16-e200-453e-9f53-8fa7202208e1', 'BA040135-92F4-42B3-AAAB-D9FCF5D45519', 2, 'Errors', 'Errors', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('7ec0a1cf-aef9-4594-96aa-dae1ad6843bb', 'BA040135-92F4-42B3-AAAB-D9FCF5D45519', 3, 'None', 'None', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID BA040135-92F4-42B3-AAAB-D9FCF5D45519 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='BA040135-92F4-42B3-AAAB-D9FCF5D45519';

/* SQL text to sync 3 entity field value row(s) for entity field ID 73951859-38E5-4873-8320-F8079AAFB5BE */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('85529f61-101a-48df-b639-4e06ad1d7984', '73951859-38E5-4873-8320-F8079AAFB5BE', 1, 'AuthenticatedExternal', 'AuthenticatedExternal', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('1cc237af-ac21-4319-9c8d-b6b908c2690e', '73951859-38E5-4873-8320-F8079AAFB5BE', 2, 'Internal', 'Internal', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4b55cc78-a143-4659-961a-63843c26ebba', '73951859-38E5-4873-8320-F8079AAFB5BE', 3, 'PublicAnonymous', 'PublicAnonymous', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 73951859-38E5-4873-8320-F8079AAFB5BE */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='73951859-38E5-4873-8320-F8079AAFB5BE';


/* Create Entity Relationship: MJ: Applications -> MJ: Remote Operations (One To Many via ApplicationID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'da69582b-4da9-4b4a-8cb1-2de51f68c519' OR ([EntityID] = 'E8238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '2758D216-C4D2-4FC4-8348-781372736159' AND [RelatedEntityJoinField] = 'ApplicationID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('da69582b-4da9-4b4a-8cb1-2de51f68c519', 'E8238F34-2837-EF11-86D4-6045BDEE16E6', '2758D216-C4D2-4FC4-8348-781372736159', 'ApplicationID', 'One To Many', 1, 1, 15, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Authorizations -> MJ: Remote Operations (One To Many via AuthorizationID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'b49774f1-b540-4811-a959-73d72d84db4f' OR ([EntityID] = 'F9238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '2758D216-C4D2-4FC4-8348-781372736159' AND [RelatedEntityJoinField] = 'AuthorizationID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('b49774f1-b540-4811-a959-73d72d84db4f', 'F9238F34-2837-EF11-86D4-6045BDEE16E6', '2758D216-C4D2-4FC4-8348-781372736159', 'AuthorizationID', 'One To Many', 1, 1, 7, GETUTCDATE(), GETUTCDATE())
   END;

/* SQL text to update entity field related entity name field map for entity field ID 490D8B5B-EC6B-48CF-919E-428B0766D53B */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='490D8B5B-EC6B-48CF-919E-428B0766D53B', @RelatedEntityNameFieldMap='Application';

/* SQL text to update entity field related entity name field map for entity field ID A8C7651A-A4C1-402D-B09C-4E2A6E4E4B9D */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='A8C7651A-A4C1-402D-B09C-4E2A6E4E4B9D', @RelatedEntityNameFieldMap='Authorization';

/* Index for Foreign Keys for RemoteOperation */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Remote Operations
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key CategoryID in table RemoteOperation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RemoteOperation_CategoryID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RemoteOperation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RemoteOperation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'CategoryID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RemoteOperation_CategoryID ON [${flyway:defaultSchema}].[RemoteOperation] ([CategoryID]);

-- Index for foreign key CodeApprovedByUserID in table RemoteOperation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RemoteOperation_CodeApprovedByUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RemoteOperation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RemoteOperation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'CodeApprovedByUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RemoteOperation_CodeApprovedByUserID ON [${flyway:defaultSchema}].[RemoteOperation] ([CodeApprovedByUserID]);

-- Index for foreign key ApplicationID in table RemoteOperation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RemoteOperation_ApplicationID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RemoteOperation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RemoteOperation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ApplicationID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RemoteOperation_ApplicationID ON [${flyway:defaultSchema}].[RemoteOperation] ([ApplicationID]);

-- Index for foreign key AuthorizationID in table RemoteOperation
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_RemoteOperation_AuthorizationID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[RemoteOperation]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[RemoteOperation]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AuthorizationID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_RemoteOperation_AuthorizationID ON [${flyway:defaultSchema}].[RemoteOperation] ([AuthorizationID]);

/* Base View SQL for MJ: Remote Operations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Remote Operations
-- Item: vwRemoteOperations
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Remote Operations
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  RemoteOperation
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwRemoteOperations]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwRemoteOperations];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwRemoteOperations]
AS
SELECT
    r.*,
    MJRemoteOperationCategory_CategoryID.[Name] AS [Category],
    MJUser_CodeApprovedByUserID.[Name] AS [CodeApprovedByUser],
    MJApplication_ApplicationID.[Name] AS [Application],
    MJAuthorization_AuthorizationID.[Name] AS [Authorization]
FROM
    [${flyway:defaultSchema}].[RemoteOperation] AS r
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[RemoteOperationCategory] AS MJRemoteOperationCategory_CategoryID
  ON
    [r].[CategoryID] = MJRemoteOperationCategory_CategoryID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_CodeApprovedByUserID
  ON
    [r].[CodeApprovedByUserID] = MJUser_CodeApprovedByUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Application] AS MJApplication_ApplicationID
  ON
    [r].[ApplicationID] = MJApplication_ApplicationID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Authorization] AS MJAuthorization_AuthorizationID
  ON
    [r].[AuthorizationID] = MJAuthorization_AuthorizationID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwRemoteOperations] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwRemoteOperations] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwRemoteOperations] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwRemoteOperations] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Remote Operations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Remote Operations
-- Item: Permissions for vwRemoteOperations
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwRemoteOperations] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwRemoteOperations] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwRemoteOperations] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwRemoteOperations] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Remote Operations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Remote Operations
-- Item: spCreateRemoteOperation
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR RemoteOperation
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateRemoteOperation]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateRemoteOperation];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateRemoteOperation]
    @ID uniqueidentifier = NULL,
    @Name nvarchar(255),
    @OperationKey nvarchar(255),
    @CategoryID_Clear bit = 0,
    @CategoryID uniqueidentifier = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @InputTypeName_Clear bit = 0,
    @InputTypeName nvarchar(255) = NULL,
    @InputTypeDefinition_Clear bit = 0,
    @InputTypeDefinition nvarchar(MAX) = NULL,
    @InputTypeIsArray bit = NULL,
    @OutputTypeName_Clear bit = 0,
    @OutputTypeName nvarchar(255) = NULL,
    @OutputTypeDefinition_Clear bit = 0,
    @OutputTypeDefinition nvarchar(MAX) = NULL,
    @OutputTypeIsArray bit = NULL,
    @ExecutionMode nvarchar(20) = NULL,
    @RequiredScope_Clear bit = 0,
    @RequiredScope nvarchar(255) = NULL,
    @RequiresSystemUser bit = NULL,
    @GenerationType nvarchar(20) = NULL,
    @Code_Clear bit = 0,
    @Code nvarchar(MAX) = NULL,
    @CodeApprovalStatus nvarchar(20) = NULL,
    @CodeApprovedByUserID_Clear bit = 0,
    @CodeApprovedByUserID uniqueidentifier = NULL,
    @CodeApprovedAt_Clear bit = 0,
    @CodeApprovedAt datetimeoffset = NULL,
    @ContractFingerprint_Clear bit = 0,
    @ContractFingerprint nvarchar(100) = NULL,
    @Status nvarchar(20) = NULL,
    @CacheTTLSeconds_Clear bit = 0,
    @CacheTTLSeconds int = NULL,
    @TimeoutMS_Clear bit = 0,
    @TimeoutMS int = NULL,
    @MaxConcurrency_Clear bit = 0,
    @MaxConcurrency int = NULL,
    @CodeLocked bit = NULL,
    @CodeComments_Clear bit = 0,
    @CodeComments nvarchar(MAX) = NULL,
    @Libraries_Clear bit = 0,
    @Libraries nvarchar(MAX) = NULL,
    @ExposureTier nvarchar(30) = NULL,
    @ApplicationID_Clear bit = 0,
    @ApplicationID uniqueidentifier = NULL,
    @AuthorizationID_Clear bit = 0,
    @AuthorizationID uniqueidentifier = NULL,
    @AllowedPrincipalClasses_Clear bit = 0,
    @AllowedPrincipalClasses nvarchar(200) = NULL,
    @SideEffectClass nvarchar(20) = NULL,
    @MaxCallsPerMinute_Clear bit = 0,
    @MaxCallsPerMinute int = NULL,
    @MaxInputBytes_Clear bit = 0,
    @MaxInputBytes int = NULL,
    @DefaultAuditLevel nvarchar(20) = NULL,
    @OperatorExposureOverride_Clear bit = 0,
    @OperatorExposureOverride nvarchar(30) = NULL,
    @OperatorIsInvokableOverride_Clear bit = 0,
    @OperatorIsInvokableOverride bit = NULL,
    @OperatorMaxCallsPerMinuteOverride_Clear bit = 0,
    @OperatorMaxCallsPerMinuteOverride int = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[RemoteOperation]
            (
                [ID],
                [Name],
                [OperationKey],
                [CategoryID],
                [Description],
                [InputTypeName],
                [InputTypeDefinition],
                [InputTypeIsArray],
                [OutputTypeName],
                [OutputTypeDefinition],
                [OutputTypeIsArray],
                [ExecutionMode],
                [RequiredScope],
                [RequiresSystemUser],
                [GenerationType],
                [Code],
                [CodeApprovalStatus],
                [CodeApprovedByUserID],
                [CodeApprovedAt],
                [ContractFingerprint],
                [Status],
                [CacheTTLSeconds],
                [TimeoutMS],
                [MaxConcurrency],
                [CodeLocked],
                [CodeComments],
                [Libraries],
                [ExposureTier],
                [ApplicationID],
                [AuthorizationID],
                [AllowedPrincipalClasses],
                [SideEffectClass],
                [MaxCallsPerMinute],
                [MaxInputBytes],
                [DefaultAuditLevel],
                [OperatorExposureOverride],
                [OperatorIsInvokableOverride],
                [OperatorMaxCallsPerMinuteOverride]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Name,
                @OperationKey,
                CASE WHEN @CategoryID_Clear = 1 THEN NULL ELSE ISNULL(@CategoryID, NULL) END,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @InputTypeName_Clear = 1 THEN NULL ELSE ISNULL(@InputTypeName, NULL) END,
                CASE WHEN @InputTypeDefinition_Clear = 1 THEN NULL ELSE ISNULL(@InputTypeDefinition, NULL) END,
                ISNULL(@InputTypeIsArray, 0),
                CASE WHEN @OutputTypeName_Clear = 1 THEN NULL ELSE ISNULL(@OutputTypeName, NULL) END,
                CASE WHEN @OutputTypeDefinition_Clear = 1 THEN NULL ELSE ISNULL(@OutputTypeDefinition, NULL) END,
                ISNULL(@OutputTypeIsArray, 0),
                ISNULL(@ExecutionMode, 'Sync'),
                CASE WHEN @RequiredScope_Clear = 1 THEN NULL ELSE ISNULL(@RequiredScope, NULL) END,
                ISNULL(@RequiresSystemUser, 0),
                ISNULL(@GenerationType, 'Manual'),
                CASE WHEN @Code_Clear = 1 THEN NULL ELSE ISNULL(@Code, NULL) END,
                ISNULL(@CodeApprovalStatus, 'Pending'),
                CASE WHEN @CodeApprovedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@CodeApprovedByUserID, NULL) END,
                CASE WHEN @CodeApprovedAt_Clear = 1 THEN NULL ELSE ISNULL(@CodeApprovedAt, NULL) END,
                CASE WHEN @ContractFingerprint_Clear = 1 THEN NULL ELSE ISNULL(@ContractFingerprint, NULL) END,
                ISNULL(@Status, 'Pending'),
                CASE WHEN @CacheTTLSeconds_Clear = 1 THEN NULL ELSE ISNULL(@CacheTTLSeconds, NULL) END,
                CASE WHEN @TimeoutMS_Clear = 1 THEN NULL ELSE ISNULL(@TimeoutMS, NULL) END,
                CASE WHEN @MaxConcurrency_Clear = 1 THEN NULL ELSE ISNULL(@MaxConcurrency, NULL) END,
                ISNULL(@CodeLocked, 0),
                CASE WHEN @CodeComments_Clear = 1 THEN NULL ELSE ISNULL(@CodeComments, NULL) END,
                CASE WHEN @Libraries_Clear = 1 THEN NULL ELSE ISNULL(@Libraries, NULL) END,
                ISNULL(@ExposureTier, 'Internal'),
                CASE WHEN @ApplicationID_Clear = 1 THEN NULL ELSE ISNULL(@ApplicationID, NULL) END,
                CASE WHEN @AuthorizationID_Clear = 1 THEN NULL ELSE ISNULL(@AuthorizationID, NULL) END,
                CASE WHEN @AllowedPrincipalClasses_Clear = 1 THEN NULL ELSE ISNULL(@AllowedPrincipalClasses, NULL) END,
                ISNULL(@SideEffectClass, 'Write'),
                CASE WHEN @MaxCallsPerMinute_Clear = 1 THEN NULL ELSE ISNULL(@MaxCallsPerMinute, NULL) END,
                CASE WHEN @MaxInputBytes_Clear = 1 THEN NULL ELSE ISNULL(@MaxInputBytes, NULL) END,
                ISNULL(@DefaultAuditLevel, 'Errors'),
                CASE WHEN @OperatorExposureOverride_Clear = 1 THEN NULL ELSE ISNULL(@OperatorExposureOverride, NULL) END,
                CASE WHEN @OperatorIsInvokableOverride_Clear = 1 THEN NULL ELSE ISNULL(@OperatorIsInvokableOverride, NULL) END,
                CASE WHEN @OperatorMaxCallsPerMinuteOverride_Clear = 1 THEN NULL ELSE ISNULL(@OperatorMaxCallsPerMinuteOverride, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[RemoteOperation]
            (
                [Name],
                [OperationKey],
                [CategoryID],
                [Description],
                [InputTypeName],
                [InputTypeDefinition],
                [InputTypeIsArray],
                [OutputTypeName],
                [OutputTypeDefinition],
                [OutputTypeIsArray],
                [ExecutionMode],
                [RequiredScope],
                [RequiresSystemUser],
                [GenerationType],
                [Code],
                [CodeApprovalStatus],
                [CodeApprovedByUserID],
                [CodeApprovedAt],
                [ContractFingerprint],
                [Status],
                [CacheTTLSeconds],
                [TimeoutMS],
                [MaxConcurrency],
                [CodeLocked],
                [CodeComments],
                [Libraries],
                [ExposureTier],
                [ApplicationID],
                [AuthorizationID],
                [AllowedPrincipalClasses],
                [SideEffectClass],
                [MaxCallsPerMinute],
                [MaxInputBytes],
                [DefaultAuditLevel],
                [OperatorExposureOverride],
                [OperatorIsInvokableOverride],
                [OperatorMaxCallsPerMinuteOverride]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Name,
                @OperationKey,
                CASE WHEN @CategoryID_Clear = 1 THEN NULL ELSE ISNULL(@CategoryID, NULL) END,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                CASE WHEN @InputTypeName_Clear = 1 THEN NULL ELSE ISNULL(@InputTypeName, NULL) END,
                CASE WHEN @InputTypeDefinition_Clear = 1 THEN NULL ELSE ISNULL(@InputTypeDefinition, NULL) END,
                ISNULL(@InputTypeIsArray, 0),
                CASE WHEN @OutputTypeName_Clear = 1 THEN NULL ELSE ISNULL(@OutputTypeName, NULL) END,
                CASE WHEN @OutputTypeDefinition_Clear = 1 THEN NULL ELSE ISNULL(@OutputTypeDefinition, NULL) END,
                ISNULL(@OutputTypeIsArray, 0),
                ISNULL(@ExecutionMode, 'Sync'),
                CASE WHEN @RequiredScope_Clear = 1 THEN NULL ELSE ISNULL(@RequiredScope, NULL) END,
                ISNULL(@RequiresSystemUser, 0),
                ISNULL(@GenerationType, 'Manual'),
                CASE WHEN @Code_Clear = 1 THEN NULL ELSE ISNULL(@Code, NULL) END,
                ISNULL(@CodeApprovalStatus, 'Pending'),
                CASE WHEN @CodeApprovedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@CodeApprovedByUserID, NULL) END,
                CASE WHEN @CodeApprovedAt_Clear = 1 THEN NULL ELSE ISNULL(@CodeApprovedAt, NULL) END,
                CASE WHEN @ContractFingerprint_Clear = 1 THEN NULL ELSE ISNULL(@ContractFingerprint, NULL) END,
                ISNULL(@Status, 'Pending'),
                CASE WHEN @CacheTTLSeconds_Clear = 1 THEN NULL ELSE ISNULL(@CacheTTLSeconds, NULL) END,
                CASE WHEN @TimeoutMS_Clear = 1 THEN NULL ELSE ISNULL(@TimeoutMS, NULL) END,
                CASE WHEN @MaxConcurrency_Clear = 1 THEN NULL ELSE ISNULL(@MaxConcurrency, NULL) END,
                ISNULL(@CodeLocked, 0),
                CASE WHEN @CodeComments_Clear = 1 THEN NULL ELSE ISNULL(@CodeComments, NULL) END,
                CASE WHEN @Libraries_Clear = 1 THEN NULL ELSE ISNULL(@Libraries, NULL) END,
                ISNULL(@ExposureTier, 'Internal'),
                CASE WHEN @ApplicationID_Clear = 1 THEN NULL ELSE ISNULL(@ApplicationID, NULL) END,
                CASE WHEN @AuthorizationID_Clear = 1 THEN NULL ELSE ISNULL(@AuthorizationID, NULL) END,
                CASE WHEN @AllowedPrincipalClasses_Clear = 1 THEN NULL ELSE ISNULL(@AllowedPrincipalClasses, NULL) END,
                ISNULL(@SideEffectClass, 'Write'),
                CASE WHEN @MaxCallsPerMinute_Clear = 1 THEN NULL ELSE ISNULL(@MaxCallsPerMinute, NULL) END,
                CASE WHEN @MaxInputBytes_Clear = 1 THEN NULL ELSE ISNULL(@MaxInputBytes, NULL) END,
                ISNULL(@DefaultAuditLevel, 'Errors'),
                CASE WHEN @OperatorExposureOverride_Clear = 1 THEN NULL ELSE ISNULL(@OperatorExposureOverride, NULL) END,
                CASE WHEN @OperatorIsInvokableOverride_Clear = 1 THEN NULL ELSE ISNULL(@OperatorIsInvokableOverride, NULL) END,
                CASE WHEN @OperatorMaxCallsPerMinuteOverride_Clear = 1 THEN NULL ELSE ISNULL(@OperatorMaxCallsPerMinuteOverride, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwRemoteOperations] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRemoteOperation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRemoteOperation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateRemoteOperation] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Remote Operations */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRemoteOperation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateRemoteOperation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateRemoteOperation] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Remote Operations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Remote Operations
-- Item: spUpdateRemoteOperation
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR RemoteOperation
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateRemoteOperation]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateRemoteOperation];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateRemoteOperation]
    @ID uniqueidentifier,
    @Name nvarchar(255) = NULL,
    @OperationKey nvarchar(255) = NULL,
    @CategoryID_Clear bit = 0,
    @CategoryID uniqueidentifier = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @InputTypeName_Clear bit = 0,
    @InputTypeName nvarchar(255) = NULL,
    @InputTypeDefinition_Clear bit = 0,
    @InputTypeDefinition nvarchar(MAX) = NULL,
    @InputTypeIsArray bit = NULL,
    @OutputTypeName_Clear bit = 0,
    @OutputTypeName nvarchar(255) = NULL,
    @OutputTypeDefinition_Clear bit = 0,
    @OutputTypeDefinition nvarchar(MAX) = NULL,
    @OutputTypeIsArray bit = NULL,
    @ExecutionMode nvarchar(20) = NULL,
    @RequiredScope_Clear bit = 0,
    @RequiredScope nvarchar(255) = NULL,
    @RequiresSystemUser bit = NULL,
    @GenerationType nvarchar(20) = NULL,
    @Code_Clear bit = 0,
    @Code nvarchar(MAX) = NULL,
    @CodeApprovalStatus nvarchar(20) = NULL,
    @CodeApprovedByUserID_Clear bit = 0,
    @CodeApprovedByUserID uniqueidentifier = NULL,
    @CodeApprovedAt_Clear bit = 0,
    @CodeApprovedAt datetimeoffset = NULL,
    @ContractFingerprint_Clear bit = 0,
    @ContractFingerprint nvarchar(100) = NULL,
    @Status nvarchar(20) = NULL,
    @CacheTTLSeconds_Clear bit = 0,
    @CacheTTLSeconds int = NULL,
    @TimeoutMS_Clear bit = 0,
    @TimeoutMS int = NULL,
    @MaxConcurrency_Clear bit = 0,
    @MaxConcurrency int = NULL,
    @CodeLocked bit = NULL,
    @CodeComments_Clear bit = 0,
    @CodeComments nvarchar(MAX) = NULL,
    @Libraries_Clear bit = 0,
    @Libraries nvarchar(MAX) = NULL,
    @ExposureTier nvarchar(30) = NULL,
    @ApplicationID_Clear bit = 0,
    @ApplicationID uniqueidentifier = NULL,
    @AuthorizationID_Clear bit = 0,
    @AuthorizationID uniqueidentifier = NULL,
    @AllowedPrincipalClasses_Clear bit = 0,
    @AllowedPrincipalClasses nvarchar(200) = NULL,
    @SideEffectClass nvarchar(20) = NULL,
    @MaxCallsPerMinute_Clear bit = 0,
    @MaxCallsPerMinute int = NULL,
    @MaxInputBytes_Clear bit = 0,
    @MaxInputBytes int = NULL,
    @DefaultAuditLevel nvarchar(20) = NULL,
    @OperatorExposureOverride_Clear bit = 0,
    @OperatorExposureOverride nvarchar(30) = NULL,
    @OperatorIsInvokableOverride_Clear bit = 0,
    @OperatorIsInvokableOverride bit = NULL,
    @OperatorMaxCallsPerMinuteOverride_Clear bit = 0,
    @OperatorMaxCallsPerMinuteOverride int = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[RemoteOperation]
    SET
        [Name] = ISNULL(@Name, [Name]),
        [OperationKey] = ISNULL(@OperationKey, [OperationKey]),
        [CategoryID] = CASE WHEN @CategoryID_Clear = 1 THEN NULL ELSE ISNULL(@CategoryID, [CategoryID]) END,
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [InputTypeName] = CASE WHEN @InputTypeName_Clear = 1 THEN NULL ELSE ISNULL(@InputTypeName, [InputTypeName]) END,
        [InputTypeDefinition] = CASE WHEN @InputTypeDefinition_Clear = 1 THEN NULL ELSE ISNULL(@InputTypeDefinition, [InputTypeDefinition]) END,
        [InputTypeIsArray] = ISNULL(@InputTypeIsArray, [InputTypeIsArray]),
        [OutputTypeName] = CASE WHEN @OutputTypeName_Clear = 1 THEN NULL ELSE ISNULL(@OutputTypeName, [OutputTypeName]) END,
        [OutputTypeDefinition] = CASE WHEN @OutputTypeDefinition_Clear = 1 THEN NULL ELSE ISNULL(@OutputTypeDefinition, [OutputTypeDefinition]) END,
        [OutputTypeIsArray] = ISNULL(@OutputTypeIsArray, [OutputTypeIsArray]),
        [ExecutionMode] = ISNULL(@ExecutionMode, [ExecutionMode]),
        [RequiredScope] = CASE WHEN @RequiredScope_Clear = 1 THEN NULL ELSE ISNULL(@RequiredScope, [RequiredScope]) END,
        [RequiresSystemUser] = ISNULL(@RequiresSystemUser, [RequiresSystemUser]),
        [GenerationType] = ISNULL(@GenerationType, [GenerationType]),
        [Code] = CASE WHEN @Code_Clear = 1 THEN NULL ELSE ISNULL(@Code, [Code]) END,
        [CodeApprovalStatus] = ISNULL(@CodeApprovalStatus, [CodeApprovalStatus]),
        [CodeApprovedByUserID] = CASE WHEN @CodeApprovedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@CodeApprovedByUserID, [CodeApprovedByUserID]) END,
        [CodeApprovedAt] = CASE WHEN @CodeApprovedAt_Clear = 1 THEN NULL ELSE ISNULL(@CodeApprovedAt, [CodeApprovedAt]) END,
        [ContractFingerprint] = CASE WHEN @ContractFingerprint_Clear = 1 THEN NULL ELSE ISNULL(@ContractFingerprint, [ContractFingerprint]) END,
        [Status] = ISNULL(@Status, [Status]),
        [CacheTTLSeconds] = CASE WHEN @CacheTTLSeconds_Clear = 1 THEN NULL ELSE ISNULL(@CacheTTLSeconds, [CacheTTLSeconds]) END,
        [TimeoutMS] = CASE WHEN @TimeoutMS_Clear = 1 THEN NULL ELSE ISNULL(@TimeoutMS, [TimeoutMS]) END,
        [MaxConcurrency] = CASE WHEN @MaxConcurrency_Clear = 1 THEN NULL ELSE ISNULL(@MaxConcurrency, [MaxConcurrency]) END,
        [CodeLocked] = ISNULL(@CodeLocked, [CodeLocked]),
        [CodeComments] = CASE WHEN @CodeComments_Clear = 1 THEN NULL ELSE ISNULL(@CodeComments, [CodeComments]) END,
        [Libraries] = CASE WHEN @Libraries_Clear = 1 THEN NULL ELSE ISNULL(@Libraries, [Libraries]) END,
        [ExposureTier] = ISNULL(@ExposureTier, [ExposureTier]),
        [ApplicationID] = CASE WHEN @ApplicationID_Clear = 1 THEN NULL ELSE ISNULL(@ApplicationID, [ApplicationID]) END,
        [AuthorizationID] = CASE WHEN @AuthorizationID_Clear = 1 THEN NULL ELSE ISNULL(@AuthorizationID, [AuthorizationID]) END,
        [AllowedPrincipalClasses] = CASE WHEN @AllowedPrincipalClasses_Clear = 1 THEN NULL ELSE ISNULL(@AllowedPrincipalClasses, [AllowedPrincipalClasses]) END,
        [SideEffectClass] = ISNULL(@SideEffectClass, [SideEffectClass]),
        [MaxCallsPerMinute] = CASE WHEN @MaxCallsPerMinute_Clear = 1 THEN NULL ELSE ISNULL(@MaxCallsPerMinute, [MaxCallsPerMinute]) END,
        [MaxInputBytes] = CASE WHEN @MaxInputBytes_Clear = 1 THEN NULL ELSE ISNULL(@MaxInputBytes, [MaxInputBytes]) END,
        [DefaultAuditLevel] = ISNULL(@DefaultAuditLevel, [DefaultAuditLevel]),
        [OperatorExposureOverride] = CASE WHEN @OperatorExposureOverride_Clear = 1 THEN NULL ELSE ISNULL(@OperatorExposureOverride, [OperatorExposureOverride]) END,
        [OperatorIsInvokableOverride] = CASE WHEN @OperatorIsInvokableOverride_Clear = 1 THEN NULL ELSE ISNULL(@OperatorIsInvokableOverride, [OperatorIsInvokableOverride]) END,
        [OperatorMaxCallsPerMinuteOverride] = CASE WHEN @OperatorMaxCallsPerMinuteOverride_Clear = 1 THEN NULL ELSE ISNULL(@OperatorMaxCallsPerMinuteOverride, [OperatorMaxCallsPerMinuteOverride]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwRemoteOperations] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwRemoteOperations]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateRemoteOperation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateRemoteOperation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateRemoteOperation] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the RemoteOperation table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateRemoteOperation]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateRemoteOperation];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateRemoteOperation
ON [${flyway:defaultSchema}].[RemoteOperation]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[RemoteOperation]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[RemoteOperation] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Remote Operations */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateRemoteOperation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateRemoteOperation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateRemoteOperation] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Remote Operations */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Remote Operations
-- Item: spDeleteRemoteOperation
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR RemoteOperation
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteRemoteOperation]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteRemoteOperation];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteRemoteOperation]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[RemoteOperation]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteRemoteOperation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteRemoteOperation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteRemoteOperation] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Remote Operations */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteRemoteOperation] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteRemoteOperation] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteRemoteOperation] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Applications */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Applications
-- Item: spDeleteApplication
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR Application
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteApplication]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteApplication];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteApplication]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;
    -- Cascade delete from ApplicationEntity using cursor to call spDeleteApplicationEntity
    DECLARE @MJApplicationEntities_ApplicationIDID uniqueidentifier
    DECLARE cascade_delete_MJApplicationEntities_ApplicationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ApplicationEntity]
        WHERE [ApplicationID] = @ID
    
    OPEN cascade_delete_MJApplicationEntities_ApplicationID_cursor
    FETCH NEXT FROM cascade_delete_MJApplicationEntities_ApplicationID_cursor INTO @MJApplicationEntities_ApplicationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteApplicationEntity] @ID = @MJApplicationEntities_ApplicationIDID
        
        FETCH NEXT FROM cascade_delete_MJApplicationEntities_ApplicationID_cursor INTO @MJApplicationEntities_ApplicationIDID
    END
    
    CLOSE cascade_delete_MJApplicationEntities_ApplicationID_cursor
    DEALLOCATE cascade_delete_MJApplicationEntities_ApplicationID_cursor
    
    -- Cascade delete from ApplicationRole using cursor to call spDeleteApplicationRole
    DECLARE @MJApplicationRoles_ApplicationIDID uniqueidentifier
    DECLARE cascade_delete_MJApplicationRoles_ApplicationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ApplicationRole]
        WHERE [ApplicationID] = @ID
    
    OPEN cascade_delete_MJApplicationRoles_ApplicationID_cursor
    FETCH NEXT FROM cascade_delete_MJApplicationRoles_ApplicationID_cursor INTO @MJApplicationRoles_ApplicationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteApplicationRole] @ID = @MJApplicationRoles_ApplicationIDID
        
        FETCH NEXT FROM cascade_delete_MJApplicationRoles_ApplicationID_cursor INTO @MJApplicationRoles_ApplicationIDID
    END
    
    CLOSE cascade_delete_MJApplicationRoles_ApplicationID_cursor
    DEALLOCATE cascade_delete_MJApplicationRoles_ApplicationID_cursor
    
    -- Cascade delete from ApplicationSetting using cursor to call spDeleteApplicationSetting
    DECLARE @MJApplicationSettings_ApplicationIDID uniqueidentifier
    DECLARE cascade_delete_MJApplicationSettings_ApplicationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ApplicationSetting]
        WHERE [ApplicationID] = @ID
    
    OPEN cascade_delete_MJApplicationSettings_ApplicationID_cursor
    FETCH NEXT FROM cascade_delete_MJApplicationSettings_ApplicationID_cursor INTO @MJApplicationSettings_ApplicationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteApplicationSetting] @ID = @MJApplicationSettings_ApplicationIDID
        
        FETCH NEXT FROM cascade_delete_MJApplicationSettings_ApplicationID_cursor INTO @MJApplicationSettings_ApplicationIDID
    END
    
    CLOSE cascade_delete_MJApplicationSettings_ApplicationID_cursor
    DEALLOCATE cascade_delete_MJApplicationSettings_ApplicationID_cursor
    
    -- Cascade update on Component using cursor to call spUpdateComponent
    DECLARE @MJComponents_ApplicationIDID uniqueidentifier
    DECLARE @MJComponents_ApplicationID_Namespace nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_Name nvarchar(500)
    DECLARE @MJComponents_ApplicationID_Version nvarchar(50)
    DECLARE @MJComponents_ApplicationID_VersionSequence int
    DECLARE @MJComponents_ApplicationID_Title nvarchar(1000)
    DECLARE @MJComponents_ApplicationID_Description nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_Type nvarchar(255)
    DECLARE @MJComponents_ApplicationID_Status nvarchar(50)
    DECLARE @MJComponents_ApplicationID_DeveloperName nvarchar(255)
    DECLARE @MJComponents_ApplicationID_DeveloperEmail nvarchar(255)
    DECLARE @MJComponents_ApplicationID_DeveloperOrganization nvarchar(255)
    DECLARE @MJComponents_ApplicationID_SourceRegistryID uniqueidentifier
    DECLARE @MJComponents_ApplicationID_ReplicatedAt datetimeoffset
    DECLARE @MJComponents_ApplicationID_LastSyncedAt datetimeoffset
    DECLARE @MJComponents_ApplicationID_Specification nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_FunctionalRequirements nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_TechnicalDesign nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_FunctionalRequirementsVector nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_TechnicalDesignVector nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_HasCustomProps bit
    DECLARE @MJComponents_ApplicationID_HasCustomEvents bit
    DECLARE @MJComponents_ApplicationID_RequiresData bit
    DECLARE @MJComponents_ApplicationID_DependencyCount int
    DECLARE @MJComponents_ApplicationID_TechnicalDesignVectorEmbeddingModelID nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_FunctionalRequirementsVectorEmbeddingModelID nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_HasRequiredCustomProps bit
    DECLARE @MJComponents_ApplicationID_FunctionalRequirementsVectorBinary varbinary(MAX)
    DECLARE @MJComponents_ApplicationID_TechnicalDesignVectorBinary varbinary(MAX)
    DECLARE @MJComponents_ApplicationID_ApprovalStatus nvarchar(20)
    DECLARE @MJComponents_ApplicationID_ApprovalComments nvarchar(MAX)
    DECLARE @MJComponents_ApplicationID_ApprovedByUserID uniqueidentifier
    DECLARE @MJComponents_ApplicationID_ApprovedAt datetimeoffset
    DECLARE @MJComponents_ApplicationID_ApprovedFingerprint nvarchar(100)
    DECLARE @MJComponents_ApplicationID_ApplicationID uniqueidentifier
    DECLARE @MJComponents_ApplicationID_DriverClass nvarchar(255)
    DECLARE @MJComponents_ApplicationID_ExecutionMode nvarchar(20)
    DECLARE @MJComponents_ApplicationID_Icon nvarchar(100)
    DECLARE @MJComponents_ApplicationID_Category nvarchar(100)
    DECLARE @MJComponents_ApplicationID_SupportedSurfaces nvarchar(255)
    DECLARE cascade_update_MJComponents_ApplicationID_cursor CURSOR FOR
        SELECT [ID], [Namespace], [Name], [Version], [VersionSequence], [Title], [Description], [Type], [Status], [DeveloperName], [DeveloperEmail], [DeveloperOrganization], [SourceRegistryID], [ReplicatedAt], [LastSyncedAt], [Specification], [FunctionalRequirements], [TechnicalDesign], [FunctionalRequirementsVector], [TechnicalDesignVector], [HasCustomProps], [HasCustomEvents], [RequiresData], [DependencyCount], [TechnicalDesignVectorEmbeddingModelID], [FunctionalRequirementsVectorEmbeddingModelID], [HasRequiredCustomProps], [FunctionalRequirementsVectorBinary], [TechnicalDesignVectorBinary], [ApprovalStatus], [ApprovalComments], [ApprovedByUserID], [ApprovedAt], [ApprovedFingerprint], [ApplicationID], [DriverClass], [ExecutionMode], [Icon], [Category], [SupportedSurfaces]
        FROM [${flyway:defaultSchema}].[Component]
        WHERE [ApplicationID] = @ID

    OPEN cascade_update_MJComponents_ApplicationID_cursor
    FETCH NEXT FROM cascade_update_MJComponents_ApplicationID_cursor INTO @MJComponents_ApplicationIDID, @MJComponents_ApplicationID_Namespace, @MJComponents_ApplicationID_Name, @MJComponents_ApplicationID_Version, @MJComponents_ApplicationID_VersionSequence, @MJComponents_ApplicationID_Title, @MJComponents_ApplicationID_Description, @MJComponents_ApplicationID_Type, @MJComponents_ApplicationID_Status, @MJComponents_ApplicationID_DeveloperName, @MJComponents_ApplicationID_DeveloperEmail, @MJComponents_ApplicationID_DeveloperOrganization, @MJComponents_ApplicationID_SourceRegistryID, @MJComponents_ApplicationID_ReplicatedAt, @MJComponents_ApplicationID_LastSyncedAt, @MJComponents_ApplicationID_Specification, @MJComponents_ApplicationID_FunctionalRequirements, @MJComponents_ApplicationID_TechnicalDesign, @MJComponents_ApplicationID_FunctionalRequirementsVector, @MJComponents_ApplicationID_TechnicalDesignVector, @MJComponents_ApplicationID_HasCustomProps, @MJComponents_ApplicationID_HasCustomEvents, @MJComponents_ApplicationID_RequiresData, @MJComponents_ApplicationID_DependencyCount, @MJComponents_ApplicationID_TechnicalDesignVectorEmbeddingModelID, @MJComponents_ApplicationID_FunctionalRequirementsVectorEmbeddingModelID, @MJComponents_ApplicationID_HasRequiredCustomProps, @MJComponents_ApplicationID_FunctionalRequirementsVectorBinary, @MJComponents_ApplicationID_TechnicalDesignVectorBinary, @MJComponents_ApplicationID_ApprovalStatus, @MJComponents_ApplicationID_ApprovalComments, @MJComponents_ApplicationID_ApprovedByUserID, @MJComponents_ApplicationID_ApprovedAt, @MJComponents_ApplicationID_ApprovedFingerprint, @MJComponents_ApplicationID_ApplicationID, @MJComponents_ApplicationID_DriverClass, @MJComponents_ApplicationID_ExecutionMode, @MJComponents_ApplicationID_Icon, @MJComponents_ApplicationID_Category, @MJComponents_ApplicationID_SupportedSurfaces

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJComponents_ApplicationID_ApplicationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateComponent] @ID = @MJComponents_ApplicationIDID, @Namespace = @MJComponents_ApplicationID_Namespace, @Name = @MJComponents_ApplicationID_Name, @Version = @MJComponents_ApplicationID_Version, @VersionSequence = @MJComponents_ApplicationID_VersionSequence, @Title = @MJComponents_ApplicationID_Title, @Description = @MJComponents_ApplicationID_Description, @Type = @MJComponents_ApplicationID_Type, @Status = @MJComponents_ApplicationID_Status, @DeveloperName = @MJComponents_ApplicationID_DeveloperName, @DeveloperEmail = @MJComponents_ApplicationID_DeveloperEmail, @DeveloperOrganization = @MJComponents_ApplicationID_DeveloperOrganization, @SourceRegistryID = @MJComponents_ApplicationID_SourceRegistryID, @ReplicatedAt = @MJComponents_ApplicationID_ReplicatedAt, @LastSyncedAt = @MJComponents_ApplicationID_LastSyncedAt, @Specification = @MJComponents_ApplicationID_Specification, @FunctionalRequirements = @MJComponents_ApplicationID_FunctionalRequirements, @TechnicalDesign = @MJComponents_ApplicationID_TechnicalDesign, @FunctionalRequirementsVector = @MJComponents_ApplicationID_FunctionalRequirementsVector, @TechnicalDesignVector = @MJComponents_ApplicationID_TechnicalDesignVector, @HasCustomProps = @MJComponents_ApplicationID_HasCustomProps, @HasCustomEvents = @MJComponents_ApplicationID_HasCustomEvents, @RequiresData = @MJComponents_ApplicationID_RequiresData, @DependencyCount = @MJComponents_ApplicationID_DependencyCount, @TechnicalDesignVectorEmbeddingModelID = @MJComponents_ApplicationID_TechnicalDesignVectorEmbeddingModelID, @FunctionalRequirementsVectorEmbeddingModelID = @MJComponents_ApplicationID_FunctionalRequirementsVectorEmbeddingModelID, @HasRequiredCustomProps = @MJComponents_ApplicationID_HasRequiredCustomProps, @FunctionalRequirementsVectorBinary = @MJComponents_ApplicationID_FunctionalRequirementsVectorBinary, @TechnicalDesignVectorBinary = @MJComponents_ApplicationID_TechnicalDesignVectorBinary, @ApprovalStatus = @MJComponents_ApplicationID_ApprovalStatus, @ApprovalComments = @MJComponents_ApplicationID_ApprovalComments, @ApprovedByUserID = @MJComponents_ApplicationID_ApprovedByUserID, @ApprovedAt = @MJComponents_ApplicationID_ApprovedAt, @ApprovedFingerprint = @MJComponents_ApplicationID_ApprovedFingerprint, @ApplicationID_Clear = 1, @ApplicationID = @MJComponents_ApplicationID_ApplicationID, @DriverClass = @MJComponents_ApplicationID_DriverClass, @ExecutionMode = @MJComponents_ApplicationID_ExecutionMode, @Icon = @MJComponents_ApplicationID_Icon, @Category = @MJComponents_ApplicationID_Category, @SupportedSurfaces = @MJComponents_ApplicationID_SupportedSurfaces

        FETCH NEXT FROM cascade_update_MJComponents_ApplicationID_cursor INTO @MJComponents_ApplicationIDID, @MJComponents_ApplicationID_Namespace, @MJComponents_ApplicationID_Name, @MJComponents_ApplicationID_Version, @MJComponents_ApplicationID_VersionSequence, @MJComponents_ApplicationID_Title, @MJComponents_ApplicationID_Description, @MJComponents_ApplicationID_Type, @MJComponents_ApplicationID_Status, @MJComponents_ApplicationID_DeveloperName, @MJComponents_ApplicationID_DeveloperEmail, @MJComponents_ApplicationID_DeveloperOrganization, @MJComponents_ApplicationID_SourceRegistryID, @MJComponents_ApplicationID_ReplicatedAt, @MJComponents_ApplicationID_LastSyncedAt, @MJComponents_ApplicationID_Specification, @MJComponents_ApplicationID_FunctionalRequirements, @MJComponents_ApplicationID_TechnicalDesign, @MJComponents_ApplicationID_FunctionalRequirementsVector, @MJComponents_ApplicationID_TechnicalDesignVector, @MJComponents_ApplicationID_HasCustomProps, @MJComponents_ApplicationID_HasCustomEvents, @MJComponents_ApplicationID_RequiresData, @MJComponents_ApplicationID_DependencyCount, @MJComponents_ApplicationID_TechnicalDesignVectorEmbeddingModelID, @MJComponents_ApplicationID_FunctionalRequirementsVectorEmbeddingModelID, @MJComponents_ApplicationID_HasRequiredCustomProps, @MJComponents_ApplicationID_FunctionalRequirementsVectorBinary, @MJComponents_ApplicationID_TechnicalDesignVectorBinary, @MJComponents_ApplicationID_ApprovalStatus, @MJComponents_ApplicationID_ApprovalComments, @MJComponents_ApplicationID_ApprovedByUserID, @MJComponents_ApplicationID_ApprovedAt, @MJComponents_ApplicationID_ApprovedFingerprint, @MJComponents_ApplicationID_ApplicationID, @MJComponents_ApplicationID_DriverClass, @MJComponents_ApplicationID_ExecutionMode, @MJComponents_ApplicationID_Icon, @MJComponents_ApplicationID_Category, @MJComponents_ApplicationID_SupportedSurfaces
    END

    CLOSE cascade_update_MJComponents_ApplicationID_cursor
    DEALLOCATE cascade_update_MJComponents_ApplicationID_cursor
    
    -- Cascade delete from ConversationWidgetInstance using cursor to call spDeleteConversationWidgetInstance
    DECLARE @MJConversationWidgetInstances_ApplicationIDID uniqueidentifier
    DECLARE cascade_delete_MJConversationWidgetInstances_ApplicationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[ConversationWidgetInstance]
        WHERE [ApplicationID] = @ID
    
    OPEN cascade_delete_MJConversationWidgetInstances_ApplicationID_cursor
    FETCH NEXT FROM cascade_delete_MJConversationWidgetInstances_ApplicationID_cursor INTO @MJConversationWidgetInstances_ApplicationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteConversationWidgetInstance] @ID = @MJConversationWidgetInstances_ApplicationIDID
        
        FETCH NEXT FROM cascade_delete_MJConversationWidgetInstances_ApplicationID_cursor INTO @MJConversationWidgetInstances_ApplicationIDID
    END
    
    CLOSE cascade_delete_MJConversationWidgetInstances_ApplicationID_cursor
    DEALLOCATE cascade_delete_MJConversationWidgetInstances_ApplicationID_cursor
    
    -- Cascade update on Conversation using cursor to call spUpdateConversation
    DECLARE @MJConversations_ApplicationIDID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_UserID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_ExternalID nvarchar(500)
    DECLARE @MJConversations_ApplicationID_Name nvarchar(255)
    DECLARE @MJConversations_ApplicationID_Description nvarchar(MAX)
    DECLARE @MJConversations_ApplicationID_IsArchived bit
    DECLARE @MJConversations_ApplicationID_LinkedEntityID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_LinkedRecordID nvarchar(500)
    DECLARE @MJConversations_ApplicationID_DataContextID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_Status nvarchar(20)
    DECLARE @MJConversations_ApplicationID_EnvironmentID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_ProjectID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_IsPinned bit
    DECLARE @MJConversations_ApplicationID_TestRunID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_ApplicationScope nvarchar(20)
    DECLARE @MJConversations_ApplicationID_ApplicationID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_DefaultAgentID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_AdditionalData nvarchar(MAX)
    DECLARE @MJConversations_ApplicationID_RecordingFileID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_EgressID nvarchar(255)
    DECLARE @MJConversations_ApplicationID_VisitorKey nvarchar(255)
    DECLARE @MJConversations_ApplicationID_LastConversationID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_AnchorType nvarchar(30)
    DECLARE @MJConversations_ApplicationID_AnchorKey nvarchar(255)
    DECLARE @MJConversations_ApplicationID_AnchorMetadata nvarchar(MAX)
    DECLARE @MJConversations_ApplicationID_IsResolved bit
    DECLARE @MJConversations_ApplicationID_ResolvedByUserID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_ResolvedAt datetimeoffset
    DECLARE @MJConversations_ApplicationID_TypeID uniqueidentifier
    DECLARE @MJConversations_ApplicationID_ParentID uniqueidentifier
    DECLARE cascade_update_MJConversations_ApplicationID_cursor CURSOR FOR
        SELECT [ID], [UserID], [ExternalID], [Name], [Description], [IsArchived], [LinkedEntityID], [LinkedRecordID], [DataContextID], [Status], [EnvironmentID], [ProjectID], [IsPinned], [TestRunID], [ApplicationScope], [ApplicationID], [DefaultAgentID], [AdditionalData], [RecordingFileID], [EgressID], [VisitorKey], [LastConversationID], [AnchorType], [AnchorKey], [AnchorMetadata], [IsResolved], [ResolvedByUserID], [ResolvedAt], [TypeID], [ParentID]
        FROM [${flyway:defaultSchema}].[Conversation]
        WHERE [ApplicationID] = @ID

    OPEN cascade_update_MJConversations_ApplicationID_cursor
    FETCH NEXT FROM cascade_update_MJConversations_ApplicationID_cursor INTO @MJConversations_ApplicationIDID, @MJConversations_ApplicationID_UserID, @MJConversations_ApplicationID_ExternalID, @MJConversations_ApplicationID_Name, @MJConversations_ApplicationID_Description, @MJConversations_ApplicationID_IsArchived, @MJConversations_ApplicationID_LinkedEntityID, @MJConversations_ApplicationID_LinkedRecordID, @MJConversations_ApplicationID_DataContextID, @MJConversations_ApplicationID_Status, @MJConversations_ApplicationID_EnvironmentID, @MJConversations_ApplicationID_ProjectID, @MJConversations_ApplicationID_IsPinned, @MJConversations_ApplicationID_TestRunID, @MJConversations_ApplicationID_ApplicationScope, @MJConversations_ApplicationID_ApplicationID, @MJConversations_ApplicationID_DefaultAgentID, @MJConversations_ApplicationID_AdditionalData, @MJConversations_ApplicationID_RecordingFileID, @MJConversations_ApplicationID_EgressID, @MJConversations_ApplicationID_VisitorKey, @MJConversations_ApplicationID_LastConversationID, @MJConversations_ApplicationID_AnchorType, @MJConversations_ApplicationID_AnchorKey, @MJConversations_ApplicationID_AnchorMetadata, @MJConversations_ApplicationID_IsResolved, @MJConversations_ApplicationID_ResolvedByUserID, @MJConversations_ApplicationID_ResolvedAt, @MJConversations_ApplicationID_TypeID, @MJConversations_ApplicationID_ParentID

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJConversations_ApplicationID_ApplicationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateConversation] @ID = @MJConversations_ApplicationIDID, @UserID = @MJConversations_ApplicationID_UserID, @ExternalID = @MJConversations_ApplicationID_ExternalID, @Name = @MJConversations_ApplicationID_Name, @Description = @MJConversations_ApplicationID_Description, @IsArchived = @MJConversations_ApplicationID_IsArchived, @LinkedEntityID = @MJConversations_ApplicationID_LinkedEntityID, @LinkedRecordID = @MJConversations_ApplicationID_LinkedRecordID, @DataContextID = @MJConversations_ApplicationID_DataContextID, @Status = @MJConversations_ApplicationID_Status, @EnvironmentID = @MJConversations_ApplicationID_EnvironmentID, @ProjectID = @MJConversations_ApplicationID_ProjectID, @IsPinned = @MJConversations_ApplicationID_IsPinned, @TestRunID = @MJConversations_ApplicationID_TestRunID, @ApplicationScope = @MJConversations_ApplicationID_ApplicationScope, @ApplicationID_Clear = 1, @ApplicationID = @MJConversations_ApplicationID_ApplicationID, @DefaultAgentID = @MJConversations_ApplicationID_DefaultAgentID, @AdditionalData = @MJConversations_ApplicationID_AdditionalData, @RecordingFileID = @MJConversations_ApplicationID_RecordingFileID, @EgressID = @MJConversations_ApplicationID_EgressID, @VisitorKey = @MJConversations_ApplicationID_VisitorKey, @LastConversationID = @MJConversations_ApplicationID_LastConversationID, @AnchorType = @MJConversations_ApplicationID_AnchorType, @AnchorKey = @MJConversations_ApplicationID_AnchorKey, @AnchorMetadata = @MJConversations_ApplicationID_AnchorMetadata, @IsResolved = @MJConversations_ApplicationID_IsResolved, @ResolvedByUserID = @MJConversations_ApplicationID_ResolvedByUserID, @ResolvedAt = @MJConversations_ApplicationID_ResolvedAt, @TypeID = @MJConversations_ApplicationID_TypeID, @ParentID = @MJConversations_ApplicationID_ParentID

        FETCH NEXT FROM cascade_update_MJConversations_ApplicationID_cursor INTO @MJConversations_ApplicationIDID, @MJConversations_ApplicationID_UserID, @MJConversations_ApplicationID_ExternalID, @MJConversations_ApplicationID_Name, @MJConversations_ApplicationID_Description, @MJConversations_ApplicationID_IsArchived, @MJConversations_ApplicationID_LinkedEntityID, @MJConversations_ApplicationID_LinkedRecordID, @MJConversations_ApplicationID_DataContextID, @MJConversations_ApplicationID_Status, @MJConversations_ApplicationID_EnvironmentID, @MJConversations_ApplicationID_ProjectID, @MJConversations_ApplicationID_IsPinned, @MJConversations_ApplicationID_TestRunID, @MJConversations_ApplicationID_ApplicationScope, @MJConversations_ApplicationID_ApplicationID, @MJConversations_ApplicationID_DefaultAgentID, @MJConversations_ApplicationID_AdditionalData, @MJConversations_ApplicationID_RecordingFileID, @MJConversations_ApplicationID_EgressID, @MJConversations_ApplicationID_VisitorKey, @MJConversations_ApplicationID_LastConversationID, @MJConversations_ApplicationID_AnchorType, @MJConversations_ApplicationID_AnchorKey, @MJConversations_ApplicationID_AnchorMetadata, @MJConversations_ApplicationID_IsResolved, @MJConversations_ApplicationID_ResolvedByUserID, @MJConversations_ApplicationID_ResolvedAt, @MJConversations_ApplicationID_TypeID, @MJConversations_ApplicationID_ParentID
    END

    CLOSE cascade_update_MJConversations_ApplicationID_cursor
    DEALLOCATE cascade_update_MJConversations_ApplicationID_cursor
    
    -- Cascade delete from DashboardUserPreference using cursor to call spDeleteDashboardUserPreference
    DECLARE @MJDashboardUserPreferences_ApplicationIDID uniqueidentifier
    DECLARE cascade_delete_MJDashboardUserPreferences_ApplicationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[DashboardUserPreference]
        WHERE [ApplicationID] = @ID
    
    OPEN cascade_delete_MJDashboardUserPreferences_ApplicationID_cursor
    FETCH NEXT FROM cascade_delete_MJDashboardUserPreferences_ApplicationID_cursor INTO @MJDashboardUserPreferences_ApplicationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteDashboardUserPreference] @ID = @MJDashboardUserPreferences_ApplicationIDID
        
        FETCH NEXT FROM cascade_delete_MJDashboardUserPreferences_ApplicationID_cursor INTO @MJDashboardUserPreferences_ApplicationIDID
    END
    
    CLOSE cascade_delete_MJDashboardUserPreferences_ApplicationID_cursor
    DEALLOCATE cascade_delete_MJDashboardUserPreferences_ApplicationID_cursor
    
    -- Cascade update on Dashboard using cursor to call spUpdateDashboard
    DECLARE @MJDashboards_ApplicationIDID uniqueidentifier
    DECLARE @MJDashboards_ApplicationID_Name nvarchar(255)
    DECLARE @MJDashboards_ApplicationID_Description nvarchar(MAX)
    DECLARE @MJDashboards_ApplicationID_UserID uniqueidentifier
    DECLARE @MJDashboards_ApplicationID_CategoryID uniqueidentifier
    DECLARE @MJDashboards_ApplicationID_UIConfigDetails nvarchar(MAX)
    DECLARE @MJDashboards_ApplicationID_Type nvarchar(20)
    DECLARE @MJDashboards_ApplicationID_Thumbnail nvarchar(MAX)
    DECLARE @MJDashboards_ApplicationID_Scope nvarchar(20)
    DECLARE @MJDashboards_ApplicationID_ApplicationID uniqueidentifier
    DECLARE @MJDashboards_ApplicationID_DriverClass nvarchar(255)
    DECLARE @MJDashboards_ApplicationID_Code nvarchar(255)
    DECLARE @MJDashboards_ApplicationID_EnvironmentID uniqueidentifier
    DECLARE @MJDashboards_ApplicationID_ApprovalStatus nvarchar(20)
    DECLARE @MJDashboards_ApplicationID_ApprovalComments nvarchar(MAX)
    DECLARE @MJDashboards_ApplicationID_ApprovedByUserID uniqueidentifier
    DECLARE @MJDashboards_ApplicationID_ApprovedAt datetimeoffset
    DECLARE @MJDashboards_ApplicationID_ApprovedFingerprint nvarchar(100)
    DECLARE cascade_update_MJDashboards_ApplicationID_cursor CURSOR FOR
        SELECT [ID], [Name], [Description], [UserID], [CategoryID], [UIConfigDetails], [Type], [Thumbnail], [Scope], [ApplicationID], [DriverClass], [Code], [EnvironmentID], [ApprovalStatus], [ApprovalComments], [ApprovedByUserID], [ApprovedAt], [ApprovedFingerprint]
        FROM [${flyway:defaultSchema}].[Dashboard]
        WHERE [ApplicationID] = @ID

    OPEN cascade_update_MJDashboards_ApplicationID_cursor
    FETCH NEXT FROM cascade_update_MJDashboards_ApplicationID_cursor INTO @MJDashboards_ApplicationIDID, @MJDashboards_ApplicationID_Name, @MJDashboards_ApplicationID_Description, @MJDashboards_ApplicationID_UserID, @MJDashboards_ApplicationID_CategoryID, @MJDashboards_ApplicationID_UIConfigDetails, @MJDashboards_ApplicationID_Type, @MJDashboards_ApplicationID_Thumbnail, @MJDashboards_ApplicationID_Scope, @MJDashboards_ApplicationID_ApplicationID, @MJDashboards_ApplicationID_DriverClass, @MJDashboards_ApplicationID_Code, @MJDashboards_ApplicationID_EnvironmentID, @MJDashboards_ApplicationID_ApprovalStatus, @MJDashboards_ApplicationID_ApprovalComments, @MJDashboards_ApplicationID_ApprovedByUserID, @MJDashboards_ApplicationID_ApprovedAt, @MJDashboards_ApplicationID_ApprovedFingerprint

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJDashboards_ApplicationID_ApplicationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateDashboard] @ID = @MJDashboards_ApplicationIDID, @Name = @MJDashboards_ApplicationID_Name, @Description = @MJDashboards_ApplicationID_Description, @UserID = @MJDashboards_ApplicationID_UserID, @CategoryID = @MJDashboards_ApplicationID_CategoryID, @UIConfigDetails = @MJDashboards_ApplicationID_UIConfigDetails, @Type = @MJDashboards_ApplicationID_Type, @Thumbnail = @MJDashboards_ApplicationID_Thumbnail, @Scope = @MJDashboards_ApplicationID_Scope, @ApplicationID_Clear = 1, @ApplicationID = @MJDashboards_ApplicationID_ApplicationID, @DriverClass = @MJDashboards_ApplicationID_DriverClass, @Code = @MJDashboards_ApplicationID_Code, @EnvironmentID = @MJDashboards_ApplicationID_EnvironmentID, @ApprovalStatus = @MJDashboards_ApplicationID_ApprovalStatus, @ApprovalComments = @MJDashboards_ApplicationID_ApprovalComments, @ApprovedByUserID = @MJDashboards_ApplicationID_ApprovedByUserID, @ApprovedAt = @MJDashboards_ApplicationID_ApprovedAt, @ApprovedFingerprint = @MJDashboards_ApplicationID_ApprovedFingerprint

        FETCH NEXT FROM cascade_update_MJDashboards_ApplicationID_cursor INTO @MJDashboards_ApplicationIDID, @MJDashboards_ApplicationID_Name, @MJDashboards_ApplicationID_Description, @MJDashboards_ApplicationID_UserID, @MJDashboards_ApplicationID_CategoryID, @MJDashboards_ApplicationID_UIConfigDetails, @MJDashboards_ApplicationID_Type, @MJDashboards_ApplicationID_Thumbnail, @MJDashboards_ApplicationID_Scope, @MJDashboards_ApplicationID_ApplicationID, @MJDashboards_ApplicationID_DriverClass, @MJDashboards_ApplicationID_Code, @MJDashboards_ApplicationID_EnvironmentID, @MJDashboards_ApplicationID_ApprovalStatus, @MJDashboards_ApplicationID_ApprovalComments, @MJDashboards_ApplicationID_ApprovedByUserID, @MJDashboards_ApplicationID_ApprovedAt, @MJDashboards_ApplicationID_ApprovedFingerprint
    END

    CLOSE cascade_update_MJDashboards_ApplicationID_cursor
    DEALLOCATE cascade_update_MJDashboards_ApplicationID_cursor
    
    -- Cascade delete from MagicLinkInviteApplication using cursor to call spDeleteMagicLinkInviteApplication
    DECLARE @MJMagicLinkInviteApplications_ApplicationIDID uniqueidentifier
    DECLARE cascade_delete_MJMagicLinkInviteApplications_ApplicationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[MagicLinkInviteApplication]
        WHERE [ApplicationID] = @ID
    
    OPEN cascade_delete_MJMagicLinkInviteApplications_ApplicationID_cursor
    FETCH NEXT FROM cascade_delete_MJMagicLinkInviteApplications_ApplicationID_cursor INTO @MJMagicLinkInviteApplications_ApplicationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteMagicLinkInviteApplication] @ID = @MJMagicLinkInviteApplications_ApplicationIDID
        
        FETCH NEXT FROM cascade_delete_MJMagicLinkInviteApplications_ApplicationID_cursor INTO @MJMagicLinkInviteApplications_ApplicationIDID
    END
    
    CLOSE cascade_delete_MJMagicLinkInviteApplications_ApplicationID_cursor
    DEALLOCATE cascade_delete_MJMagicLinkInviteApplications_ApplicationID_cursor
    
    -- Cascade delete from MagicLinkInvite using cursor to call spDeleteMagicLinkInvite
    DECLARE @MJMagicLinkInvites_ApplicationIDID uniqueidentifier
    DECLARE cascade_delete_MJMagicLinkInvites_ApplicationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[MagicLinkInvite]
        WHERE [ApplicationID] = @ID
    
    OPEN cascade_delete_MJMagicLinkInvites_ApplicationID_cursor
    FETCH NEXT FROM cascade_delete_MJMagicLinkInvites_ApplicationID_cursor INTO @MJMagicLinkInvites_ApplicationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteMagicLinkInvite] @ID = @MJMagicLinkInvites_ApplicationIDID
        
        FETCH NEXT FROM cascade_delete_MJMagicLinkInvites_ApplicationID_cursor INTO @MJMagicLinkInvites_ApplicationIDID
    END
    
    CLOSE cascade_delete_MJMagicLinkInvites_ApplicationID_cursor
    DEALLOCATE cascade_delete_MJMagicLinkInvites_ApplicationID_cursor
    
    -- Cascade delete from MetadataOverride using cursor to call spDeleteMetadataOverride
    DECLARE @MJMetadataOverrides_ApplicationIDID uniqueidentifier
    DECLARE cascade_delete_MJMetadataOverrides_ApplicationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[MetadataOverride]
        WHERE [ApplicationID] = @ID
    
    OPEN cascade_delete_MJMetadataOverrides_ApplicationID_cursor
    FETCH NEXT FROM cascade_delete_MJMetadataOverrides_ApplicationID_cursor INTO @MJMetadataOverrides_ApplicationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteMetadataOverride] @ID = @MJMetadataOverrides_ApplicationIDID
        
        FETCH NEXT FROM cascade_delete_MJMetadataOverrides_ApplicationID_cursor INTO @MJMetadataOverrides_ApplicationIDID
    END
    
    CLOSE cascade_delete_MJMetadataOverrides_ApplicationID_cursor
    DEALLOCATE cascade_delete_MJMetadataOverrides_ApplicationID_cursor
    
    -- Cascade update on RemoteOperation using cursor to call spUpdateRemoteOperation
    DECLARE @MJRemoteOperations_ApplicationIDID uniqueidentifier
    DECLARE @MJRemoteOperations_ApplicationID_Name nvarchar(255)
    DECLARE @MJRemoteOperations_ApplicationID_OperationKey nvarchar(255)
    DECLARE @MJRemoteOperations_ApplicationID_CategoryID uniqueidentifier
    DECLARE @MJRemoteOperations_ApplicationID_Description nvarchar(MAX)
    DECLARE @MJRemoteOperations_ApplicationID_InputTypeName nvarchar(255)
    DECLARE @MJRemoteOperations_ApplicationID_InputTypeDefinition nvarchar(MAX)
    DECLARE @MJRemoteOperations_ApplicationID_InputTypeIsArray bit
    DECLARE @MJRemoteOperations_ApplicationID_OutputTypeName nvarchar(255)
    DECLARE @MJRemoteOperations_ApplicationID_OutputTypeDefinition nvarchar(MAX)
    DECLARE @MJRemoteOperations_ApplicationID_OutputTypeIsArray bit
    DECLARE @MJRemoteOperations_ApplicationID_ExecutionMode nvarchar(20)
    DECLARE @MJRemoteOperations_ApplicationID_RequiredScope nvarchar(255)
    DECLARE @MJRemoteOperations_ApplicationID_RequiresSystemUser bit
    DECLARE @MJRemoteOperations_ApplicationID_GenerationType nvarchar(20)
    DECLARE @MJRemoteOperations_ApplicationID_Code nvarchar(MAX)
    DECLARE @MJRemoteOperations_ApplicationID_CodeApprovalStatus nvarchar(20)
    DECLARE @MJRemoteOperations_ApplicationID_CodeApprovedByUserID uniqueidentifier
    DECLARE @MJRemoteOperations_ApplicationID_CodeApprovedAt datetimeoffset
    DECLARE @MJRemoteOperations_ApplicationID_ContractFingerprint nvarchar(100)
    DECLARE @MJRemoteOperations_ApplicationID_Status nvarchar(20)
    DECLARE @MJRemoteOperations_ApplicationID_CacheTTLSeconds int
    DECLARE @MJRemoteOperations_ApplicationID_TimeoutMS int
    DECLARE @MJRemoteOperations_ApplicationID_MaxConcurrency int
    DECLARE @MJRemoteOperations_ApplicationID_CodeLocked bit
    DECLARE @MJRemoteOperations_ApplicationID_CodeComments nvarchar(MAX)
    DECLARE @MJRemoteOperations_ApplicationID_Libraries nvarchar(MAX)
    DECLARE @MJRemoteOperations_ApplicationID_ExposureTier nvarchar(30)
    DECLARE @MJRemoteOperations_ApplicationID_ApplicationID uniqueidentifier
    DECLARE @MJRemoteOperations_ApplicationID_AuthorizationID uniqueidentifier
    DECLARE @MJRemoteOperations_ApplicationID_AllowedPrincipalClasses nvarchar(200)
    DECLARE @MJRemoteOperations_ApplicationID_SideEffectClass nvarchar(20)
    DECLARE @MJRemoteOperations_ApplicationID_MaxCallsPerMinute int
    DECLARE @MJRemoteOperations_ApplicationID_MaxInputBytes int
    DECLARE @MJRemoteOperations_ApplicationID_DefaultAuditLevel nvarchar(20)
    DECLARE @MJRemoteOperations_ApplicationID_OperatorExposureOverride nvarchar(30)
    DECLARE @MJRemoteOperations_ApplicationID_OperatorIsInvokableOverride bit
    DECLARE @MJRemoteOperations_ApplicationID_OperatorMaxCallsPerMinuteOverride int
    DECLARE cascade_update_MJRemoteOperations_ApplicationID_cursor CURSOR FOR
        SELECT [ID], [Name], [OperationKey], [CategoryID], [Description], [InputTypeName], [InputTypeDefinition], [InputTypeIsArray], [OutputTypeName], [OutputTypeDefinition], [OutputTypeIsArray], [ExecutionMode], [RequiredScope], [RequiresSystemUser], [GenerationType], [Code], [CodeApprovalStatus], [CodeApprovedByUserID], [CodeApprovedAt], [ContractFingerprint], [Status], [CacheTTLSeconds], [TimeoutMS], [MaxConcurrency], [CodeLocked], [CodeComments], [Libraries], [ExposureTier], [ApplicationID], [AuthorizationID], [AllowedPrincipalClasses], [SideEffectClass], [MaxCallsPerMinute], [MaxInputBytes], [DefaultAuditLevel], [OperatorExposureOverride], [OperatorIsInvokableOverride], [OperatorMaxCallsPerMinuteOverride]
        FROM [${flyway:defaultSchema}].[RemoteOperation]
        WHERE [ApplicationID] = @ID

    OPEN cascade_update_MJRemoteOperations_ApplicationID_cursor
    FETCH NEXT FROM cascade_update_MJRemoteOperations_ApplicationID_cursor INTO @MJRemoteOperations_ApplicationIDID, @MJRemoteOperations_ApplicationID_Name, @MJRemoteOperations_ApplicationID_OperationKey, @MJRemoteOperations_ApplicationID_CategoryID, @MJRemoteOperations_ApplicationID_Description, @MJRemoteOperations_ApplicationID_InputTypeName, @MJRemoteOperations_ApplicationID_InputTypeDefinition, @MJRemoteOperations_ApplicationID_InputTypeIsArray, @MJRemoteOperations_ApplicationID_OutputTypeName, @MJRemoteOperations_ApplicationID_OutputTypeDefinition, @MJRemoteOperations_ApplicationID_OutputTypeIsArray, @MJRemoteOperations_ApplicationID_ExecutionMode, @MJRemoteOperations_ApplicationID_RequiredScope, @MJRemoteOperations_ApplicationID_RequiresSystemUser, @MJRemoteOperations_ApplicationID_GenerationType, @MJRemoteOperations_ApplicationID_Code, @MJRemoteOperations_ApplicationID_CodeApprovalStatus, @MJRemoteOperations_ApplicationID_CodeApprovedByUserID, @MJRemoteOperations_ApplicationID_CodeApprovedAt, @MJRemoteOperations_ApplicationID_ContractFingerprint, @MJRemoteOperations_ApplicationID_Status, @MJRemoteOperations_ApplicationID_CacheTTLSeconds, @MJRemoteOperations_ApplicationID_TimeoutMS, @MJRemoteOperations_ApplicationID_MaxConcurrency, @MJRemoteOperations_ApplicationID_CodeLocked, @MJRemoteOperations_ApplicationID_CodeComments, @MJRemoteOperations_ApplicationID_Libraries, @MJRemoteOperations_ApplicationID_ExposureTier, @MJRemoteOperations_ApplicationID_ApplicationID, @MJRemoteOperations_ApplicationID_AuthorizationID, @MJRemoteOperations_ApplicationID_AllowedPrincipalClasses, @MJRemoteOperations_ApplicationID_SideEffectClass, @MJRemoteOperations_ApplicationID_MaxCallsPerMinute, @MJRemoteOperations_ApplicationID_MaxInputBytes, @MJRemoteOperations_ApplicationID_DefaultAuditLevel, @MJRemoteOperations_ApplicationID_OperatorExposureOverride, @MJRemoteOperations_ApplicationID_OperatorIsInvokableOverride, @MJRemoteOperations_ApplicationID_OperatorMaxCallsPerMinuteOverride

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJRemoteOperations_ApplicationID_ApplicationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateRemoteOperation] @ID = @MJRemoteOperations_ApplicationIDID, @Name = @MJRemoteOperations_ApplicationID_Name, @OperationKey = @MJRemoteOperations_ApplicationID_OperationKey, @CategoryID = @MJRemoteOperations_ApplicationID_CategoryID, @Description = @MJRemoteOperations_ApplicationID_Description, @InputTypeName = @MJRemoteOperations_ApplicationID_InputTypeName, @InputTypeDefinition = @MJRemoteOperations_ApplicationID_InputTypeDefinition, @InputTypeIsArray = @MJRemoteOperations_ApplicationID_InputTypeIsArray, @OutputTypeName = @MJRemoteOperations_ApplicationID_OutputTypeName, @OutputTypeDefinition = @MJRemoteOperations_ApplicationID_OutputTypeDefinition, @OutputTypeIsArray = @MJRemoteOperations_ApplicationID_OutputTypeIsArray, @ExecutionMode = @MJRemoteOperations_ApplicationID_ExecutionMode, @RequiredScope = @MJRemoteOperations_ApplicationID_RequiredScope, @RequiresSystemUser = @MJRemoteOperations_ApplicationID_RequiresSystemUser, @GenerationType = @MJRemoteOperations_ApplicationID_GenerationType, @Code = @MJRemoteOperations_ApplicationID_Code, @CodeApprovalStatus = @MJRemoteOperations_ApplicationID_CodeApprovalStatus, @CodeApprovedByUserID = @MJRemoteOperations_ApplicationID_CodeApprovedByUserID, @CodeApprovedAt = @MJRemoteOperations_ApplicationID_CodeApprovedAt, @ContractFingerprint = @MJRemoteOperations_ApplicationID_ContractFingerprint, @Status = @MJRemoteOperations_ApplicationID_Status, @CacheTTLSeconds = @MJRemoteOperations_ApplicationID_CacheTTLSeconds, @TimeoutMS = @MJRemoteOperations_ApplicationID_TimeoutMS, @MaxConcurrency = @MJRemoteOperations_ApplicationID_MaxConcurrency, @CodeLocked = @MJRemoteOperations_ApplicationID_CodeLocked, @CodeComments = @MJRemoteOperations_ApplicationID_CodeComments, @Libraries = @MJRemoteOperations_ApplicationID_Libraries, @ExposureTier = @MJRemoteOperations_ApplicationID_ExposureTier, @ApplicationID_Clear = 1, @ApplicationID = @MJRemoteOperations_ApplicationID_ApplicationID, @AuthorizationID = @MJRemoteOperations_ApplicationID_AuthorizationID, @AllowedPrincipalClasses = @MJRemoteOperations_ApplicationID_AllowedPrincipalClasses, @SideEffectClass = @MJRemoteOperations_ApplicationID_SideEffectClass, @MaxCallsPerMinute = @MJRemoteOperations_ApplicationID_MaxCallsPerMinute, @MaxInputBytes = @MJRemoteOperations_ApplicationID_MaxInputBytes, @DefaultAuditLevel = @MJRemoteOperations_ApplicationID_DefaultAuditLevel, @OperatorExposureOverride = @MJRemoteOperations_ApplicationID_OperatorExposureOverride, @OperatorIsInvokableOverride = @MJRemoteOperations_ApplicationID_OperatorIsInvokableOverride, @OperatorMaxCallsPerMinuteOverride = @MJRemoteOperations_ApplicationID_OperatorMaxCallsPerMinuteOverride

        FETCH NEXT FROM cascade_update_MJRemoteOperations_ApplicationID_cursor INTO @MJRemoteOperations_ApplicationIDID, @MJRemoteOperations_ApplicationID_Name, @MJRemoteOperations_ApplicationID_OperationKey, @MJRemoteOperations_ApplicationID_CategoryID, @MJRemoteOperations_ApplicationID_Description, @MJRemoteOperations_ApplicationID_InputTypeName, @MJRemoteOperations_ApplicationID_InputTypeDefinition, @MJRemoteOperations_ApplicationID_InputTypeIsArray, @MJRemoteOperations_ApplicationID_OutputTypeName, @MJRemoteOperations_ApplicationID_OutputTypeDefinition, @MJRemoteOperations_ApplicationID_OutputTypeIsArray, @MJRemoteOperations_ApplicationID_ExecutionMode, @MJRemoteOperations_ApplicationID_RequiredScope, @MJRemoteOperations_ApplicationID_RequiresSystemUser, @MJRemoteOperations_ApplicationID_GenerationType, @MJRemoteOperations_ApplicationID_Code, @MJRemoteOperations_ApplicationID_CodeApprovalStatus, @MJRemoteOperations_ApplicationID_CodeApprovedByUserID, @MJRemoteOperations_ApplicationID_CodeApprovedAt, @MJRemoteOperations_ApplicationID_ContractFingerprint, @MJRemoteOperations_ApplicationID_Status, @MJRemoteOperations_ApplicationID_CacheTTLSeconds, @MJRemoteOperations_ApplicationID_TimeoutMS, @MJRemoteOperations_ApplicationID_MaxConcurrency, @MJRemoteOperations_ApplicationID_CodeLocked, @MJRemoteOperations_ApplicationID_CodeComments, @MJRemoteOperations_ApplicationID_Libraries, @MJRemoteOperations_ApplicationID_ExposureTier, @MJRemoteOperations_ApplicationID_ApplicationID, @MJRemoteOperations_ApplicationID_AuthorizationID, @MJRemoteOperations_ApplicationID_AllowedPrincipalClasses, @MJRemoteOperations_ApplicationID_SideEffectClass, @MJRemoteOperations_ApplicationID_MaxCallsPerMinute, @MJRemoteOperations_ApplicationID_MaxInputBytes, @MJRemoteOperations_ApplicationID_DefaultAuditLevel, @MJRemoteOperations_ApplicationID_OperatorExposureOverride, @MJRemoteOperations_ApplicationID_OperatorIsInvokableOverride, @MJRemoteOperations_ApplicationID_OperatorMaxCallsPerMinuteOverride
    END

    CLOSE cascade_update_MJRemoteOperations_ApplicationID_cursor
    DEALLOCATE cascade_update_MJRemoteOperations_ApplicationID_cursor
    
    -- Cascade update on TourLearningPath using cursor to call spUpdateTourLearningPath
    DECLARE @MJTourLearningPaths_ApplicationIDID uniqueidentifier
    DECLARE @MJTourLearningPaths_ApplicationID_Name nvarchar(255)
    DECLARE @MJTourLearningPaths_ApplicationID_PathKey nvarchar(150)
    DECLARE @MJTourLearningPaths_ApplicationID_Description nvarchar(MAX)
    DECLARE @MJTourLearningPaths_ApplicationID_ApplicationID uniqueidentifier
    DECLARE @MJTourLearningPaths_ApplicationID_AudienceFilter nvarchar(MAX)
    DECLARE @MJTourLearningPaths_ApplicationID_Status nvarchar(20)
    DECLARE @MJTourLearningPaths_ApplicationID_Configuration nvarchar(MAX)
    DECLARE cascade_update_MJTourLearningPaths_ApplicationID_cursor CURSOR FOR
        SELECT [ID], [Name], [PathKey], [Description], [ApplicationID], [AudienceFilter], [Status], [Configuration]
        FROM [${flyway:defaultSchema}].[TourLearningPath]
        WHERE [ApplicationID] = @ID

    OPEN cascade_update_MJTourLearningPaths_ApplicationID_cursor
    FETCH NEXT FROM cascade_update_MJTourLearningPaths_ApplicationID_cursor INTO @MJTourLearningPaths_ApplicationIDID, @MJTourLearningPaths_ApplicationID_Name, @MJTourLearningPaths_ApplicationID_PathKey, @MJTourLearningPaths_ApplicationID_Description, @MJTourLearningPaths_ApplicationID_ApplicationID, @MJTourLearningPaths_ApplicationID_AudienceFilter, @MJTourLearningPaths_ApplicationID_Status, @MJTourLearningPaths_ApplicationID_Configuration

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJTourLearningPaths_ApplicationID_ApplicationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateTourLearningPath] @ID = @MJTourLearningPaths_ApplicationIDID, @Name = @MJTourLearningPaths_ApplicationID_Name, @PathKey = @MJTourLearningPaths_ApplicationID_PathKey, @Description = @MJTourLearningPaths_ApplicationID_Description, @ApplicationID_Clear = 1, @ApplicationID = @MJTourLearningPaths_ApplicationID_ApplicationID, @AudienceFilter = @MJTourLearningPaths_ApplicationID_AudienceFilter, @Status = @MJTourLearningPaths_ApplicationID_Status, @Configuration = @MJTourLearningPaths_ApplicationID_Configuration

        FETCH NEXT FROM cascade_update_MJTourLearningPaths_ApplicationID_cursor INTO @MJTourLearningPaths_ApplicationIDID, @MJTourLearningPaths_ApplicationID_Name, @MJTourLearningPaths_ApplicationID_PathKey, @MJTourLearningPaths_ApplicationID_Description, @MJTourLearningPaths_ApplicationID_ApplicationID, @MJTourLearningPaths_ApplicationID_AudienceFilter, @MJTourLearningPaths_ApplicationID_Status, @MJTourLearningPaths_ApplicationID_Configuration
    END

    CLOSE cascade_update_MJTourLearningPaths_ApplicationID_cursor
    DEALLOCATE cascade_update_MJTourLearningPaths_ApplicationID_cursor
    
    -- Cascade update on Tour using cursor to call spUpdateTour
    DECLARE @MJTours_ApplicationIDID uniqueidentifier
    DECLARE @MJTours_ApplicationID_Name nvarchar(255)
    DECLARE @MJTours_ApplicationID_TourKey nvarchar(150)
    DECLARE @MJTours_ApplicationID_Description nvarchar(MAX)
    DECLARE @MJTours_ApplicationID_ApplicationID uniqueidentifier
    DECLARE @MJTours_ApplicationID_RunInAuthenticatedHosts bit
    DECLARE @MJTours_ApplicationID_Status nvarchar(20)
    DECLARE @MJTours_ApplicationID_CurrentVersionID uniqueidentifier
    DECLARE @MJTours_ApplicationID_EstimatedMinutes int
    DECLARE @MJTours_ApplicationID_AudienceFilter nvarchar(MAX)
    DECLARE @MJTours_ApplicationID_LaunchPolicy nvarchar(MAX)
    DECLARE @MJTours_ApplicationID_Priority int
    DECLARE @MJTours_ApplicationID_ThrottleTags nvarchar(500)
    DECLARE @MJTours_ApplicationID_DefaultGuideMode nvarchar(20)
    DECLARE @MJTours_ApplicationID_AllowAgentActions bit
    DECLARE @MJTours_ApplicationID_GuideAgentID uniqueidentifier
    DECLARE @MJTours_ApplicationID_DriverClass nvarchar(255)
    DECLARE @MJTours_ApplicationID_PresenterClass nvarchar(255)
    DECLARE @MJTours_ApplicationID_Goal nvarchar(MAX)
    DECLARE @MJTours_ApplicationID_StartLocation nvarchar(MAX)
    DECLARE @MJTours_ApplicationID_VersionTag nvarchar(50)
    DECLARE @MJTours_ApplicationID_Configuration nvarchar(MAX)
    DECLARE cascade_update_MJTours_ApplicationID_cursor CURSOR FOR
        SELECT [ID], [Name], [TourKey], [Description], [ApplicationID], [RunInAuthenticatedHosts], [Status], [CurrentVersionID], [EstimatedMinutes], [AudienceFilter], [LaunchPolicy], [Priority], [ThrottleTags], [DefaultGuideMode], [AllowAgentActions], [GuideAgentID], [DriverClass], [PresenterClass], [Goal], [StartLocation], [VersionTag], [Configuration]
        FROM [${flyway:defaultSchema}].[Tour]
        WHERE [ApplicationID] = @ID

    OPEN cascade_update_MJTours_ApplicationID_cursor
    FETCH NEXT FROM cascade_update_MJTours_ApplicationID_cursor INTO @MJTours_ApplicationIDID, @MJTours_ApplicationID_Name, @MJTours_ApplicationID_TourKey, @MJTours_ApplicationID_Description, @MJTours_ApplicationID_ApplicationID, @MJTours_ApplicationID_RunInAuthenticatedHosts, @MJTours_ApplicationID_Status, @MJTours_ApplicationID_CurrentVersionID, @MJTours_ApplicationID_EstimatedMinutes, @MJTours_ApplicationID_AudienceFilter, @MJTours_ApplicationID_LaunchPolicy, @MJTours_ApplicationID_Priority, @MJTours_ApplicationID_ThrottleTags, @MJTours_ApplicationID_DefaultGuideMode, @MJTours_ApplicationID_AllowAgentActions, @MJTours_ApplicationID_GuideAgentID, @MJTours_ApplicationID_DriverClass, @MJTours_ApplicationID_PresenterClass, @MJTours_ApplicationID_Goal, @MJTours_ApplicationID_StartLocation, @MJTours_ApplicationID_VersionTag, @MJTours_ApplicationID_Configuration

    WHILE @@FETCH_STATUS = 0
    BEGIN
        -- Set the FK field to NULL
        SET @MJTours_ApplicationID_ApplicationID = NULL

        -- Call the update SP for the related entity
        EXEC [${flyway:defaultSchema}].[spUpdateTour] @ID = @MJTours_ApplicationIDID, @Name = @MJTours_ApplicationID_Name, @TourKey = @MJTours_ApplicationID_TourKey, @Description = @MJTours_ApplicationID_Description, @ApplicationID_Clear = 1, @ApplicationID = @MJTours_ApplicationID_ApplicationID, @RunInAuthenticatedHosts = @MJTours_ApplicationID_RunInAuthenticatedHosts, @Status = @MJTours_ApplicationID_Status, @CurrentVersionID = @MJTours_ApplicationID_CurrentVersionID, @EstimatedMinutes = @MJTours_ApplicationID_EstimatedMinutes, @AudienceFilter = @MJTours_ApplicationID_AudienceFilter, @LaunchPolicy = @MJTours_ApplicationID_LaunchPolicy, @Priority = @MJTours_ApplicationID_Priority, @ThrottleTags = @MJTours_ApplicationID_ThrottleTags, @DefaultGuideMode = @MJTours_ApplicationID_DefaultGuideMode, @AllowAgentActions = @MJTours_ApplicationID_AllowAgentActions, @GuideAgentID = @MJTours_ApplicationID_GuideAgentID, @DriverClass = @MJTours_ApplicationID_DriverClass, @PresenterClass = @MJTours_ApplicationID_PresenterClass, @Goal = @MJTours_ApplicationID_Goal, @StartLocation = @MJTours_ApplicationID_StartLocation, @VersionTag = @MJTours_ApplicationID_VersionTag, @Configuration = @MJTours_ApplicationID_Configuration

        FETCH NEXT FROM cascade_update_MJTours_ApplicationID_cursor INTO @MJTours_ApplicationIDID, @MJTours_ApplicationID_Name, @MJTours_ApplicationID_TourKey, @MJTours_ApplicationID_Description, @MJTours_ApplicationID_ApplicationID, @MJTours_ApplicationID_RunInAuthenticatedHosts, @MJTours_ApplicationID_Status, @MJTours_ApplicationID_CurrentVersionID, @MJTours_ApplicationID_EstimatedMinutes, @MJTours_ApplicationID_AudienceFilter, @MJTours_ApplicationID_LaunchPolicy, @MJTours_ApplicationID_Priority, @MJTours_ApplicationID_ThrottleTags, @MJTours_ApplicationID_DefaultGuideMode, @MJTours_ApplicationID_AllowAgentActions, @MJTours_ApplicationID_GuideAgentID, @MJTours_ApplicationID_DriverClass, @MJTours_ApplicationID_PresenterClass, @MJTours_ApplicationID_Goal, @MJTours_ApplicationID_StartLocation, @MJTours_ApplicationID_VersionTag, @MJTours_ApplicationID_Configuration
    END

    CLOSE cascade_update_MJTours_ApplicationID_cursor
    DEALLOCATE cascade_update_MJTours_ApplicationID_cursor
    
    -- Cascade delete from UserApplication using cursor to call spDeleteUserApplication
    DECLARE @MJUserApplications_ApplicationIDID uniqueidentifier
    DECLARE cascade_delete_MJUserApplications_ApplicationID_cursor CURSOR FOR 
        SELECT [ID]
        FROM [${flyway:defaultSchema}].[UserApplication]
        WHERE [ApplicationID] = @ID
    
    OPEN cascade_delete_MJUserApplications_ApplicationID_cursor
    FETCH NEXT FROM cascade_delete_MJUserApplications_ApplicationID_cursor INTO @MJUserApplications_ApplicationIDID
    
    WHILE @@FETCH_STATUS = 0
    BEGIN
        EXEC [${flyway:defaultSchema}].[spDeleteUserApplication] @ID = @MJUserApplications_ApplicationIDID
        
        FETCH NEXT FROM cascade_delete_MJUserApplications_ApplicationID_cursor INTO @MJUserApplications_ApplicationIDID
    END
    
    CLOSE cascade_delete_MJUserApplications_ApplicationID_cursor
    DEALLOCATE cascade_delete_MJUserApplications_ApplicationID_cursor
    

    DELETE FROM
        [${flyway:defaultSchema}].[Application]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteApplication] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteApplication] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteApplication] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Applications */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteApplication] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteApplication] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteApplication] TO [cdp_Developer], [cdp_Integration];

/* SQL text to insert 2 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3d2666fc-bcf9-48ce-8ff3-1af892ed5ef6' OR (EntityID = '2758D216-C4D2-4FC4-8348-781372736159' AND Name = 'Application')) BEGIN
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
            '3d2666fc-bcf9-48ce-8ff3-1af892ed5ef6',
            '2758D216-C4D2-4FC4-8348-781372736159', -- Entity: MJ: Remote Operations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2758D216-C4D2-4FC4-8348-781372736159'),
            'Application',
            'Application',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1c29765b-5ae6-4e04-83b7-6eeed9f3f43a' OR (EntityID = '2758D216-C4D2-4FC4-8348-781372736159' AND Name = 'Authorization')) BEGIN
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
            '1c29765b-5ae6-4e04-83b7-6eeed9f3f43a',
            '2758D216-C4D2-4FC4-8348-781372736159', -- Entity: MJ: Remote Operations
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '2758D216-C4D2-4FC4-8348-781372736159'),
            'Authorization',
            'Authorization',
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

/* SQL text to sync entity indexes (2 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '275b41e1-eb44-4f39-8a7e-3845ce188581', '2758D216-C4D2-4FC4-8348-781372736159', 'IDX_AUTO_MJ_FKEY_RemoteOperation_ApplicationID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '2758D216-C4D2-4FC4-8348-781372736159' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RemoteOperation_ApplicationID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '743bc050-d687-4bc2-9e87-a2165f69471d', ei.[ID], '490D8B5B-EC6B-48CF-919E-428B0766D53B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '2758D216-C4D2-4FC4-8348-781372736159' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_RemoteOperation_ApplicationID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '69f5db82-71c4-4e73-a4df-0d0396de4a6f', '2758D216-C4D2-4FC4-8348-781372736159', 'IDX_AUTO_MJ_FKEY_RemoteOperation_AuthorizationID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '2758D216-C4D2-4FC4-8348-781372736159' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_RemoteOperation_AuthorizationID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ef520327-14b8-4a3f-9826-d37505879e52', ei.[ID], 'A8C7651A-A4C1-402D-B09C-4E2A6E4E4B9D', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '2758D216-C4D2-4FC4-8348-781372736159' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_RemoteOperation_AuthorizationID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

