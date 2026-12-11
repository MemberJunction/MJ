-- =============================================================================
-- Telemetry consent tables (MJ share layer)
-- =============================================================================
-- TelemetryConfig holds the consent tier, install ID, address and signing key link of this
-- install. TelemetryWatermark holds the end of the last window sent for each payload section.
-- TelemetryOutboundQueue holds signed packages until a sink accepts them.
-- TelemetryAuditLog holds one row for each delivery attempt, with counts and the hash only.
-- CodeGen owns __mj_CreatedAt, __mj_UpdatedAt and foreign-key indexes.
-- =============================================================================

CREATE TABLE [${flyway:defaultSchema}].[TelemetryConfig] (
    [ID] UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_TelemetryConfig_ID] DEFAULT (NEWSEQUENTIALID()),
    [InstallID] UNIQUEIDENTIFIER NOT NULL,
    [ConsentTier] NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_TelemetryConfig_ConsentTier] DEFAULT (N'Off'),
    [EndpointURL] NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_TelemetryConfig_EndpointURL] DEFAULT (N'https://telemetry.memberjunction.org/v1/package'),
    [BatchCadenceMinutes] INT NOT NULL
        CONSTRAINT [DF_TelemetryConfig_BatchCadenceMinutes] DEFAULT ((60)),
    [SigningKeyCredentialID] UNIQUEIDENTIFIER NULL,
    [KeyRegisteredAt] DATETIMEOFFSET NULL,
    [ConsentChangedAt] DATETIMEOFFSET NULL,
    [ConsentChangedByUserID] UNIQUEIDENTIFIER NULL,
    CONSTRAINT [PK_TelemetryConfig] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_TelemetryConfig_InstallID] UNIQUE ([InstallID]),
    CONSTRAINT [FK_TelemetryConfig_SigningKeyCredential]
        FOREIGN KEY ([SigningKeyCredentialID]) REFERENCES [${flyway:defaultSchema}].[Credential]([ID]),
    CONSTRAINT [FK_TelemetryConfig_ConsentChangedByUser]
        FOREIGN KEY ([ConsentChangedByUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [CK_TelemetryConfig_ConsentTier]
        CHECK ([ConsentTier] IN (N'Off', N'HealthOnly', N'HealthAndAggregatedUsage', N'HealthAndMetadataEvents')),
    CONSTRAINT [CK_TelemetryConfig_BatchCadenceMinutes] CHECK ([BatchCadenceMinutes] >= 5)
);
GO

CREATE TABLE [${flyway:defaultSchema}].[TelemetryWatermark] (
    [ID] UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_TelemetryWatermark_ID] DEFAULT (NEWSEQUENTIALID()),
    [SectionKey] NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [LastSentThrough] DATETIMEOFFSET NOT NULL,
    CONSTRAINT [PK_TelemetryWatermark] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_TelemetryWatermark_SectionKey] UNIQUE ([SectionKey])
);
GO

CREATE TABLE [${flyway:defaultSchema}].[TelemetryOutboundQueue] (
    [ID] UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_TelemetryOutboundQueue_ID] DEFAULT (NEWSEQUENTIALID()),
    [SinkKey] NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [ConsentTier] NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [PayloadJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [PayloadHash] NVARCHAR(64) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [WindowEnd] DATETIMEOFFSET NOT NULL,
    [Status] NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_TelemetryOutboundQueue_Status] DEFAULT (N'Pending'),
    [AttemptCount] INT NOT NULL
        CONSTRAINT [DF_TelemetryOutboundQueue_AttemptCount] DEFAULT ((0)),
    [NextAttemptAt] DATETIMEOFFSET NOT NULL,
    [DeliveredAt] DATETIMEOFFSET NULL,
    [LastError] NVARCHAR(1000) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    CONSTRAINT [PK_TelemetryOutboundQueue] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [CK_TelemetryOutboundQueue_ConsentTier]
        CHECK ([ConsentTier] IN (N'HealthOnly', N'HealthAndAggregatedUsage', N'HealthAndMetadataEvents')),
    CONSTRAINT [CK_TelemetryOutboundQueue_Status]
        CHECK ([Status] IN (N'Pending', N'Delivered', N'DeadLetter'))
);
GO

CREATE TABLE [${flyway:defaultSchema}].[TelemetryAuditLog] (
    [ID] UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_TelemetryAuditLog_ID] DEFAULT (NEWSEQUENTIALID()),
    [OutboundQueueID] UNIQUEIDENTIFIER NULL,
    [SinkKey] NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [ConsentTier] NVARCHAR(50) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [PayloadHash] NVARCHAR(64) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [ManifestJSON] NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [DispatchedAt] DATETIMEOFFSET NOT NULL,
    [StatusCode] INT NOT NULL,
    [Success] BIT NOT NULL,
    CONSTRAINT [PK_TelemetryAuditLog] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_TelemetryAuditLog_OutboundQueue]
        FOREIGN KEY ([OutboundQueueID]) REFERENCES [${flyway:defaultSchema}].[TelemetryOutboundQueue]([ID]),
    CONSTRAINT [CK_TelemetryAuditLog_ConsentTier]
        CHECK ([ConsentTier] IN (N'HealthOnly', N'HealthAndAggregatedUsage', N'HealthAndMetadataEvents'))
);
GO

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Telemetry consent and sending settings of this install. One row.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryConfig';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Opaque ID of this install, sent in the x-mj-install-id header.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryConfig',
    @level2type = N'COLUMN', @level2name = N'InstallID';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Consent tier an admin selected. Off sends nothing.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryConfig',
    @level2type = N'COLUMN', @level2name = N'ConsentTier';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Address the product sink sends packages to.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryConfig',
    @level2type = N'COLUMN', @level2name = N'EndpointURL';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Minutes between sends.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryConfig',
    @level2type = N'COLUMN', @level2name = N'BatchCadenceMinutes';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'MJ: Credentials record that holds the HMAC signing key.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryConfig',
    @level2type = N'COLUMN', @level2name = N'SigningKeyCredentialID';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'When the receiver accepted the first package with the key.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryConfig',
    @level2type = N'COLUMN', @level2name = N'KeyRegisteredAt';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'When and by whom the consent tier was last changed.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryConfig',
    @level2type = N'COLUMN', @level2name = N'ConsentChangedAt';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'When and by whom the consent tier was last changed.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryConfig',
    @level2type = N'COLUMN', @level2name = N'ConsentChangedByUserID';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'End of the last window sent for each payload section.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryWatermark';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Payload section key, or Core for the health and usage sections.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryWatermark',
    @level2type = N'COLUMN', @level2name = N'SectionKey';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Rows before this time have been queued.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryWatermark',
    @level2type = N'COLUMN', @level2name = N'LastSentThrough';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Signed telemetry packages waiting for a sink to accept them.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryOutboundQueue';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Key of the sink that sends this package.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryOutboundQueue',
    @level2type = N'COLUMN', @level2name = N'SinkKey';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Consent tier the package was built for.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryOutboundQueue',
    @level2type = N'COLUMN', @level2name = N'ConsentTier';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'The exact document sent.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryOutboundQueue',
    @level2type = N'COLUMN', @level2name = N'PayloadJSON';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'SHA-256 of PayloadJSON, hex.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryOutboundQueue',
    @level2type = N'COLUMN', @level2name = N'PayloadHash';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'End of the time window the package covers.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryOutboundQueue',
    @level2type = N'COLUMN', @level2name = N'WindowEnd';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Delivery state of the package: Pending, Delivered or DeadLetter.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryOutboundQueue',
    @level2type = N'COLUMN', @level2name = N'Status';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Number of delivery attempts made.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryOutboundQueue',
    @level2type = N'COLUMN', @level2name = N'AttemptCount';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Earliest time of the next delivery attempt.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryOutboundQueue',
    @level2type = N'COLUMN', @level2name = N'NextAttemptAt';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'When the sink accepted the package.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryOutboundQueue',
    @level2type = N'COLUMN', @level2name = N'DeliveredAt';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Error of the last failed delivery attempt.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryOutboundQueue',
    @level2type = N'COLUMN', @level2name = N'LastError';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'One row for each delivery attempt. Holds counts and the hash, never the document.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryAuditLog';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Queued package this attempt delivered.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryAuditLog',
    @level2type = N'COLUMN', @level2name = N'OutboundQueueID';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Key of the sink that made the attempt.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryAuditLog',
    @level2type = N'COLUMN', @level2name = N'SinkKey';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Consent tier the package was built for.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryAuditLog',
    @level2type = N'COLUMN', @level2name = N'ConsentTier';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'SHA-256 of the sent document, hex.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryAuditLog',
    @level2type = N'COLUMN', @level2name = N'PayloadHash';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Section names and row counts of the package.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryAuditLog',
    @level2type = N'COLUMN', @level2name = N'ManifestJSON';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'When the attempt was made.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryAuditLog',
    @level2type = N'COLUMN', @level2name = N'DispatchedAt';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'HTTP status code the receiver returned.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryAuditLog',
    @level2type = N'COLUMN', @level2name = N'StatusCode';

EXEC sp_addextendedproperty
    @name = N'MS_Description',
    @value = N'Whether the receiver accepted the package.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE', @level1name = N'TelemetryAuditLog',
    @level2type = N'COLUMN', @level2name = N'Success';























































-- =============================================================================
-- ===== Everything below this line is CodeGen output =====
-- =============================================================================
-- Generated by the MemberJunction CodeGen tool for the four telemetry tables above:
-- Entity, ApplicationEntity, EntityPermission, EntityField and EntityFieldValue rows,
-- entity relationships and settings, foreign-key indexes, base views, spCreate/spUpdate/
-- spDelete procedures, update triggers, permission grants and the CHECK validator.
-- Do NOT edit by hand. If the hand-written DDL above changes, re-run CodeGen and
-- replace this whole section.
-- =============================================================================

/* SQL generated to create new entity MJ: Telemetry Configs */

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
         '9af66544-e4bc-426f-b4b9-41540c2e6e24',
         'MJ: Telemetry Configs',
         'Telemetry Configs',
         'Telemetry consent and sending settings of this install. One row.',
         NULL,
         'TelemetryConfig',
         'vwTelemetryConfigs',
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

/* SQL generated to add entity MJ: Telemetry Configs to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '9af66544-e4bc-426f-b4b9-41540c2e6e24', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: Telemetry Configs for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('9af66544-e4bc-426f-b4b9-41540c2e6e24' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('9af66544-e4bc-426f-b4b9-41540c2e6e24' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Telemetry Configs for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('9af66544-e4bc-426f-b4b9-41540c2e6e24' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('9af66544-e4bc-426f-b4b9-41540c2e6e24' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Telemetry Configs for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('9af66544-e4bc-426f-b4b9-41540c2e6e24' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('9af66544-e4bc-426f-b4b9-41540c2e6e24' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Telemetry Watermarks */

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
         '48188a03-a3fc-4796-a55b-16a210a8c969',
         'MJ: Telemetry Watermarks',
         'Telemetry Watermarks',
         'End of the last window sent for each payload section.',
         NULL,
         'TelemetryWatermark',
         'vwTelemetryWatermarks',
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

/* SQL generated to add entity MJ: Telemetry Watermarks to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '48188a03-a3fc-4796-a55b-16a210a8c969', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: Telemetry Watermarks for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('48188a03-a3fc-4796-a55b-16a210a8c969' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('48188a03-a3fc-4796-a55b-16a210a8c969' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Telemetry Watermarks for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('48188a03-a3fc-4796-a55b-16a210a8c969' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('48188a03-a3fc-4796-a55b-16a210a8c969' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Telemetry Watermarks for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('48188a03-a3fc-4796-a55b-16a210a8c969' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('48188a03-a3fc-4796-a55b-16a210a8c969' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Telemetry Outbound Queues */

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
         'd8e188ec-b2e2-49ef-9e20-a4a9430d8ff7',
         'MJ: Telemetry Outbound Queues',
         'Telemetry Outbound Queues',
         'Signed telemetry packages waiting for a sink to accept them.',
         NULL,
         'TelemetryOutboundQueue',
         'vwTelemetryOutboundQueues',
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

/* SQL generated to add entity MJ: Telemetry Outbound Queues to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'd8e188ec-b2e2-49ef-9e20-a4a9430d8ff7', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: Telemetry Outbound Queues for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('d8e188ec-b2e2-49ef-9e20-a4a9430d8ff7' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('d8e188ec-b2e2-49ef-9e20-a4a9430d8ff7' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Telemetry Outbound Queues for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('d8e188ec-b2e2-49ef-9e20-a4a9430d8ff7' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('d8e188ec-b2e2-49ef-9e20-a4a9430d8ff7' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Telemetry Outbound Queues for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('d8e188ec-b2e2-49ef-9e20-a4a9430d8ff7' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('d8e188ec-b2e2-49ef-9e20-a4a9430d8ff7' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Telemetry Audit Logs */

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
         '1ec981cc-74e7-4964-ade1-ec1c3e358cd3',
         'MJ: Telemetry Audit Logs',
         'Telemetry Audit Logs',
         'One row for each delivery attempt. Holds counts and the hash, never the document.',
         NULL,
         'TelemetryAuditLog',
         'vwTelemetryAuditLogs',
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

/* SQL generated to add entity MJ: Telemetry Audit Logs to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '1ec981cc-74e7-4964-ade1-ec1c3e358cd3', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: Telemetry Audit Logs for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('1ec981cc-74e7-4964-ade1-ec1c3e358cd3' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('1ec981cc-74e7-4964-ade1-ec1c3e358cd3' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Telemetry Audit Logs for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('1ec981cc-74e7-4964-ade1-ec1c3e358cd3' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('1ec981cc-74e7-4964-ade1-ec1c3e358cd3' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Telemetry Audit Logs for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('1ec981cc-74e7-4964-ade1-ec1c3e358cd3' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('1ec981cc-74e7-4964-ade1-ec1c3e358cd3' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.TelemetryWatermark */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryWatermark] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.TelemetryWatermark */
UPDATE [${flyway:defaultSchema}].[TelemetryWatermark] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.TelemetryWatermark */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryWatermark] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.TelemetryWatermark */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryWatermark] ADD CONSTRAINT [DF___mj_TelemetryWatermark___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.TelemetryWatermark */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryWatermark] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.TelemetryWatermark */
UPDATE [${flyway:defaultSchema}].[TelemetryWatermark] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.TelemetryWatermark */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryWatermark] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.TelemetryWatermark */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryWatermark] ADD CONSTRAINT [DF___mj_TelemetryWatermark___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.TelemetryConfig */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryConfig] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.TelemetryConfig */
UPDATE [${flyway:defaultSchema}].[TelemetryConfig] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.TelemetryConfig */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryConfig] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.TelemetryConfig */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryConfig] ADD CONSTRAINT [DF___mj_TelemetryConfig___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.TelemetryConfig */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryConfig] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.TelemetryConfig */
UPDATE [${flyway:defaultSchema}].[TelemetryConfig] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.TelemetryConfig */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryConfig] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.TelemetryConfig */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryConfig] ADD CONSTRAINT [DF___mj_TelemetryConfig___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.TelemetryOutboundQueue */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryOutboundQueue] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.TelemetryOutboundQueue */
UPDATE [${flyway:defaultSchema}].[TelemetryOutboundQueue] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.TelemetryOutboundQueue */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryOutboundQueue] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.TelemetryOutboundQueue */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryOutboundQueue] ADD CONSTRAINT [DF___mj_TelemetryOutboundQueue___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.TelemetryOutboundQueue */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryOutboundQueue] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.TelemetryOutboundQueue */
UPDATE [${flyway:defaultSchema}].[TelemetryOutboundQueue] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.TelemetryOutboundQueue */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryOutboundQueue] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.TelemetryOutboundQueue */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryOutboundQueue] ADD CONSTRAINT [DF___mj_TelemetryOutboundQueue___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.TelemetryAuditLog */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryAuditLog] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.TelemetryAuditLog */
UPDATE [${flyway:defaultSchema}].[TelemetryAuditLog] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.TelemetryAuditLog */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryAuditLog] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.TelemetryAuditLog */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryAuditLog] ADD CONSTRAINT [DF___mj_TelemetryAuditLog___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.TelemetryAuditLog */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryAuditLog] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.TelemetryAuditLog */
UPDATE [${flyway:defaultSchema}].[TelemetryAuditLog] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.TelemetryAuditLog */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryAuditLog] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.TelemetryAuditLog */
ALTER TABLE [${flyway:defaultSchema}].[TelemetryAuditLog] ADD CONSTRAINT [DF___mj_TelemetryAuditLog___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to insert 40 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b8f3bb7b-3c01-4a45-a506-036221b9e3d1' OR (EntityID = '48188A03-A3FC-4796-A55B-16A210A8C969' AND Name = 'ID')) BEGIN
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
            'b8f3bb7b-3c01-4a45-a506-036221b9e3d1',
            '48188A03-A3FC-4796-A55B-16A210A8C969', -- Entity: MJ: Telemetry Watermarks
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '48188A03-A3FC-4796-A55B-16A210A8C969'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9233a2b4-fa5b-41e5-9e9e-340a9768751e' OR (EntityID = '48188A03-A3FC-4796-A55B-16A210A8C969' AND Name = 'SectionKey')) BEGIN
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
            '9233a2b4-fa5b-41e5-9e9e-340a9768751e',
            '48188A03-A3FC-4796-A55B-16A210A8C969', -- Entity: MJ: Telemetry Watermarks
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '48188A03-A3FC-4796-A55B-16A210A8C969'),
            'SectionKey',
            'Section Key',
            'Payload section key, or Core for the health and usage sections.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '60b6db54-fa9d-4cd0-972c-b0c6124916d8' OR (EntityID = '48188A03-A3FC-4796-A55B-16A210A8C969' AND Name = 'LastSentThrough')) BEGIN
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
            '60b6db54-fa9d-4cd0-972c-b0c6124916d8',
            '48188A03-A3FC-4796-A55B-16A210A8C969', -- Entity: MJ: Telemetry Watermarks
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '48188A03-A3FC-4796-A55B-16A210A8C969'),
            'LastSentThrough',
            'Last Sent Through',
            'Rows before this time have been queued.',
            'datetimeoffset',
            10,
            34,
            7,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '392df4f9-48cc-4c3e-83a5-6b4f4d7bb701' OR (EntityID = '48188A03-A3FC-4796-A55B-16A210A8C969' AND Name = '__mj_CreatedAt')) BEGIN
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
            '392df4f9-48cc-4c3e-83a5-6b4f4d7bb701',
            '48188A03-A3FC-4796-A55B-16A210A8C969', -- Entity: MJ: Telemetry Watermarks
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '48188A03-A3FC-4796-A55B-16A210A8C969'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fd0a7868-2cf7-485b-8d75-9c0552ff01b3' OR (EntityID = '48188A03-A3FC-4796-A55B-16A210A8C969' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'fd0a7868-2cf7-485b-8d75-9c0552ff01b3',
            '48188A03-A3FC-4796-A55B-16A210A8C969', -- Entity: MJ: Telemetry Watermarks
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '48188A03-A3FC-4796-A55B-16A210A8C969'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1cfaf407-01ef-4e39-8b6d-068bda80109e' OR (EntityID = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND Name = 'ID')) BEGIN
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
            '1cfaf407-01ef-4e39-8b6d-068bda80109e',
            '9AF66544-E4BC-426F-B4B9-41540C2E6E24', -- Entity: MJ: Telemetry Configs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd2172117-3f83-4005-911d-0d71dd990ae0' OR (EntityID = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND Name = 'InstallID')) BEGIN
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
            'd2172117-3f83-4005-911d-0d71dd990ae0',
            '9AF66544-E4BC-426F-B4B9-41540C2E6E24', -- Entity: MJ: Telemetry Configs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'),
            'InstallID',
            'Install ID',
            'Opaque ID of this install, sent in the x-mj-install-id header.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '31a0d697-b9a4-4ff5-b2e1-17337a583e7c' OR (EntityID = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND Name = 'ConsentTier')) BEGIN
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
            '31a0d697-b9a4-4ff5-b2e1-17337a583e7c',
            '9AF66544-E4BC-426F-B4B9-41540C2E6E24', -- Entity: MJ: Telemetry Configs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'),
            'ConsentTier',
            'Consent Tier',
            'Consent tier an admin selected. Off sends nothing.',
            'nvarchar',
            100,
            0,
            0,
            0,
            'Off',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '35c403ce-0c75-42a2-91e5-8e940c99b28b' OR (EntityID = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND Name = 'EndpointURL')) BEGIN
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
            '35c403ce-0c75-42a2-91e5-8e940c99b28b',
            '9AF66544-E4BC-426F-B4B9-41540C2E6E24', -- Entity: MJ: Telemetry Configs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'),
            'EndpointURL',
            'Endpoint URL',
            'Address the product sink sends packages to.',
            'nvarchar',
            1000,
            0,
            0,
            0,
            'https://telemetry.memberjunction.org/v1/package',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f2fe7dbe-3e1a-4a4d-bcda-2fc0285471cd' OR (EntityID = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND Name = 'BatchCadenceMinutes')) BEGIN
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
            'f2fe7dbe-3e1a-4a4d-bcda-2fc0285471cd',
            '9AF66544-E4BC-426F-B4B9-41540C2E6E24', -- Entity: MJ: Telemetry Configs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'),
            'BatchCadenceMinutes',
            'Batch Cadence Minutes',
            'Minutes between sends.',
            'int',
            4,
            10,
            0,
            0,
            '(60)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '85d1e647-27cb-4903-8999-0f0abe52d918' OR (EntityID = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND Name = 'SigningKeyCredentialID')) BEGIN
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
            '85d1e647-27cb-4903-8999-0f0abe52d918',
            '9AF66544-E4BC-426F-B4B9-41540C2E6E24', -- Entity: MJ: Telemetry Configs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'),
            'SigningKeyCredentialID',
            'Signing Key Credential ID',
            'MJ: Credentials record that holds the HMAC signing key.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'aeb70638-ba1b-458c-87bd-174d3908b160' OR (EntityID = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND Name = 'KeyRegisteredAt')) BEGIN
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
            'aeb70638-ba1b-458c-87bd-174d3908b160',
            '9AF66544-E4BC-426F-B4B9-41540C2E6E24', -- Entity: MJ: Telemetry Configs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'),
            'KeyRegisteredAt',
            'Key Registered At',
            'When the receiver accepted the first package with the key.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '63cde070-dcc9-42e2-aee6-4db39ac656ec' OR (EntityID = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND Name = 'ConsentChangedAt')) BEGIN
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
            '63cde070-dcc9-42e2-aee6-4db39ac656ec',
            '9AF66544-E4BC-426F-B4B9-41540C2E6E24', -- Entity: MJ: Telemetry Configs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'),
            'ConsentChangedAt',
            'Consent Changed At',
            'When and by whom the consent tier was last changed.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f81925ec-c6c8-4848-bda8-2161e1a1d139' OR (EntityID = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND Name = 'ConsentChangedByUserID')) BEGIN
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
            'f81925ec-c6c8-4848-bda8-2161e1a1d139',
            '9AF66544-E4BC-426F-B4B9-41540C2E6E24', -- Entity: MJ: Telemetry Configs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'),
            'ConsentChangedByUserID',
            'Consent Changed By User ID',
            'When and by whom the consent tier was last changed.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd64f2a90-a768-4720-9b53-781e7b1a6041' OR (EntityID = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND Name = '__mj_CreatedAt')) BEGIN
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
            'd64f2a90-a768-4720-9b53-781e7b1a6041',
            '9AF66544-E4BC-426F-B4B9-41540C2E6E24', -- Entity: MJ: Telemetry Configs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'be783310-72ee-4350-9805-b85178e9e7c0' OR (EntityID = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'be783310-72ee-4350-9805-b85178e9e7c0',
            '9AF66544-E4BC-426F-B4B9-41540C2E6E24', -- Entity: MJ: Telemetry Configs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ce225303-a7c9-4f1a-8920-1b75842bd229' OR (EntityID = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND Name = 'ID')) BEGIN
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
            'ce225303-a7c9-4f1a-8920-1b75842bd229',
            'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', -- Entity: MJ: Telemetry Outbound Queues
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ba4cb7f0-086f-4adf-85c0-4c5f890d6bbb' OR (EntityID = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND Name = 'SinkKey')) BEGIN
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
            'ba4cb7f0-086f-4adf-85c0-4c5f890d6bbb',
            'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', -- Entity: MJ: Telemetry Outbound Queues
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'),
            'SinkKey',
            'Sink Key',
            'Key of the sink that sends this package.',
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
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f2eddd36-0a4f-4f83-a323-33f9b20904af' OR (EntityID = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND Name = 'ConsentTier')) BEGIN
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
            'f2eddd36-0a4f-4f83-a323-33f9b20904af',
            'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', -- Entity: MJ: Telemetry Outbound Queues
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'),
            'ConsentTier',
            'Consent Tier',
            'Consent tier the package was built for.',
            'nvarchar',
            100,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5b80c028-a368-4df3-b6bf-321c78d5c2d8' OR (EntityID = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND Name = 'PayloadJSON')) BEGIN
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
            '5b80c028-a368-4df3-b6bf-321c78d5c2d8',
            'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', -- Entity: MJ: Telemetry Outbound Queues
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'),
            'PayloadJSON',
            'Payload JSON',
            'The exact document sent.',
            'nvarchar',
            -1,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e23fa852-24be-4fa0-8a68-090c9f315f67' OR (EntityID = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND Name = 'PayloadHash')) BEGIN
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
            'e23fa852-24be-4fa0-8a68-090c9f315f67',
            'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', -- Entity: MJ: Telemetry Outbound Queues
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'),
            'PayloadHash',
            'Payload Hash',
            'SHA-256 of PayloadJSON, hex.',
            'nvarchar',
            128,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '39dfb546-aac6-4492-9d12-a67268f974c7' OR (EntityID = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND Name = 'WindowEnd')) BEGIN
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
            '39dfb546-aac6-4492-9d12-a67268f974c7',
            'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', -- Entity: MJ: Telemetry Outbound Queues
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'),
            'WindowEnd',
            'Window End',
            'End of the time window the package covers.',
            'datetimeoffset',
            10,
            34,
            7,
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7ca161d3-70e9-4a0a-b6df-d7c8e836f2f7' OR (EntityID = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND Name = 'Status')) BEGIN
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
            '7ca161d3-70e9-4a0a-b6df-d7c8e836f2f7',
            'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', -- Entity: MJ: Telemetry Outbound Queues
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'),
            'Status',
            'Status',
            'Delivery state of the package: Pending, Delivered or DeadLetter.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Pending',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1eef98f6-cf84-40d0-937e-20b58da4d7ff' OR (EntityID = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND Name = 'AttemptCount')) BEGIN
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
            '1eef98f6-cf84-40d0-937e-20b58da4d7ff',
            'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', -- Entity: MJ: Telemetry Outbound Queues
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'),
            'AttemptCount',
            'Attempt Count',
            'Number of delivery attempts made.',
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f9625e4b-9453-49d6-8e21-b8787d8b2613' OR (EntityID = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND Name = 'NextAttemptAt')) BEGIN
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
            'f9625e4b-9453-49d6-8e21-b8787d8b2613',
            'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', -- Entity: MJ: Telemetry Outbound Queues
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'),
            'NextAttemptAt',
            'Next Attempt At',
            'Earliest time of the next delivery attempt.',
            'datetimeoffset',
            10,
            34,
            7,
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '97806ff6-802f-45c6-abf8-fa37020aad7e' OR (EntityID = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND Name = 'DeliveredAt')) BEGIN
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
            '97806ff6-802f-45c6-abf8-fa37020aad7e',
            'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', -- Entity: MJ: Telemetry Outbound Queues
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'),
            'DeliveredAt',
            'Delivered At',
            'When the sink accepted the package.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3abef1fe-799b-469c-bf2f-387cb20a1eba' OR (EntityID = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND Name = 'LastError')) BEGIN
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
            '3abef1fe-799b-469c-bf2f-387cb20a1eba',
            'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', -- Entity: MJ: Telemetry Outbound Queues
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'),
            'LastError',
            'Last Error',
            'Error of the last failed delivery attempt.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2c6bf592-15da-46f4-a0a0-e2af53e09e6a' OR (EntityID = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND Name = '__mj_CreatedAt')) BEGIN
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
            '2c6bf592-15da-46f4-a0a0-e2af53e09e6a',
            'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', -- Entity: MJ: Telemetry Outbound Queues
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a28cbfa0-67e7-47ce-bfa2-622514562b7e' OR (EntityID = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'a28cbfa0-67e7-47ce-bfa2-622514562b7e',
            'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', -- Entity: MJ: Telemetry Outbound Queues
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '30086296-0177-4968-a605-1137c9ba71ad' OR (EntityID = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND Name = 'ID')) BEGIN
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
            '30086296-0177-4968-a605-1137c9ba71ad',
            '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', -- Entity: MJ: Telemetry Audit Logs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ab7cb1b6-3506-47c0-a6c6-08a5354f78b0' OR (EntityID = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND Name = 'OutboundQueueID')) BEGIN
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
            'ab7cb1b6-3506-47c0-a6c6-08a5354f78b0',
            '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', -- Entity: MJ: Telemetry Audit Logs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'),
            'OutboundQueueID',
            'Outbound Queue ID',
            'Queued package this attempt delivered.',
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
            'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '36b3205f-3eaf-4bec-9e0f-0bc2744f9bcb' OR (EntityID = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND Name = 'SinkKey')) BEGIN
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
            '36b3205f-3eaf-4bec-9e0f-0bc2744f9bcb',
            '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', -- Entity: MJ: Telemetry Audit Logs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'),
            'SinkKey',
            'Sink Key',
            'Key of the sink that made the attempt.',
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
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '786288a6-665d-4bcb-b2f0-4e0b7379f929' OR (EntityID = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND Name = 'ConsentTier')) BEGIN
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
            '786288a6-665d-4bcb-b2f0-4e0b7379f929',
            '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', -- Entity: MJ: Telemetry Audit Logs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'),
            'ConsentTier',
            'Consent Tier',
            'Consent tier the package was built for.',
            'nvarchar',
            100,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5e4d57ee-16b9-41c2-9cd3-525569faf727' OR (EntityID = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND Name = 'PayloadHash')) BEGIN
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
            '5e4d57ee-16b9-41c2-9cd3-525569faf727',
            '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', -- Entity: MJ: Telemetry Audit Logs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'),
            'PayloadHash',
            'Payload Hash',
            'SHA-256 of the sent document, hex.',
            'nvarchar',
            128,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c16b5c97-7d9a-4247-a41d-c86d49c4dd5a' OR (EntityID = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND Name = 'ManifestJSON')) BEGIN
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
            'c16b5c97-7d9a-4247-a41d-c86d49c4dd5a',
            '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', -- Entity: MJ: Telemetry Audit Logs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'),
            'ManifestJSON',
            'Manifest JSON',
            'Section names and row counts of the package.',
            'nvarchar',
            -1,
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '49185a1c-06e0-41f9-912c-e210fc52a7df' OR (EntityID = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND Name = 'DispatchedAt')) BEGIN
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
            '49185a1c-06e0-41f9-912c-e210fc52a7df',
            '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', -- Entity: MJ: Telemetry Audit Logs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'),
            'DispatchedAt',
            'Dispatched At',
            'When the attempt was made.',
            'datetimeoffset',
            10,
            34,
            7,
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9eec641f-1de0-4edf-ae8d-1d3b378ab4a7' OR (EntityID = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND Name = 'StatusCode')) BEGIN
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
            '9eec641f-1de0-4edf-ae8d-1d3b378ab4a7',
            '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', -- Entity: MJ: Telemetry Audit Logs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'),
            'StatusCode',
            'Status Code',
            'HTTP status code the receiver returned.',
            'int',
            4,
            10,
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '329a7216-4935-4533-932d-5e6b1420eb36' OR (EntityID = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND Name = 'Success')) BEGIN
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
            '329a7216-4935-4533-932d-5e6b1420eb36',
            '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', -- Entity: MJ: Telemetry Audit Logs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'),
            'Success',
            'Success',
            'Whether the receiver accepted the package.',
            'bit',
            1,
            1,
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bcbf76bd-2c55-412b-b903-31d3469eb917' OR (EntityID = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND Name = '__mj_CreatedAt')) BEGIN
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
            'bcbf76bd-2c55-412b-b903-31d3469eb917',
            '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', -- Entity: MJ: Telemetry Audit Logs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'cab03728-3cb9-434d-a927-0d264dff4d0f' OR (EntityID = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'cab03728-3cb9-434d-a927-0d264dff4d0f',
            '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', -- Entity: MJ: Telemetry Audit Logs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'),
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
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('affbf4a6-cc16-4a04-a596-fe7fdecf6ec6', '48188A03-A3FC-4796-A55B-16A210A8C969', 'UQ_TelemetryWatermark_SectionKey', 'SectionKey', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('e0c03d81-8a18-4697-b30d-6dd99b91d2fd', '9AF66544-E4BC-426F-B4B9-41540C2E6E24', 'UQ_TelemetryConfig_InstallID', 'InstallID', NULL);

/* SQL text to sync entity indexes (6 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '950be084-60d1-4ccd-b154-9e0b167545ad', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', 'PK_TelemetryAuditLog', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND existing.[Name] = 'PK_TelemetryAuditLog');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'cdf4d92a-19e5-4333-b704-b89ec5106564', ei.[ID], '30086296-0177-4968-A605-1137C9BA71AD', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND ei.[Name] = 'PK_TelemetryAuditLog' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8130cf70-587e-4ab4-a475-556a822ed59a', '48188A03-A3FC-4796-A55B-16A210A8C969', 'PK_TelemetryWatermark', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '48188A03-A3FC-4796-A55B-16A210A8C969' AND existing.[Name] = 'PK_TelemetryWatermark');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ecc693aa-2fb8-488a-b4b3-917f96f27205', ei.[ID], 'B8F3BB7B-3C01-4A45-A506-036221B9E3D1', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '48188A03-A3FC-4796-A55B-16A210A8C969' AND ei.[Name] = 'PK_TelemetryWatermark' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '43e27ed0-10d9-4951-8cf1-d97870b33311', '48188A03-A3FC-4796-A55B-16A210A8C969', 'UQ_TelemetryWatermark_SectionKey', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '48188A03-A3FC-4796-A55B-16A210A8C969' AND existing.[Name] = 'UQ_TelemetryWatermark_SectionKey');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a4e030c9-3133-4ab3-b00d-0cd3f51b04ad', ei.[ID], '9233A2B4-FA5B-41E5-9E9E-340A9768751E', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '48188A03-A3FC-4796-A55B-16A210A8C969' AND ei.[Name] = 'UQ_TelemetryWatermark_SectionKey' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '67bb8d83-d550-495d-bccb-725b615d2f39', '9AF66544-E4BC-426F-B4B9-41540C2E6E24', 'PK_TelemetryConfig', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND existing.[Name] = 'PK_TelemetryConfig');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5e91101d-b618-47be-8043-542c23954586', ei.[ID], '1CFAF407-01EF-4E39-8B6D-068BDA80109E', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND ei.[Name] = 'PK_TelemetryConfig' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd58bd9f8-344e-42df-951f-5e098b35ad81', '9AF66544-E4BC-426F-B4B9-41540C2E6E24', 'UQ_TelemetryConfig_InstallID', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND existing.[Name] = 'UQ_TelemetryConfig_InstallID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4c42ab0d-c65b-48f5-a844-270cba029a2b', ei.[ID], 'D2172117-3F83-4005-911D-0D71DD990AE0', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND ei.[Name] = 'UQ_TelemetryConfig_InstallID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '045a4300-2721-483f-ab7c-1a458c1e1644', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', 'PK_TelemetryOutboundQueue', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND existing.[Name] = 'PK_TelemetryOutboundQueue');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'fe700bab-f7a2-4277-b7f1-627686ce463d', ei.[ID], 'CE225303-A7C9-4F1A-8920-1B75842BD229', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND ei.[Name] = 'PK_TelemetryOutboundQueue' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

/* SQL text to sync 4 entity field value row(s) for entity field ID 31A0D697-B9A4-4FF5-B2E1-17337A583E7C */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ab0ff697-5954-416c-b3ac-208ea5ca4a20', '31A0D697-B9A4-4FF5-B2E1-17337A583E7C', 1, 'HealthAndAggregatedUsage', 'HealthAndAggregatedUsage', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e5ee93f2-62f7-46cc-94bb-8ef67d970ba7', '31A0D697-B9A4-4FF5-B2E1-17337A583E7C', 2, 'HealthAndMetadataEvents', 'HealthAndMetadataEvents', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('1db4be0d-558c-41b2-8779-4ef49394c4f6', '31A0D697-B9A4-4FF5-B2E1-17337A583E7C', 3, 'HealthOnly', 'HealthOnly', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d8e6a04e-bb7d-470e-8230-91cbab2bed4a', '31A0D697-B9A4-4FF5-B2E1-17337A583E7C', 4, 'Off', 'Off', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 31A0D697-B9A4-4FF5-B2E1-17337A583E7C */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='31A0D697-B9A4-4FF5-B2E1-17337A583E7C';

/* SQL text to sync 3 entity field value row(s) for entity field ID F2EDDD36-0A4F-4F83-A323-33F9B20904AF */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('6cb031f3-d25a-4a88-8cb1-ff4e6712d8a1', 'F2EDDD36-0A4F-4F83-A323-33F9B20904AF', 1, 'HealthAndAggregatedUsage', 'HealthAndAggregatedUsage', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('a2da5652-bb24-4003-9a38-f1d437548c96', 'F2EDDD36-0A4F-4F83-A323-33F9B20904AF', 2, 'HealthAndMetadataEvents', 'HealthAndMetadataEvents', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('9db81991-d77c-4f5f-a1cb-35a50c8674f4', 'F2EDDD36-0A4F-4F83-A323-33F9B20904AF', 3, 'HealthOnly', 'HealthOnly', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID F2EDDD36-0A4F-4F83-A323-33F9B20904AF */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='F2EDDD36-0A4F-4F83-A323-33F9B20904AF';

/* SQL text to sync 3 entity field value row(s) for entity field ID 7CA161D3-70E9-4A0A-B6DF-D7C8E836F2F7 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('dceacc20-d0cf-4ebb-87b3-6696ace5a9af', '7CA161D3-70E9-4A0A-B6DF-D7C8E836F2F7', 1, 'DeadLetter', 'DeadLetter', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c71df27f-7a12-4208-a580-c4a3cd30b5ef', '7CA161D3-70E9-4A0A-B6DF-D7C8E836F2F7', 2, 'Delivered', 'Delivered', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('25ef7eba-3c8d-4dfd-8c55-71b90f1cebeb', '7CA161D3-70E9-4A0A-B6DF-D7C8E836F2F7', 3, 'Pending', 'Pending', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 7CA161D3-70E9-4A0A-B6DF-D7C8E836F2F7 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='7CA161D3-70E9-4A0A-B6DF-D7C8E836F2F7';

/* SQL text to sync 3 entity field value row(s) for entity field ID 786288A6-665D-4BCB-B2F0-4E0B7379F929 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('00a7d2c5-441d-4175-9cb7-8dade825ed87', '786288A6-665D-4BCB-B2F0-4E0B7379F929', 1, 'HealthAndAggregatedUsage', 'HealthAndAggregatedUsage', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('05a7ac88-c77f-4a1c-9bcb-e90230fe6c60', '786288A6-665D-4BCB-B2F0-4E0B7379F929', 2, 'HealthAndMetadataEvents', 'HealthAndMetadataEvents', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('6be3c384-13ce-4638-8c5a-ee862632d835', '786288A6-665D-4BCB-B2F0-4E0B7379F929', 3, 'HealthOnly', 'HealthOnly', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 786288A6-665D-4BCB-B2F0-4E0B7379F929 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='786288A6-665D-4BCB-B2F0-4E0B7379F929';



/* Create Entity Relationship: MJ: Users -> MJ: Telemetry Configs (One To Many via ConsentChangedByUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'acd5d4ed-193f-4219-b76e-9d4043cf0eaf' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND [RelatedEntityJoinField] = 'ConsentChangedByUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('acd5d4ed-193f-4219-b76e-9d4043cf0eaf', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '9AF66544-E4BC-426F-B4B9-41540C2E6E24', 'ConsentChangedByUserID', 'One To Many', 1, 1, 167, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Credentials -> MJ: Telemetry Configs (One To Many via SigningKeyCredentialID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '4209e38c-7dd7-4f58-a833-5a2dff98e94c' OR ([EntityID] = '7E023DDF-82C6-4B0C-9650-8D35699B9FD0' AND [RelatedEntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND [RelatedEntityJoinField] = 'SigningKeyCredentialID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('4209e38c-7dd7-4f58-a833-5a2dff98e94c', '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', '9AF66544-E4BC-426F-B4B9-41540C2E6E24', 'SigningKeyCredentialID', 'One To Many', 1, 1, 21, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Telemetry Outbound Queues -> MJ: Telemetry Audit Logs (One To Many via OutboundQueueID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '8e27adfd-11d0-420c-9ffe-6a5d9a2552e1' OR ([EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND [RelatedEntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND [RelatedEntityJoinField] = 'OutboundQueueID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('8e27adfd-11d0-420c-9ffe-6a5d9a2552e1', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', 'OutboundQueueID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;



/* SQL text to update entity field related entity name field map for entity field ID 85D1E647-27CB-4903-8999-0F0ABE52D918 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='85D1E647-27CB-4903-8999-0F0ABE52D918', @RelatedEntityNameFieldMap='SigningKeyCredential';

/* SQL text to update entity field related entity name field map for entity field ID F81925EC-C6C8-4848-BDA8-2161E1A1D139 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='F81925EC-C6C8-4848-BDA8-2161E1A1D139', @RelatedEntityNameFieldMap='ConsentChangedByUser';

/* Index for Foreign Keys for TelemetryAuditLog */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Audit Logs
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key OutboundQueueID in table TelemetryAuditLog
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_TelemetryAuditLog_OutboundQueueID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[TelemetryAuditLog]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[TelemetryAuditLog]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'OutboundQueueID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_TelemetryAuditLog_OutboundQueueID ON [${flyway:defaultSchema}].[TelemetryAuditLog] ([OutboundQueueID]);

/* Base View SQL for MJ: Telemetry Audit Logs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Audit Logs
-- Item: vwTelemetryAuditLogs
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Telemetry Audit Logs
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  TelemetryAuditLog
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwTelemetryAuditLogs]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwTelemetryAuditLogs];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwTelemetryAuditLogs]
AS
SELECT
    t.*
FROM
    [${flyway:defaultSchema}].[TelemetryAuditLog] AS t
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwTelemetryAuditLogs] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Telemetry Audit Logs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Audit Logs
-- Item: Permissions for vwTelemetryAuditLogs
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwTelemetryAuditLogs] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Telemetry Audit Logs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Audit Logs
-- Item: spCreateTelemetryAuditLog
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR TelemetryAuditLog
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateTelemetryAuditLog]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateTelemetryAuditLog];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateTelemetryAuditLog]
    @ID uniqueidentifier = NULL,
    @OutboundQueueID_Clear bit = 0,
    @OutboundQueueID uniqueidentifier = NULL,
    @SinkKey nvarchar(100),
    @ConsentTier nvarchar(50),
    @PayloadHash nvarchar(64),
    @ManifestJSON nvarchar(MAX),
    @DispatchedAt datetimeoffset,
    @StatusCode int,
    @Success bit
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[TelemetryAuditLog]
            (
                [ID],
                [OutboundQueueID],
                [SinkKey],
                [ConsentTier],
                [PayloadHash],
                [ManifestJSON],
                [DispatchedAt],
                [StatusCode],
                [Success]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                CASE WHEN @OutboundQueueID_Clear = 1 THEN NULL ELSE ISNULL(@OutboundQueueID, NULL) END,
                @SinkKey,
                @ConsentTier,
                @PayloadHash,
                @ManifestJSON,
                @DispatchedAt,
                @StatusCode,
                @Success
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[TelemetryAuditLog]
            (
                [OutboundQueueID],
                [SinkKey],
                [ConsentTier],
                [PayloadHash],
                [ManifestJSON],
                [DispatchedAt],
                [StatusCode],
                [Success]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                CASE WHEN @OutboundQueueID_Clear = 1 THEN NULL ELSE ISNULL(@OutboundQueueID, NULL) END,
                @SinkKey,
                @ConsentTier,
                @PayloadHash,
                @ManifestJSON,
                @DispatchedAt,
                @StatusCode,
                @Success
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwTelemetryAuditLogs] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTelemetryAuditLog] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Telemetry Audit Logs */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTelemetryAuditLog] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Telemetry Audit Logs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Audit Logs
-- Item: spUpdateTelemetryAuditLog
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR TelemetryAuditLog
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateTelemetryAuditLog]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateTelemetryAuditLog];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateTelemetryAuditLog]
    @ID uniqueidentifier,
    @OutboundQueueID_Clear bit = 0,
    @OutboundQueueID uniqueidentifier = NULL,
    @SinkKey nvarchar(100) = NULL,
    @ConsentTier nvarchar(50) = NULL,
    @PayloadHash nvarchar(64) = NULL,
    @ManifestJSON nvarchar(MAX) = NULL,
    @DispatchedAt datetimeoffset = NULL,
    @StatusCode int = NULL,
    @Success bit = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[TelemetryAuditLog]
    SET
        [OutboundQueueID] = CASE WHEN @OutboundQueueID_Clear = 1 THEN NULL ELSE ISNULL(@OutboundQueueID, [OutboundQueueID]) END,
        [SinkKey] = ISNULL(@SinkKey, [SinkKey]),
        [ConsentTier] = ISNULL(@ConsentTier, [ConsentTier]),
        [PayloadHash] = ISNULL(@PayloadHash, [PayloadHash]),
        [ManifestJSON] = ISNULL(@ManifestJSON, [ManifestJSON]),
        [DispatchedAt] = ISNULL(@DispatchedAt, [DispatchedAt]),
        [StatusCode] = ISNULL(@StatusCode, [StatusCode]),
        [Success] = ISNULL(@Success, [Success]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwTelemetryAuditLogs] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwTelemetryAuditLogs]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTelemetryAuditLog] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the TelemetryAuditLog table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateTelemetryAuditLog]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateTelemetryAuditLog];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateTelemetryAuditLog
ON [${flyway:defaultSchema}].[TelemetryAuditLog]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[TelemetryAuditLog]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[TelemetryAuditLog] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Telemetry Audit Logs */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTelemetryAuditLog] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Telemetry Audit Logs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Audit Logs
-- Item: spDeleteTelemetryAuditLog
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR TelemetryAuditLog
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteTelemetryAuditLog]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteTelemetryAuditLog];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteTelemetryAuditLog]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[TelemetryAuditLog]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTelemetryAuditLog] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Telemetry Audit Logs */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTelemetryAuditLog] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for TelemetryConfig */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Configs
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key SigningKeyCredentialID in table TelemetryConfig
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_TelemetryConfig_SigningKeyCredentialID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[TelemetryConfig]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[TelemetryConfig]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SigningKeyCredentialID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_TelemetryConfig_SigningKeyCredentialID ON [${flyway:defaultSchema}].[TelemetryConfig] ([SigningKeyCredentialID]);

-- Index for foreign key ConsentChangedByUserID in table TelemetryConfig
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_TelemetryConfig_ConsentChangedByUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[TelemetryConfig]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[TelemetryConfig]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ConsentChangedByUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_TelemetryConfig_ConsentChangedByUserID ON [${flyway:defaultSchema}].[TelemetryConfig] ([ConsentChangedByUserID]);

/* Base View SQL for MJ: Telemetry Configs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Configs
-- Item: vwTelemetryConfigs
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Telemetry Configs
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  TelemetryConfig
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwTelemetryConfigs]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwTelemetryConfigs];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwTelemetryConfigs]
AS
SELECT
    t.*,
    MJCredential_SigningKeyCredentialID.[Name] AS [SigningKeyCredential],
    MJUser_ConsentChangedByUserID.[Name] AS [ConsentChangedByUser]
FROM
    [${flyway:defaultSchema}].[TelemetryConfig] AS t
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Credential] AS MJCredential_SigningKeyCredentialID
  ON
    [t].[SigningKeyCredentialID] = MJCredential_SigningKeyCredentialID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_ConsentChangedByUserID
  ON
    [t].[ConsentChangedByUserID] = MJUser_ConsentChangedByUserID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwTelemetryConfigs] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Telemetry Configs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Configs
-- Item: Permissions for vwTelemetryConfigs
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwTelemetryConfigs] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Telemetry Configs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Configs
-- Item: spCreateTelemetryConfig
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR TelemetryConfig
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateTelemetryConfig]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateTelemetryConfig];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateTelemetryConfig]
    @ID uniqueidentifier = NULL,
    @InstallID uniqueidentifier,
    @ConsentTier nvarchar(50) = NULL,
    @EndpointURL nvarchar(500) = NULL,
    @BatchCadenceMinutes int = NULL,
    @SigningKeyCredentialID_Clear bit = 0,
    @SigningKeyCredentialID uniqueidentifier = NULL,
    @KeyRegisteredAt_Clear bit = 0,
    @KeyRegisteredAt datetimeoffset = NULL,
    @ConsentChangedAt_Clear bit = 0,
    @ConsentChangedAt datetimeoffset = NULL,
    @ConsentChangedByUserID_Clear bit = 0,
    @ConsentChangedByUserID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[TelemetryConfig]
            (
                [ID],
                [InstallID],
                [ConsentTier],
                [EndpointURL],
                [BatchCadenceMinutes],
                [SigningKeyCredentialID],
                [KeyRegisteredAt],
                [ConsentChangedAt],
                [ConsentChangedByUserID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @InstallID,
                ISNULL(@ConsentTier, 'Off'),
                ISNULL(@EndpointURL, 'https://telemetry.memberjunction.org/v1/package'),
                ISNULL(@BatchCadenceMinutes, 60),
                CASE WHEN @SigningKeyCredentialID_Clear = 1 THEN NULL ELSE ISNULL(@SigningKeyCredentialID, NULL) END,
                CASE WHEN @KeyRegisteredAt_Clear = 1 THEN NULL ELSE ISNULL(@KeyRegisteredAt, NULL) END,
                CASE WHEN @ConsentChangedAt_Clear = 1 THEN NULL ELSE ISNULL(@ConsentChangedAt, NULL) END,
                CASE WHEN @ConsentChangedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@ConsentChangedByUserID, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[TelemetryConfig]
            (
                [InstallID],
                [ConsentTier],
                [EndpointURL],
                [BatchCadenceMinutes],
                [SigningKeyCredentialID],
                [KeyRegisteredAt],
                [ConsentChangedAt],
                [ConsentChangedByUserID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @InstallID,
                ISNULL(@ConsentTier, 'Off'),
                ISNULL(@EndpointURL, 'https://telemetry.memberjunction.org/v1/package'),
                ISNULL(@BatchCadenceMinutes, 60),
                CASE WHEN @SigningKeyCredentialID_Clear = 1 THEN NULL ELSE ISNULL(@SigningKeyCredentialID, NULL) END,
                CASE WHEN @KeyRegisteredAt_Clear = 1 THEN NULL ELSE ISNULL(@KeyRegisteredAt, NULL) END,
                CASE WHEN @ConsentChangedAt_Clear = 1 THEN NULL ELSE ISNULL(@ConsentChangedAt, NULL) END,
                CASE WHEN @ConsentChangedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@ConsentChangedByUserID, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwTelemetryConfigs] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTelemetryConfig] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Telemetry Configs */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTelemetryConfig] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Telemetry Configs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Configs
-- Item: spUpdateTelemetryConfig
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR TelemetryConfig
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateTelemetryConfig]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateTelemetryConfig];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateTelemetryConfig]
    @ID uniqueidentifier,
    @InstallID uniqueidentifier = NULL,
    @ConsentTier nvarchar(50) = NULL,
    @EndpointURL nvarchar(500) = NULL,
    @BatchCadenceMinutes int = NULL,
    @SigningKeyCredentialID_Clear bit = 0,
    @SigningKeyCredentialID uniqueidentifier = NULL,
    @KeyRegisteredAt_Clear bit = 0,
    @KeyRegisteredAt datetimeoffset = NULL,
    @ConsentChangedAt_Clear bit = 0,
    @ConsentChangedAt datetimeoffset = NULL,
    @ConsentChangedByUserID_Clear bit = 0,
    @ConsentChangedByUserID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[TelemetryConfig]
    SET
        [InstallID] = ISNULL(@InstallID, [InstallID]),
        [ConsentTier] = ISNULL(@ConsentTier, [ConsentTier]),
        [EndpointURL] = ISNULL(@EndpointURL, [EndpointURL]),
        [BatchCadenceMinutes] = ISNULL(@BatchCadenceMinutes, [BatchCadenceMinutes]),
        [SigningKeyCredentialID] = CASE WHEN @SigningKeyCredentialID_Clear = 1 THEN NULL ELSE ISNULL(@SigningKeyCredentialID, [SigningKeyCredentialID]) END,
        [KeyRegisteredAt] = CASE WHEN @KeyRegisteredAt_Clear = 1 THEN NULL ELSE ISNULL(@KeyRegisteredAt, [KeyRegisteredAt]) END,
        [ConsentChangedAt] = CASE WHEN @ConsentChangedAt_Clear = 1 THEN NULL ELSE ISNULL(@ConsentChangedAt, [ConsentChangedAt]) END,
        [ConsentChangedByUserID] = CASE WHEN @ConsentChangedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@ConsentChangedByUserID, [ConsentChangedByUserID]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwTelemetryConfigs] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwTelemetryConfigs]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTelemetryConfig] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the TelemetryConfig table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateTelemetryConfig]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateTelemetryConfig];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateTelemetryConfig
ON [${flyway:defaultSchema}].[TelemetryConfig]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[TelemetryConfig]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[TelemetryConfig] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Telemetry Configs */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTelemetryConfig] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Telemetry Configs */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Configs
-- Item: spDeleteTelemetryConfig
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR TelemetryConfig
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteTelemetryConfig]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteTelemetryConfig];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteTelemetryConfig]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[TelemetryConfig]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTelemetryConfig] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Telemetry Configs */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTelemetryConfig] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for TelemetryOutboundQueue */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Outbound Queues
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------;

/* Base View SQL for MJ: Telemetry Outbound Queues */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Outbound Queues
-- Item: vwTelemetryOutboundQueues
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Telemetry Outbound Queues
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  TelemetryOutboundQueue
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwTelemetryOutboundQueues]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwTelemetryOutboundQueues];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwTelemetryOutboundQueues]
AS
SELECT
    t.*
FROM
    [${flyway:defaultSchema}].[TelemetryOutboundQueue] AS t
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwTelemetryOutboundQueues] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Telemetry Outbound Queues */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Outbound Queues
-- Item: Permissions for vwTelemetryOutboundQueues
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwTelemetryOutboundQueues] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Telemetry Outbound Queues */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Outbound Queues
-- Item: spCreateTelemetryOutboundQueue
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR TelemetryOutboundQueue
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateTelemetryOutboundQueue]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateTelemetryOutboundQueue];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateTelemetryOutboundQueue]
    @ID uniqueidentifier = NULL,
    @SinkKey nvarchar(100),
    @ConsentTier nvarchar(50),
    @PayloadJSON nvarchar(MAX),
    @PayloadHash nvarchar(64),
    @WindowEnd datetimeoffset,
    @Status nvarchar(20) = NULL,
    @AttemptCount int = NULL,
    @NextAttemptAt datetimeoffset,
    @DeliveredAt_Clear bit = 0,
    @DeliveredAt datetimeoffset = NULL,
    @LastError_Clear bit = 0,
    @LastError nvarchar(1000) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[TelemetryOutboundQueue]
            (
                [ID],
                [SinkKey],
                [ConsentTier],
                [PayloadJSON],
                [PayloadHash],
                [WindowEnd],
                [Status],
                [AttemptCount],
                [NextAttemptAt],
                [DeliveredAt],
                [LastError]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @SinkKey,
                @ConsentTier,
                @PayloadJSON,
                @PayloadHash,
                @WindowEnd,
                ISNULL(@Status, 'Pending'),
                ISNULL(@AttemptCount, 0),
                @NextAttemptAt,
                CASE WHEN @DeliveredAt_Clear = 1 THEN NULL ELSE ISNULL(@DeliveredAt, NULL) END,
                CASE WHEN @LastError_Clear = 1 THEN NULL ELSE ISNULL(@LastError, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[TelemetryOutboundQueue]
            (
                [SinkKey],
                [ConsentTier],
                [PayloadJSON],
                [PayloadHash],
                [WindowEnd],
                [Status],
                [AttemptCount],
                [NextAttemptAt],
                [DeliveredAt],
                [LastError]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @SinkKey,
                @ConsentTier,
                @PayloadJSON,
                @PayloadHash,
                @WindowEnd,
                ISNULL(@Status, 'Pending'),
                ISNULL(@AttemptCount, 0),
                @NextAttemptAt,
                CASE WHEN @DeliveredAt_Clear = 1 THEN NULL ELSE ISNULL(@DeliveredAt, NULL) END,
                CASE WHEN @LastError_Clear = 1 THEN NULL ELSE ISNULL(@LastError, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwTelemetryOutboundQueues] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTelemetryOutboundQueue] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Telemetry Outbound Queues */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTelemetryOutboundQueue] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Telemetry Outbound Queues */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Outbound Queues
-- Item: spUpdateTelemetryOutboundQueue
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR TelemetryOutboundQueue
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateTelemetryOutboundQueue]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateTelemetryOutboundQueue];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateTelemetryOutboundQueue]
    @ID uniqueidentifier,
    @SinkKey nvarchar(100) = NULL,
    @ConsentTier nvarchar(50) = NULL,
    @PayloadJSON nvarchar(MAX) = NULL,
    @PayloadHash nvarchar(64) = NULL,
    @WindowEnd datetimeoffset = NULL,
    @Status nvarchar(20) = NULL,
    @AttemptCount int = NULL,
    @NextAttemptAt datetimeoffset = NULL,
    @DeliveredAt_Clear bit = 0,
    @DeliveredAt datetimeoffset = NULL,
    @LastError_Clear bit = 0,
    @LastError nvarchar(1000) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[TelemetryOutboundQueue]
    SET
        [SinkKey] = ISNULL(@SinkKey, [SinkKey]),
        [ConsentTier] = ISNULL(@ConsentTier, [ConsentTier]),
        [PayloadJSON] = ISNULL(@PayloadJSON, [PayloadJSON]),
        [PayloadHash] = ISNULL(@PayloadHash, [PayloadHash]),
        [WindowEnd] = ISNULL(@WindowEnd, [WindowEnd]),
        [Status] = ISNULL(@Status, [Status]),
        [AttemptCount] = ISNULL(@AttemptCount, [AttemptCount]),
        [NextAttemptAt] = ISNULL(@NextAttemptAt, [NextAttemptAt]),
        [DeliveredAt] = CASE WHEN @DeliveredAt_Clear = 1 THEN NULL ELSE ISNULL(@DeliveredAt, [DeliveredAt]) END,
        [LastError] = CASE WHEN @LastError_Clear = 1 THEN NULL ELSE ISNULL(@LastError, [LastError]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwTelemetryOutboundQueues] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwTelemetryOutboundQueues]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTelemetryOutboundQueue] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the TelemetryOutboundQueue table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateTelemetryOutboundQueue]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateTelemetryOutboundQueue];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateTelemetryOutboundQueue
ON [${flyway:defaultSchema}].[TelemetryOutboundQueue]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[TelemetryOutboundQueue]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[TelemetryOutboundQueue] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Telemetry Outbound Queues */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTelemetryOutboundQueue] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Telemetry Outbound Queues */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Outbound Queues
-- Item: spDeleteTelemetryOutboundQueue
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR TelemetryOutboundQueue
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteTelemetryOutboundQueue]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteTelemetryOutboundQueue];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteTelemetryOutboundQueue]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[TelemetryOutboundQueue]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTelemetryOutboundQueue] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Telemetry Outbound Queues */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTelemetryOutboundQueue] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for TelemetryWatermark */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Watermarks
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------;

/* Base View SQL for MJ: Telemetry Watermarks */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Watermarks
-- Item: vwTelemetryWatermarks
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Telemetry Watermarks
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  TelemetryWatermark
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwTelemetryWatermarks]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwTelemetryWatermarks];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwTelemetryWatermarks]
AS
SELECT
    t.*
FROM
    [${flyway:defaultSchema}].[TelemetryWatermark] AS t
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwTelemetryWatermarks] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Telemetry Watermarks */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Watermarks
-- Item: Permissions for vwTelemetryWatermarks
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwTelemetryWatermarks] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Telemetry Watermarks */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Watermarks
-- Item: spCreateTelemetryWatermark
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR TelemetryWatermark
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateTelemetryWatermark]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateTelemetryWatermark];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateTelemetryWatermark]
    @ID uniqueidentifier = NULL,
    @SectionKey nvarchar(100),
    @LastSentThrough datetimeoffset
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[TelemetryWatermark]
            (
                [ID],
                [SectionKey],
                [LastSentThrough]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @SectionKey,
                @LastSentThrough
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[TelemetryWatermark]
            (
                [SectionKey],
                [LastSentThrough]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @SectionKey,
                @LastSentThrough
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwTelemetryWatermarks] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTelemetryWatermark] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Telemetry Watermarks */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateTelemetryWatermark] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Telemetry Watermarks */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Watermarks
-- Item: spUpdateTelemetryWatermark
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR TelemetryWatermark
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateTelemetryWatermark]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateTelemetryWatermark];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateTelemetryWatermark]
    @ID uniqueidentifier,
    @SectionKey nvarchar(100) = NULL,
    @LastSentThrough datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[TelemetryWatermark]
    SET
        [SectionKey] = ISNULL(@SectionKey, [SectionKey]),
        [LastSentThrough] = ISNULL(@LastSentThrough, [LastSentThrough]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwTelemetryWatermarks] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwTelemetryWatermarks]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTelemetryWatermark] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the TelemetryWatermark table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateTelemetryWatermark]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateTelemetryWatermark];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateTelemetryWatermark
ON [${flyway:defaultSchema}].[TelemetryWatermark]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[TelemetryWatermark]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[TelemetryWatermark] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Telemetry Watermarks */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateTelemetryWatermark] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Telemetry Watermarks */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Telemetry Watermarks
-- Item: spDeleteTelemetryWatermark
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR TelemetryWatermark
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteTelemetryWatermark]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteTelemetryWatermark];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteTelemetryWatermark]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[TelemetryWatermark]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTelemetryWatermark] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Telemetry Watermarks */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteTelemetryWatermark] TO [cdp_Developer], [cdp_Integration];

/* SQL text to insert 2 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '17ca9b45-9ac3-4f5d-96f1-eb84faf619b4' OR (EntityID = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND Name = 'SigningKeyCredential')) BEGIN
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
            '17ca9b45-9ac3-4f5d-96f1-eb84faf619b4',
            '9AF66544-E4BC-426F-B4B9-41540C2E6E24', -- Entity: MJ: Telemetry Configs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'),
            'SigningKeyCredential',
            'Signing Key Credential',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ec826f4b-75c9-4821-8c4d-a6d2d3cfb7e2' OR (EntityID = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND Name = 'ConsentChangedByUser')) BEGIN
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
            'ec826f4b-75c9-4821-8c4d-a6d2d3cfb7e2',
            '9AF66544-E4BC-426F-B4B9-41540C2E6E24', -- Entity: MJ: Telemetry Configs
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'),
            'ConsentChangedByUser',
            'Consent Changed By User',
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

/* SQL text to sync entity indexes (3 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '2fcc9bd3-d9d0-4309-88e6-6a74abd1e00b', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', 'IDX_AUTO_MJ_FKEY_TelemetryAuditLog_OutboundQueueID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_TelemetryAuditLog_OutboundQueueID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '784dffcd-5fc1-4123-9a06-0788d0f1bedc', ei.[ID], 'AB7CB1B6-3506-47C0-A6C6-08A5354F78B0', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_TelemetryAuditLog_OutboundQueueID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '2914006d-a90a-409c-b30e-da083953f248', '9AF66544-E4BC-426F-B4B9-41540C2E6E24', 'IDX_AUTO_MJ_FKEY_TelemetryConfig_ConsentChangedByUserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_TelemetryConfig_ConsentChangedByUserID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c7b8112c-9ab0-42f4-826d-c553779d4cb0', ei.[ID], 'F81925EC-C6C8-4848-BDA8-2161E1A1D139', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_TelemetryConfig_ConsentChangedByUserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '1562f45e-3efe-4d68-bbc2-16a5c8f4b093', '9AF66544-E4BC-426F-B4B9-41540C2E6E24', 'IDX_AUTO_MJ_FKEY_TelemetryConfig_SigningKeyCredentialID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_TelemetryConfig_SigningKeyCredentialID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '79c75de3-ad31-4a60-9bb8-ea8615f53f94', ei.[ID], '85D1E647-27CB-4903-8999-0F0ABE52D918', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_TelemetryConfig_SigningKeyCredentialID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

/* Set field properties for entity */

               UPDATE [${flyway:defaultSchema}].[EntityField]
               SET IsNameField = 1
               WHERE ID = '9233A2B4-FA5B-41E5-9E9E-340A9768751E'
               AND AutoUpdateIsNameField = 1;

/* Set field properties for entity */

               UPDATE [${flyway:defaultSchema}].[EntityField]
               SET IsNameField = 1
               WHERE ID = '31A0D697-B9A4-4FF5-B2E1-17337A583E7C'
               AND AutoUpdateIsNameField = 1;

               UPDATE [${flyway:defaultSchema}].[EntityField]
               SET DefaultInView = 1
               WHERE ID = 'AEB70638-BA1B-458C-87BD-174D3908B160'
               AND AutoUpdateDefaultInView = 1;

/* Set field properties for entity */

               UPDATE [${flyway:defaultSchema}].[EntityField]
               SET DefaultInView = 1
               WHERE ID = 'CE225303-A7C9-4F1A-8920-1B75842BD229'
               AND AutoUpdateDefaultInView = 1;

               UPDATE [${flyway:defaultSchema}].[EntityField]
               SET DefaultInView = 1
               WHERE ID = '39DFB546-AAC6-4492-9D12-A67268F974C7'
               AND AutoUpdateDefaultInView = 1;

               UPDATE [${flyway:defaultSchema}].[EntityField]
               SET DefaultInView = 1
               WHERE ID = '7CA161D3-70E9-4A0A-B6DF-D7C8E836F2F7'
               AND AutoUpdateDefaultInView = 1;

               UPDATE [${flyway:defaultSchema}].[EntityField]
               SET DefaultInView = 1
               WHERE ID = '1EEF98F6-CF84-40D0-937E-20B58DA4D7FF'
               AND AutoUpdateDefaultInView = 1;

/* Set field properties for entity */

               UPDATE [${flyway:defaultSchema}].[EntityField]
               SET DefaultInView = 1
               WHERE ID = '49185A1C-06E0-41F9-912C-E210FC52A7DF'
               AND AutoUpdateDefaultInView = 1;

               UPDATE [${flyway:defaultSchema}].[EntityField]
               SET DefaultInView = 1
               WHERE ID = '9EEC641F-1DE0-4EDF-AE8D-1D3B378AB4A7'
               AND AutoUpdateDefaultInView = 1;

               UPDATE [${flyway:defaultSchema}].[EntityField]
               SET DefaultInView = 1
               WHERE ID = '329A7216-4935-4533-932D-5E6B1420EB36'
               AND AutoUpdateDefaultInView = 1;

/* Set categories for 5 fields */

-- UPDATE Entity Field Category Info MJ: Telemetry Watermarks.ID 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'System Metadata',
   GeneratedFormSection = 'Category'
WHERE 
   ID = 'B8F3BB7B-3C01-4A45-A506-036221B9E3D1';

-- UPDATE Entity Field Category Info MJ: Telemetry Watermarks.SectionKey 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Watermark Details',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '9233A2B4-FA5B-41E5-9E9E-340A9768751E';

-- UPDATE Entity Field Category Info MJ: Telemetry Watermarks.LastSentThrough 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Watermark Details',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '60B6DB54-FA9D-4CD0-972C-B0C6124916D8';

-- UPDATE Entity Field Category Info MJ: Telemetry Watermarks.__mj_CreatedAt 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'System Metadata',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '392DF4F9-48CC-4C3E-83A5-6B4F4D7BB701';

-- UPDATE Entity Field Category Info MJ: Telemetry Watermarks.__mj_UpdatedAt 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'System Metadata',
   GeneratedFormSection = 'Category'
WHERE 
   ID = 'FD0A7868-2CF7-485B-8D75-9C0552FF01B3';

/* Set entity icon to fa fa-water */

               UPDATE [${flyway:defaultSchema}].[Entity]
               SET [Icon] = 'fa fa-water', [__mj_UpdatedAt] = GETUTCDATE()
               WHERE [ID] = '48188A03-A3FC-4796-A55B-16A210A8C969';

/* Insert FieldCategoryInfo setting for entity */
IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntitySetting] WHERE [EntityID] = '48188A03-A3FC-4796-A55B-16A210A8C969' AND [Name] = 'FieldCategoryInfo'
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntitySetting] ([ID], [EntityID], [Name], [Value], [__mj_CreatedAt], [__mj_UpdatedAt])
               VALUES ('1ec67f04-afb4-5b95-8ef1-31f17245f3af', '48188A03-A3FC-4796-A55B-16A210A8C969', 'FieldCategoryInfo', '{
  "System Metadata": {
    "description": "System-managed audit and tracking fields",
    "icon": "fa fa-cog"
  },
  "Watermark Details": {
    "description": "Payload section keys and watermark timestamp tracking",
    "icon": "fa fa-clock"
  }
}', GETUTCDATE(), GETUTCDATE())
   END;

/* Insert FieldCategoryIcons setting (legacy) */
IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntitySetting] WHERE [EntityID] = '48188A03-A3FC-4796-A55B-16A210A8C969' AND [Name] = 'FieldCategoryIcons'
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntitySetting] ([ID], [EntityID], [Name], [Value], [__mj_CreatedAt], [__mj_UpdatedAt])
               VALUES ('6980e654-2a6f-5d5f-9e17-cbc99e3a4fe0', '48188A03-A3FC-4796-A55B-16A210A8C969', 'FieldCategoryIcons', '{
  "System Metadata": "fa fa-cog",
  "Watermark Details": "fa fa-clock"
}', GETUTCDATE(), GETUTCDATE())
   END;

/* Set DefaultForNewUser=false for NEW entity (category: system, confidence: high) */

         UPDATE [${flyway:defaultSchema}].[ApplicationEntity]
         SET [DefaultForNewUser] = 0, [__mj_UpdatedAt] = GETUTCDATE()
         WHERE [EntityID] = '48188A03-A3FC-4796-A55B-16A210A8C969';

/* Set categories for 13 fields */

-- UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.ID 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'System Metadata',
   GeneratedFormSection = 'Category'
WHERE 
   ID = 'CE225303-A7C9-4F1A-8920-1B75842BD229';

-- UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.SinkKey 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Package Details',
   GeneratedFormSection = 'Category'
WHERE 
   ID = 'BA4CB7F0-086F-4ADF-85C0-4C5F890D6BBB';

-- UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.ConsentTier 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Package Details',
   GeneratedFormSection = 'Category'
WHERE 
   ID = 'F2EDDD36-0A4F-4F83-A323-33F9B20904AF';

-- UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.PayloadJSON 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Package Details',
   GeneratedFormSection = 'Category',
   ExtendedType = 'JSON'
WHERE 
   ID = '5B80C028-A368-4DF3-B6BF-321C78D5C2D8';

-- UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.PayloadHash 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Package Details',
   GeneratedFormSection = 'Category'
WHERE 
   ID = 'E23FA852-24BE-4FA0-8A68-090C9F315F67';

-- UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.WindowEnd 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Package Details',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '39DFB546-AAC6-4492-9D12-A67268F974C7';

-- UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.Status 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Delivery Status',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '7CA161D3-70E9-4A0A-B6DF-D7C8E836F2F7';

-- UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.AttemptCount 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Delivery Status',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '1EEF98F6-CF84-40D0-937E-20B58DA4D7FF';

-- UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.NextAttemptAt 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Delivery Status',
   GeneratedFormSection = 'Category'
WHERE 
   ID = 'F9625E4B-9453-49D6-8E21-B8787D8B2613';

-- UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.DeliveredAt 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Delivery Status',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '97806FF6-802F-45C6-ABF8-FA37020AAD7E';

-- UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.LastError 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Delivery Status',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '3ABEF1FE-799B-469C-BF2F-387CB20A1EBA';

-- UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.__mj_CreatedAt 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'System Metadata',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '2C6BF592-15DA-46F4-A0A0-E2AF53E09E6A';

-- UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.__mj_UpdatedAt 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'System Metadata',
   GeneratedFormSection = 'Category'
WHERE 
   ID = 'A28CBFA0-67E7-47CE-BFA2-622514562B7E';

/* Set categories for 13 fields */

-- UPDATE Entity Field Category Info MJ: Telemetry Configs.ID 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'System Metadata',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '1CFAF407-01EF-4E39-8B6D-068BDA80109E';

-- UPDATE Entity Field Category Info MJ: Telemetry Configs.InstallID 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Telemetry Configuration',
   GeneratedFormSection = 'Category'
WHERE 
   ID = 'D2172117-3F83-4005-911D-0D71DD990AE0';

-- UPDATE Entity Field Category Info MJ: Telemetry Configs.ConsentTier 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Telemetry Configuration',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '31A0D697-B9A4-4FF5-B2E1-17337A583E7C';

-- UPDATE Entity Field Category Info MJ: Telemetry Configs.EndpointURL 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Telemetry Configuration',
   GeneratedFormSection = 'Category',
   ExtendedType = 'URL'
WHERE 
   ID = '35C403CE-0C75-42A2-91E5-8E940C99B28B';

-- UPDATE Entity Field Category Info MJ: Telemetry Configs.BatchCadenceMinutes 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Telemetry Configuration',
   GeneratedFormSection = 'Category'
WHERE 
   ID = 'F2FE7DBE-3E1A-4A4D-BCDA-2FC0285471CD';

-- UPDATE Entity Field Category Info MJ: Telemetry Configs.SigningKeyCredentialID 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Security and Credentials',
   GeneratedFormSection = 'Category',
   DisplayName = 'Signing Key Credential'
WHERE 
   ID = '85D1E647-27CB-4903-8999-0F0ABE52D918';

-- UPDATE Entity Field Category Info MJ: Telemetry Configs.KeyRegisteredAt 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Security and Credentials',
   GeneratedFormSection = 'Category'
WHERE 
   ID = 'AEB70638-BA1B-458C-87BD-174D3908B160';

-- UPDATE Entity Field Category Info MJ: Telemetry Configs.SigningKeyCredential 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Security and Credentials',
   GeneratedFormSection = 'Category',
   DisplayName = 'Signing Key Credential Details'
WHERE 
   ID = '17CA9B45-9AC3-4F5D-96F1-EB84FAF619B4';

-- UPDATE Entity Field Category Info MJ: Telemetry Configs.ConsentChangedAt 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Audit and History',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '63CDE070-DCC9-42E2-AEE6-4DB39AC656EC';

-- UPDATE Entity Field Category Info MJ: Telemetry Configs.ConsentChangedByUserID 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Audit and History',
   GeneratedFormSection = 'Category',
   DisplayName = 'Consent Changed By User'
WHERE 
   ID = 'F81925EC-C6C8-4848-BDA8-2161E1A1D139';

-- UPDATE Entity Field Category Info MJ: Telemetry Configs.ConsentChangedByUser 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Audit and History',
   GeneratedFormSection = 'Category',
   DisplayName = 'Consent Changed By User Details'
WHERE 
   ID = 'EC826F4B-75C9-4821-8C4D-A6D2D3CFB7E2';

-- UPDATE Entity Field Category Info MJ: Telemetry Configs.__mj_CreatedAt 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'System Metadata',
   GeneratedFormSection = 'Category'
WHERE 
   ID = 'D64F2A90-A768-4720-9B53-781E7B1A6041';

-- UPDATE Entity Field Category Info MJ: Telemetry Configs.__mj_UpdatedAt 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'System Metadata',
   GeneratedFormSection = 'Category'
WHERE 
   ID = 'BE783310-72EE-4350-9805-B85178E9E7C0';

/* Set entity icon to fa fa-paper-plane */

               UPDATE [${flyway:defaultSchema}].[Entity]
               SET [Icon] = 'fa fa-paper-plane', [__mj_UpdatedAt] = GETUTCDATE()
               WHERE [ID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7';

/* Insert FieldCategoryInfo setting for entity */
IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntitySetting] WHERE [EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND [Name] = 'FieldCategoryInfo'
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntitySetting] ([ID], [EntityID], [Name], [Value], [__mj_CreatedAt], [__mj_UpdatedAt])
               VALUES ('a4dad92e-749f-5c55-9049-600151feaa7f', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', 'FieldCategoryInfo', '{
  "Delivery Status": {
    "description": "Delivery tracking, attempt counts, scheduling, and error states",
    "icon": "fa fa-shipping-fast"
  },
  "Package Details": {
    "description": "Core contents, metadata, and configuration of the telemetry package",
    "icon": "fa fa-box"
  },
  "System Metadata": {
    "description": "System-managed audit and identification fields",
    "icon": "fa fa-cog"
  }
}', GETUTCDATE(), GETUTCDATE())
   END;

/* Insert FieldCategoryIcons setting (legacy) */
IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntitySetting] WHERE [EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND [Name] = 'FieldCategoryIcons'
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntitySetting] ([ID], [EntityID], [Name], [Value], [__mj_CreatedAt], [__mj_UpdatedAt])
               VALUES ('338c5971-544a-58a4-9a32-6e4b5f37d1b9', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', 'FieldCategoryIcons', '{
  "Delivery Status": "fa fa-shipping-fast",
  "Package Details": "fa fa-box",
  "System Metadata": "fa fa-cog"
}', GETUTCDATE(), GETUTCDATE())
   END;

/* Set entity icon to fa fa-sliders-h */

               UPDATE [${flyway:defaultSchema}].[Entity]
               SET [Icon] = 'fa fa-sliders-h', [__mj_UpdatedAt] = GETUTCDATE()
               WHERE [ID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24';

/* Set DefaultForNewUser=false for NEW entity (category: system, confidence: high) */

         UPDATE [${flyway:defaultSchema}].[ApplicationEntity]
         SET [DefaultForNewUser] = 0, [__mj_UpdatedAt] = GETUTCDATE()
         WHERE [EntityID] = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7';

/* Insert FieldCategoryInfo setting for entity */
IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntitySetting] WHERE [EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND [Name] = 'FieldCategoryInfo'
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntitySetting] ([ID], [EntityID], [Name], [Value], [__mj_CreatedAt], [__mj_UpdatedAt])
               VALUES ('827bff86-93ab-5234-8112-a6246d47aef4', '9AF66544-E4BC-426F-B4B9-41540C2E6E24', 'FieldCategoryInfo', '{
  "Audit and History": {
    "description": "Tracking information on who changed consent settings and when",
    "icon": "fa fa-history"
  },
  "Security and Credentials": {
    "description": "HMAC signing keys and credential registration details",
    "icon": "fa fa-lock"
  },
  "System Metadata": {
    "description": "System-managed audit and tracking fields",
    "icon": "fa fa-cog"
  },
  "Telemetry Configuration": {
    "description": "Settings governing telemetry collection, endpoints, and batching frequencies",
    "icon": "fa fa-sliders-h"
  }
}', GETUTCDATE(), GETUTCDATE())
   END;

/* Insert FieldCategoryIcons setting (legacy) */
IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntitySetting] WHERE [EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND [Name] = 'FieldCategoryIcons'
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntitySetting] ([ID], [EntityID], [Name], [Value], [__mj_CreatedAt], [__mj_UpdatedAt])
               VALUES ('24993736-957a-5694-a786-5004c0163d5c', '9AF66544-E4BC-426F-B4B9-41540C2E6E24', 'FieldCategoryIcons', '{
  "Audit and History": "fa fa-history",
  "Security and Credentials": "fa fa-lock",
  "System Metadata": "fa fa-cog",
  "Telemetry Configuration": "fa fa-sliders-h"
}', GETUTCDATE(), GETUTCDATE())
   END;

/* Set DefaultForNewUser=false for NEW entity (category: system, confidence: high) */

         UPDATE [${flyway:defaultSchema}].[ApplicationEntity]
         SET [DefaultForNewUser] = 0, [__mj_UpdatedAt] = GETUTCDATE()
         WHERE [EntityID] = '9AF66544-E4BC-426F-B4B9-41540C2E6E24';

/* Set categories for 11 fields */

-- UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.ID 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'System Metadata',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '30086296-0177-4968-A605-1137C9BA71AD';

-- UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.OutboundQueueID 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Delivery Details',
   GeneratedFormSection = 'Category'
WHERE 
   ID = 'AB7CB1B6-3506-47C0-A6C6-08A5354F78B0';

-- UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.SinkKey 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Delivery Details',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '36B3205F-3EAF-4BEC-9E0F-0BC2744F9BCB';

-- UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.ConsentTier 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Delivery Details',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '786288A6-665D-4BCB-B2F0-4E0B7379F929';

-- UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.PayloadHash 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Payload Information',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '5E4D57EE-16B9-41C2-9CD3-525569FAF727';

-- UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.ManifestJSON 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Payload Information',
   GeneratedFormSection = 'Category',
   ExtendedType = 'JSON'
WHERE 
   ID = 'C16B5C97-7D9A-4247-A41D-C86D49C4DD5A';

-- UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.DispatchedAt 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Status and Timing',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '49185A1C-06E0-41F9-912C-E210FC52A7DF';

-- UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.StatusCode 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Status and Timing',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '9EEC641F-1DE0-4EDF-AE8D-1D3B378AB4A7';

-- UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.Success 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'Status and Timing',
   GeneratedFormSection = 'Category'
WHERE 
   ID = '329A7216-4935-4533-932D-5E6B1420EB36';

-- UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.__mj_CreatedAt 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'System Metadata',
   GeneratedFormSection = 'Category'
WHERE 
   ID = 'BCBF76BD-2C55-412B-B903-31D3469EB917';

-- UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.__mj_UpdatedAt 
UPDATE [${flyway:defaultSchema}].[EntityField]
SET 
   Category = 'System Metadata',
   GeneratedFormSection = 'Category'
WHERE 
   ID = 'CAB03728-3CB9-434D-A927-0D264DFF4D0F';

/* Set entity icon to fa fa-history */

               UPDATE [${flyway:defaultSchema}].[Entity]
               SET [Icon] = 'fa fa-history', [__mj_UpdatedAt] = GETUTCDATE()
               WHERE [ID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3';

/* Insert FieldCategoryInfo setting for entity */
IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntitySetting] WHERE [EntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND [Name] = 'FieldCategoryInfo'
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntitySetting] ([ID], [EntityID], [Name], [Value], [__mj_CreatedAt], [__mj_UpdatedAt])
               VALUES ('51579390-6e47-561f-a0de-8eb25641a32a', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', 'FieldCategoryInfo', '{
  "Delivery Details": {
    "description": "Information regarding the delivery attempt and queue parameters",
    "icon": "fa fa-paper-plane"
  },
  "Payload Information": {
    "description": "Details and cryptographic hashes of the payload contents",
    "icon": "fa fa-file-code"
  },
  "Status and Timing": {
    "description": "Execution timestamps, HTTP status codes, and success results",
    "icon": "fa fa-clock"
  },
  "System Metadata": {
    "description": "System-managed audit and tracking fields",
    "icon": "fa fa-cog"
  }
}', GETUTCDATE(), GETUTCDATE())
   END;

/* Insert FieldCategoryIcons setting (legacy) */
IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntitySetting] WHERE [EntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND [Name] = 'FieldCategoryIcons'
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntitySetting] ([ID], [EntityID], [Name], [Value], [__mj_CreatedAt], [__mj_UpdatedAt])
               VALUES ('7115d6d4-c897-5432-be4f-c6af002ea162', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', 'FieldCategoryIcons', '{
  "Delivery Details": "fa fa-paper-plane",
  "Payload Information": "fa fa-file-code",
  "Status and Timing": "fa fa-clock",
  "System Metadata": "fa fa-cog"
}', GETUTCDATE(), GETUTCDATE())
   END;

/* Set DefaultForNewUser=false for NEW entity (category: system, confidence: high) */

         UPDATE [${flyway:defaultSchema}].[ApplicationEntity]
         SET [DefaultForNewUser] = 0, [__mj_UpdatedAt] = GETUTCDATE()
         WHERE [EntityID] = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3';

/* Generated Validation Functions for MJ: Telemetry Configs */
-- CHECK constraint for MJ: Telemetry Configs: Field: BatchCadenceMinutes was newly set or modified since the last generation of the validation function, the code was regenerated and updating the GeneratedCode table with the new generated validation function
IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[GeneratedCode] WHERE [CategoryID] = (SELECT [ID] FROM [${flyway:defaultSchema}].[vwGeneratedCodeCategories] WHERE [Name]='CodeGen: Validators') AND [LinkedEntityID] = 'DF238F34-2837-EF11-86D4-6045BDEE16E6' AND [LinkedRecordPrimaryKey] = 'F2FE7DBE-3E1A-4A4D-BCDA-2FC0285471CD'
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[GeneratedCode] ([ID], [CategoryID], [GeneratedByModelID], [GeneratedAt], [Language], [Status], [Source], [Code], [Description], [Name], [LinkedEntityID], [LinkedRecordPrimaryKey])
VALUES ('32dad724-5298-43b3-b0e0-b1225801eb6f', (SELECT [ID] FROM [${flyway:defaultSchema}].[vwGeneratedCodeCategories] WHERE [Name]='CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', GETUTCDATE(), 'TypeScript', 'Approved', '([BatchCadenceMinutes]>=(5))', 'public ValidateBatchCadenceMinutesMinimum(result: ValidationResult) {
	if (this.BatchCadenceMinutes < 5) {
		result.Errors.push(new ValidationErrorInfo(
			"BatchCadenceMinutes",
			"Batch cadence minutes must be at least 5.",
			this.BatchCadenceMinutes,
			ValidationErrorType.Failure
		));
	}
}', 'Batch cadence minutes must be at least 5 minutes', 'ValidateBatchCadenceMinutesMinimum', 'DF238F34-2837-EF11-86D4-6045BDEE16E6', 'F2FE7DBE-3E1A-4A4D-BCDA-2FC0285471CD')
   END;
