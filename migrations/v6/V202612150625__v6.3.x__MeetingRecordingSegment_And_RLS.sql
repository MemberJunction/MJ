/*
 * Migration: MeetingRecordingSegment Table and Native RLS Support (D4)
 *
 * Adds ${flyway:defaultSchema}.MeetingRecordingSegment to support multi-segment pause/resume cloud recording,
 * AudioOnly/Composite/PerTrack recording modes, idempotent LiveKit egress_ended registration
 * (via unique EgressID), and ordered post-meeting playlist replay under strict host/participant RLS.
 */

-- =============================================================================
-- 1. Create MeetingRecordingSegment table (CodeGen adds __mj_CreatedAt/__mj_UpdatedAt)
-- =============================================================================
CREATE TABLE [${flyway:defaultSchema}].[MeetingRecordingSegment] (
    [ID]              UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_MeetingRecordingSegment_ID] DEFAULT NEWSEQUENTIALID()
        CONSTRAINT [PK_MeetingRecordingSegment] PRIMARY KEY,
    [MeetingID]       UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [FK_MeetingRecordingSegment_Meeting] FOREIGN KEY REFERENCES [${flyway:defaultSchema}].[Meeting]([ID]),
    [FileID]          UNIQUEIDENTIFIER NULL
        CONSTRAINT [FK_MeetingRecordingSegment_File] FOREIGN KEY REFERENCES [${flyway:defaultSchema}].[File]([ID]),
    [EgressID]        NVARCHAR(200) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [SegmentIndex]    INT NOT NULL
        CONSTRAINT [CK_MeetingRecordingSegment_SegmentIndex] CHECK ([SegmentIndex] >= 1),
    [RecordingMode]   NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_MeetingRecordingSegment_RecordingMode] DEFAULT N'Composite'
        CONSTRAINT [CK_MeetingRecordingSegment_RecordingMode] CHECK ([RecordingMode] IN (N'Composite', N'AudioOnly', N'PerTrack')),
    [Status]          NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_MeetingRecordingSegment_Status] DEFAULT N'Recording'
        CONSTRAINT [CK_MeetingRecordingSegment_Status] CHECK ([Status] IN (N'Recording', N'Processing', N'Ready', N'Failed')),
    [StartedAt]       DATETIMEOFFSET NOT NULL
        CONSTRAINT [DF_MeetingRecordingSegment_StartedAt] DEFAULT SYSDATETIMEOFFSET(),
    [EndedAt]         DATETIMEOFFSET NULL,
    [DurationSeconds] INT NULL
        CONSTRAINT [CK_MeetingRecordingSegment_Duration] CHECK ([DurationSeconds] IS NULL OR [DurationSeconds] >= 0),
    [FileSizeBytes]   BIGINT NULL
        CONSTRAINT [CK_MeetingRecordingSegment_FileSize] CHECK ([FileSizeBytes] IS NULL OR [FileSizeBytes] >= 0),
    [MimeType]        NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ErrorMessage]    NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    CONSTRAINT [UQ_MeetingRecordingSegment_MeetingID_SegmentIndex] UNIQUE ([MeetingID], [SegmentIndex]),
    CONSTRAINT [UQ_MeetingRecordingSegment_EgressID] UNIQUE ([EgressID])
);
GO

CREATE NONCLUSTERED INDEX [IX_MeetingRecordingSegment_MeetingID]
    ON [${flyway:defaultSchema}].[MeetingRecordingSegment]([MeetingID]);
GO

CREATE NONCLUSTERED INDEX [IX_MeetingRecordingSegment_FileID]
    ON [${flyway:defaultSchema}].[MeetingRecordingSegment]([FileID])
    WHERE [FileID] IS NOT NULL;
GO

EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Ordered cloud recording segments produced by LiveKit egress runs for a meeting, supporting pause/resume multi-segment replay and idempotent webhook registration.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingRecordingSegment';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'FK to the Meeting that owns this recording segment.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingRecordingSegment',
    @level2type = N'COLUMN', @level2name = N'MeetingID';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Optional FK to the MJ: Files record created once egress completes and registers the output media.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingRecordingSegment',
    @level2type = N'COLUMN', @level2name = N'FileID';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Unique LiveKit egress identifier used to correlate pause/resume runs and enforce idempotent egress_ended webhook processing.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingRecordingSegment',
    @level2type = N'COLUMN', @level2name = N'EgressID';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'1-based chronological segment ordinal within the meeting recording playlist.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingRecordingSegment',
    @level2type = N'COLUMN', @level2name = N'SegmentIndex';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'LiveKit egress capture mode: Composite (audio+video), AudioOnly, or PerTrack.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingRecordingSegment',
    @level2type = N'COLUMN', @level2name = N'RecordingMode';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Lifecycle status of the recording segment: Recording, Processing, Ready, or Failed.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingRecordingSegment',
    @level2type = N'COLUMN', @level2name = N'Status';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Timestamp with offset when this recording segment began capturing.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingRecordingSegment',
    @level2type = N'COLUMN', @level2name = N'StartedAt';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Timestamp with offset when this recording segment finished or failed.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingRecordingSegment',
    @level2type = N'COLUMN', @level2name = N'EndedAt';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Recorded duration of this segment in whole seconds.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingRecordingSegment',
    @level2type = N'COLUMN', @level2name = N'DurationSeconds';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Output media file size in bytes as reported by LiveKit egress.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingRecordingSegment',
    @level2type = N'COLUMN', @level2name = N'FileSizeBytes';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'MIME type of the recorded segment media (e.g., video/mp4 or audio/mp4).',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingRecordingSegment',
    @level2type = N'COLUMN', @level2name = N'MimeType';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Diagnostic error message populated when Status is Failed.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingRecordingSegment',
    @level2type = N'COLUMN', @level2name = N'ErrorMessage';
GO






















































-- =============================================================================
-- CodeGen Output for MJ: Meeting Recording Segments
-- =============================================================================
/* SQL generated to create new entity MJ: Meeting Recording Segments */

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
         '32b37498-8c27-4240-a557-c046af0f91c1',
         'MJ: Meeting Recording Segments',
         'Meeting Recording Segments',
         'Ordered cloud recording segments produced by LiveKit egress runs for a meeting, supporting pause/resume multi-segment replay and idempotent webhook registration.',
         NULL,
         'MeetingRecordingSegment',
         'vwMeetingRecordingSegments',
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

/* SQL generated to add entity MJ: Meeting Recording Segments to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '32b37498-8c27-4240-a557-c046af0f91c1', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: Meeting Recording Segments for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('32b37498-8c27-4240-a557-c046af0f91c1' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('32b37498-8c27-4240-a557-c046af0f91c1' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Meeting Recording Segments for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('32b37498-8c27-4240-a557-c046af0f91c1' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('32b37498-8c27-4240-a557-c046af0f91c1' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Meeting Recording Segments for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('32b37498-8c27-4240-a557-c046af0f91c1' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('32b37498-8c27-4240-a557-c046af0f91c1' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.MeetingRecordingSegment */
ALTER TABLE [${flyway:defaultSchema}].[MeetingRecordingSegment] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.MeetingRecordingSegment */
UPDATE [${flyway:defaultSchema}].[MeetingRecordingSegment] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.MeetingRecordingSegment */
ALTER TABLE [${flyway:defaultSchema}].[MeetingRecordingSegment] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.MeetingRecordingSegment */
ALTER TABLE [${flyway:defaultSchema}].[MeetingRecordingSegment] ADD CONSTRAINT [DF___mj_MeetingRecordingSegment___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.MeetingRecordingSegment */
ALTER TABLE [${flyway:defaultSchema}].[MeetingRecordingSegment] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.MeetingRecordingSegment */
UPDATE [${flyway:defaultSchema}].[MeetingRecordingSegment] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.MeetingRecordingSegment */
ALTER TABLE [${flyway:defaultSchema}].[MeetingRecordingSegment] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.MeetingRecordingSegment */
ALTER TABLE [${flyway:defaultSchema}].[MeetingRecordingSegment] ADD CONSTRAINT [DF___mj_MeetingRecordingSegment___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to insert 15 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1e1ec1e9-af21-43c5-b984-6308dc48a743' OR (EntityID = '32B37498-8C27-4240-A557-C046AF0F91C1' AND Name = 'ID')) BEGIN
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
            '1e1ec1e9-af21-43c5-b984-6308dc48a743',
            '32B37498-8C27-4240-A557-C046AF0F91C1', -- Entity: MJ: Meeting Recording Segments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e43de0a7-3060-4ca1-9498-5798af1ccba8' OR (EntityID = '32B37498-8C27-4240-A557-C046AF0F91C1' AND Name = 'MeetingID')) BEGIN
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
            'e43de0a7-3060-4ca1-9498-5798af1ccba8',
            '32B37498-8C27-4240-A557-C046AF0F91C1', -- Entity: MJ: Meeting Recording Segments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1'),
            'MeetingID',
            'Meeting ID',
            'FK to the Meeting that owns this recording segment.',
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
            'D2A67D87-F495-43E3-A91B-5A46E5553C31',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '389d3cd9-597c-47ab-92c8-462114bc61da' OR (EntityID = '32B37498-8C27-4240-A557-C046AF0F91C1' AND Name = 'FileID')) BEGIN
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
            '389d3cd9-597c-47ab-92c8-462114bc61da',
            '32B37498-8C27-4240-A557-C046AF0F91C1', -- Entity: MJ: Meeting Recording Segments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1'),
            'FileID',
            'File ID',
            'Optional FK to the MJ: Files record created once egress completes and registers the output media.',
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
            '29248F34-2837-EF11-86D4-6045BDEE16E6',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'cee6c803-cba9-4c67-bd1f-e1013aa6b817' OR (EntityID = '32B37498-8C27-4240-A557-C046AF0F91C1' AND Name = 'EgressID')) BEGIN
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
            'cee6c803-cba9-4c67-bd1f-e1013aa6b817',
            '32B37498-8C27-4240-A557-C046AF0F91C1', -- Entity: MJ: Meeting Recording Segments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1'),
            'EgressID',
            'Egress ID',
            'Unique LiveKit egress identifier used to correlate pause/resume runs and enforce idempotent egress_ended webhook processing.',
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
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7c51615a-9f09-42f9-9838-07b616e31eab' OR (EntityID = '32B37498-8C27-4240-A557-C046AF0F91C1' AND Name = 'SegmentIndex')) BEGIN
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
            '7c51615a-9f09-42f9-9838-07b616e31eab',
            '32B37498-8C27-4240-A557-C046AF0F91C1', -- Entity: MJ: Meeting Recording Segments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1'),
            'SegmentIndex',
            'Segment Index',
            '1-based chronological segment ordinal within the meeting recording playlist.',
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
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c3a3e3fb-3c3e-4cc9-a716-262e1d7f7cc9' OR (EntityID = '32B37498-8C27-4240-A557-C046AF0F91C1' AND Name = 'RecordingMode')) BEGIN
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
            'c3a3e3fb-3c3e-4cc9-a716-262e1d7f7cc9',
            '32B37498-8C27-4240-A557-C046AF0F91C1', -- Entity: MJ: Meeting Recording Segments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1'),
            'RecordingMode',
            'Recording Mode',
            'LiveKit egress capture mode: Composite (audio+video), AudioOnly, or PerTrack.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Composite',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3af066e8-22cf-470a-9101-90b9737b4c63' OR (EntityID = '32B37498-8C27-4240-A557-C046AF0F91C1' AND Name = 'Status')) BEGIN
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
            '3af066e8-22cf-470a-9101-90b9737b4c63',
            '32B37498-8C27-4240-A557-C046AF0F91C1', -- Entity: MJ: Meeting Recording Segments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1'),
            'Status',
            'Status',
            'Lifecycle status of the recording segment: Recording, Processing, Ready, or Failed.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Recording',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '819d597d-5963-4d40-b551-3ffa62addc48' OR (EntityID = '32B37498-8C27-4240-A557-C046AF0F91C1' AND Name = 'StartedAt')) BEGIN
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
            '819d597d-5963-4d40-b551-3ffa62addc48',
            '32B37498-8C27-4240-A557-C046AF0F91C1', -- Entity: MJ: Meeting Recording Segments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1'),
            'StartedAt',
            'Started At',
            'Timestamp with offset when this recording segment began capturing.',
            'datetimeoffset',
            10,
            34,
            7,
            0,
            'sysdatetimeoffset()',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '923a5354-f41c-4c0c-87a7-33baa5d5ec70' OR (EntityID = '32B37498-8C27-4240-A557-C046AF0F91C1' AND Name = 'EndedAt')) BEGIN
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
            '923a5354-f41c-4c0c-87a7-33baa5d5ec70',
            '32B37498-8C27-4240-A557-C046AF0F91C1', -- Entity: MJ: Meeting Recording Segments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1'),
            'EndedAt',
            'Ended At',
            'Timestamp with offset when this recording segment finished or failed.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '02cbf1e5-2fce-4f31-9a4c-9c3c0ecdd888' OR (EntityID = '32B37498-8C27-4240-A557-C046AF0F91C1' AND Name = 'DurationSeconds')) BEGIN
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
            '02cbf1e5-2fce-4f31-9a4c-9c3c0ecdd888',
            '32B37498-8C27-4240-A557-C046AF0F91C1', -- Entity: MJ: Meeting Recording Segments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1'),
            'DurationSeconds',
            'Duration Seconds',
            'Recorded duration of this segment in whole seconds.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '69df193b-7d4b-4441-a4a4-20601dc28a0f' OR (EntityID = '32B37498-8C27-4240-A557-C046AF0F91C1' AND Name = 'FileSizeBytes')) BEGIN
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
            '69df193b-7d4b-4441-a4a4-20601dc28a0f',
            '32B37498-8C27-4240-A557-C046AF0F91C1', -- Entity: MJ: Meeting Recording Segments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1'),
            'FileSizeBytes',
            'File Size Bytes',
            'Output media file size in bytes as reported by LiveKit egress.',
            'bigint',
            8,
            19,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0d99edc6-8289-4ac0-b3ee-e1be6120aab1' OR (EntityID = '32B37498-8C27-4240-A557-C046AF0F91C1' AND Name = 'MimeType')) BEGIN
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
            '0d99edc6-8289-4ac0-b3ee-e1be6120aab1',
            '32B37498-8C27-4240-A557-C046AF0F91C1', -- Entity: MJ: Meeting Recording Segments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1'),
            'MimeType',
            'Mime Type',
            'MIME type of the recorded segment media (e.g., video/mp4 or audio/mp4).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '332db3e4-2ae0-4a55-9ec5-e160324aefe7' OR (EntityID = '32B37498-8C27-4240-A557-C046AF0F91C1' AND Name = 'ErrorMessage')) BEGIN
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
            '332db3e4-2ae0-4a55-9ec5-e160324aefe7',
            '32B37498-8C27-4240-A557-C046AF0F91C1', -- Entity: MJ: Meeting Recording Segments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1'),
            'ErrorMessage',
            'Error Message',
            'Diagnostic error message populated when Status is Failed.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '879d680a-d892-4162-963a-8bb3d891ad61' OR (EntityID = '32B37498-8C27-4240-A557-C046AF0F91C1' AND Name = '__mj_CreatedAt')) BEGIN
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
            '879d680a-d892-4162-963a-8bb3d891ad61',
            '32B37498-8C27-4240-A557-C046AF0F91C1', -- Entity: MJ: Meeting Recording Segments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '06315b2f-a1fc-4bb0-8a77-cebf3da837c7' OR (EntityID = '32B37498-8C27-4240-A557-C046AF0F91C1' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '06315b2f-a1fc-4bb0-8a77-cebf3da837c7',
            '32B37498-8C27-4240-A557-C046AF0F91C1', -- Entity: MJ: Meeting Recording Segments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1'),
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
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('6cfc3a06-fe24-4119-b7c0-5277f16107e3', '32B37498-8C27-4240-A557-C046AF0F91C1', 'UQ_MeetingRecordingSegment_EgressID', 'EgressID', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('cfd00850-065f-42a8-a9c7-1e8720db4e9b', '32B37498-8C27-4240-A557-C046AF0F91C1', 'UQ_MeetingRecordingSegment_MeetingID_SegmentIndex', 'MeetingID,SegmentIndex', NULL);

/* SQL text to sync entity indexes (46 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '573562d8-908e-4999-b889-b22adc2fbc48', '32B37498-8C27-4240-A557-C046AF0F91C1', 'IX_MeetingRecordingSegment_FileID', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([FileID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1' AND existing.[Name] = 'IX_MeetingRecordingSegment_FileID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '367e0a56-d7ec-4d01-9331-718a90f625c0', ei.[ID], '389D3CD9-597C-47AB-92C8-462114BC61DA', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1' AND ei.[Name] = 'IX_MeetingRecordingSegment_FileID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'beafa881-9874-4e79-9c6b-221575a6c481', '32B37498-8C27-4240-A557-C046AF0F91C1', 'IX_MeetingRecordingSegment_MeetingID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1' AND existing.[Name] = 'IX_MeetingRecordingSegment_MeetingID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2e268bed-8435-46f9-93f6-3f969b83e815', ei.[ID], 'E43DE0A7-3060-4CA1-9498-5798AF1CCBA8', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1' AND ei.[Name] = 'IX_MeetingRecordingSegment_MeetingID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '767689ea-9fac-402c-bb6a-5e8548d18b6e', '32B37498-8C27-4240-A557-C046AF0F91C1', 'PK_MeetingRecordingSegment', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1' AND existing.[Name] = 'PK_MeetingRecordingSegment');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8a16e8aa-2a88-48cb-8bd6-abcd32831fc6', ei.[ID], '1E1EC1E9-AF21-43C5-B984-6308DC48A743', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1' AND ei.[Name] = 'PK_MeetingRecordingSegment' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'f3eb359b-b09a-4823-b3cc-b6b6c784e26a', '32B37498-8C27-4240-A557-C046AF0F91C1', 'UQ_MeetingRecordingSegment_EgressID', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1' AND existing.[Name] = 'UQ_MeetingRecordingSegment_EgressID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'ffa0a0fd-3604-406c-90b3-7e80a41b6e24', ei.[ID], 'CEE6C803-CBA9-4C67-BD1F-E1013AA6B817', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1' AND ei.[Name] = 'UQ_MeetingRecordingSegment_EgressID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'd4aeb322-e5a8-4ae4-a3b4-c527f38ba305', '32B37498-8C27-4240-A557-C046AF0F91C1', 'UQ_MeetingRecordingSegment_MeetingID_SegmentIndex', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1' AND existing.[Name] = 'UQ_MeetingRecordingSegment_MeetingID_SegmentIndex');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9fd9349f-47a4-4d72-a6ed-df9352063c0b', ei.[ID], 'E43DE0A7-3060-4CA1-9498-5798AF1CCBA8', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1' AND ei.[Name] = 'UQ_MeetingRecordingSegment_MeetingID_SegmentIndex' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '13472ac5-09bd-47d4-a1c3-51bcf7ae4aa1', ei.[ID], '7C51615A-9F09-42F9-9838-07B616E31EAB', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1' AND ei.[Name] = 'UQ_MeetingRecordingSegment_MeetingID_SegmentIndex' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);

/* SQL text to sync 3 entity field value row(s) for entity field ID C3A3E3FB-3C3E-4CC9-A716-262E1D7F7CC9 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('cfb5afe8-067b-4a55-b2cc-53681a42c0af', 'C3A3E3FB-3C3E-4CC9-A716-262E1D7F7CC9', 1, 'AudioOnly', 'AudioOnly', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8ffafae0-60db-4d86-a1f4-1bb478dfbac5', 'C3A3E3FB-3C3E-4CC9-A716-262E1D7F7CC9', 2, 'Composite', 'Composite', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('47bf0888-d73e-40f6-81f5-35fe12d91301', 'C3A3E3FB-3C3E-4CC9-A716-262E1D7F7CC9', 3, 'PerTrack', 'PerTrack', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID C3A3E3FB-3C3E-4CC9-A716-262E1D7F7CC9 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='C3A3E3FB-3C3E-4CC9-A716-262E1D7F7CC9';

/* SQL text to sync 4 entity field value row(s) for entity field ID 3AF066E8-22CF-470A-9101-90B9737B4C63 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('f0b374a5-4be5-49b7-b068-30da9d72a3e9', '3AF066E8-22CF-470A-9101-90B9737B4C63', 1, 'Failed', 'Failed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('360413ef-5b99-4b46-ab4d-c6ea378fee91', '3AF066E8-22CF-470A-9101-90B9737B4C63', 2, 'Processing', 'Processing', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('70a71e79-c710-4778-bf45-7a81ed3c6ede', '3AF066E8-22CF-470A-9101-90B9737B4C63', 3, 'Ready', 'Ready', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('bcc6306a-107b-4e4b-924e-a4e63b1aff9c', '3AF066E8-22CF-470A-9101-90B9737B4C63', 4, 'Recording', 'Recording', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 3AF066E8-22CF-470A-9101-90B9737B4C63 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='3AF066E8-22CF-470A-9101-90B9737B4C63';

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


/* Create Entity Relationship: MJ: Meetings -> MJ: Meeting Recording Segments (One To Many via MeetingID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '71de74d9-2c62-4a4a-a002-09f532515663' OR ([EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND [RelatedEntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1' AND [RelatedEntityJoinField] = 'MeetingID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('71de74d9-2c62-4a4a-a002-09f532515663', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', '32B37498-8C27-4240-A557-C046AF0F91C1', 'MeetingID', 'One To Many', 1, 1, 4, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Files -> MJ: Meeting Recording Segments (One To Many via FileID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '988323c2-1094-4766-a42c-e54a5105f3c6' OR ([EntityID] = '29248F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1' AND [RelatedEntityJoinField] = 'FileID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('988323c2-1094-4766-a42c-e54a5105f3c6', '29248F34-2837-EF11-86D4-6045BDEE16E6', '32B37498-8C27-4240-A557-C046AF0F91C1', 'FileID', 'One To Many', 1, 1, 17, GETUTCDATE(), GETUTCDATE())
   END;


/* Index for Foreign Keys for MeetingRecordingSegment */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Recording Segments
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key MeetingID in table MeetingRecordingSegment
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MeetingRecordingSegment_MeetingID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingRecordingSegment]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingRecordingSegment]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'MeetingID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_MeetingRecordingSegment_MeetingID ON [${flyway:defaultSchema}].[MeetingRecordingSegment] ([MeetingID]);

-- Index for foreign key FileID in table MeetingRecordingSegment
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MeetingRecordingSegment_FileID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingRecordingSegment]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingRecordingSegment]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_MeetingRecordingSegment_FileID ON [${flyway:defaultSchema}].[MeetingRecordingSegment] ([FileID]);

/* Base View SQL for MJ: Meeting Recording Segments */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Recording Segments
-- Item: vwMeetingRecordingSegments
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Meeting Recording Segments
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  MeetingRecordingSegment
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwMeetingRecordingSegments]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwMeetingRecordingSegments];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwMeetingRecordingSegments]
AS
SELECT
    m.*,
    MJMeeting_MeetingID.[Title] AS [Meeting],
    MJFile_FileID.[Name] AS [File]
FROM
    [${flyway:defaultSchema}].[MeetingRecordingSegment] AS m
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Meeting] AS MJMeeting_MeetingID
  ON
    [m].[MeetingID] = MJMeeting_MeetingID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[File] AS MJFile_FileID
  ON
    [m].[FileID] = MJFile_FileID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwMeetingRecordingSegments] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Meeting Recording Segments */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Recording Segments
-- Item: Permissions for vwMeetingRecordingSegments
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwMeetingRecordingSegments] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Meeting Recording Segments */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Recording Segments
-- Item: spCreateMeetingRecordingSegment
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR MeetingRecordingSegment
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateMeetingRecordingSegment]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateMeetingRecordingSegment];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateMeetingRecordingSegment]
    @ID uniqueidentifier = NULL,
    @MeetingID uniqueidentifier,
    @FileID_Clear bit = 0,
    @FileID uniqueidentifier = NULL,
    @EgressID nvarchar(200),
    @SegmentIndex int,
    @RecordingMode nvarchar(20) = NULL,
    @Status nvarchar(20) = NULL,
    @StartedAt datetimeoffset = NULL,
    @EndedAt_Clear bit = 0,
    @EndedAt datetimeoffset = NULL,
    @DurationSeconds_Clear bit = 0,
    @DurationSeconds int = NULL,
    @FileSizeBytes_Clear bit = 0,
    @FileSizeBytes bigint = NULL,
    @MimeType_Clear bit = 0,
    @MimeType nvarchar(100) = NULL,
    @ErrorMessage_Clear bit = 0,
    @ErrorMessage nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[MeetingRecordingSegment]
            (
                [ID],
                [MeetingID],
                [FileID],
                [EgressID],
                [SegmentIndex],
                [RecordingMode],
                [Status],
                [StartedAt],
                [EndedAt],
                [DurationSeconds],
                [FileSizeBytes],
                [MimeType],
                [ErrorMessage]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @MeetingID,
                CASE WHEN @FileID_Clear = 1 THEN NULL ELSE ISNULL(@FileID, NULL) END,
                @EgressID,
                @SegmentIndex,
                ISNULL(@RecordingMode, 'Composite'),
                ISNULL(@Status, 'Recording'),
                ISNULL(@StartedAt, sysdatetimeoffset()),
                CASE WHEN @EndedAt_Clear = 1 THEN NULL ELSE ISNULL(@EndedAt, NULL) END,
                CASE WHEN @DurationSeconds_Clear = 1 THEN NULL ELSE ISNULL(@DurationSeconds, NULL) END,
                CASE WHEN @FileSizeBytes_Clear = 1 THEN NULL ELSE ISNULL(@FileSizeBytes, NULL) END,
                CASE WHEN @MimeType_Clear = 1 THEN NULL ELSE ISNULL(@MimeType, NULL) END,
                CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[MeetingRecordingSegment]
            (
                [MeetingID],
                [FileID],
                [EgressID],
                [SegmentIndex],
                [RecordingMode],
                [Status],
                [StartedAt],
                [EndedAt],
                [DurationSeconds],
                [FileSizeBytes],
                [MimeType],
                [ErrorMessage]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @MeetingID,
                CASE WHEN @FileID_Clear = 1 THEN NULL ELSE ISNULL(@FileID, NULL) END,
                @EgressID,
                @SegmentIndex,
                ISNULL(@RecordingMode, 'Composite'),
                ISNULL(@Status, 'Recording'),
                ISNULL(@StartedAt, sysdatetimeoffset()),
                CASE WHEN @EndedAt_Clear = 1 THEN NULL ELSE ISNULL(@EndedAt, NULL) END,
                CASE WHEN @DurationSeconds_Clear = 1 THEN NULL ELSE ISNULL(@DurationSeconds, NULL) END,
                CASE WHEN @FileSizeBytes_Clear = 1 THEN NULL ELSE ISNULL(@FileSizeBytes, NULL) END,
                CASE WHEN @MimeType_Clear = 1 THEN NULL ELSE ISNULL(@MimeType, NULL) END,
                CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwMeetingRecordingSegments] WHERE [ID] = @__mj_InsertedID
END
GO

/* spCreate Permissions for MJ: Meeting Recording Segments — System-only (CanCreate = 0 for UI, Developer, Integration) */

/* spUpdate SQL for MJ: Meeting Recording Segments */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Recording Segments
-- Item: spUpdateMeetingRecordingSegment
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR MeetingRecordingSegment
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateMeetingRecordingSegment]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateMeetingRecordingSegment];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateMeetingRecordingSegment]
    @ID uniqueidentifier,
    @MeetingID uniqueidentifier = NULL,
    @FileID_Clear bit = 0,
    @FileID uniqueidentifier = NULL,
    @EgressID nvarchar(200) = NULL,
    @SegmentIndex int = NULL,
    @RecordingMode nvarchar(20) = NULL,
    @Status nvarchar(20) = NULL,
    @StartedAt datetimeoffset = NULL,
    @EndedAt_Clear bit = 0,
    @EndedAt datetimeoffset = NULL,
    @DurationSeconds_Clear bit = 0,
    @DurationSeconds int = NULL,
    @FileSizeBytes_Clear bit = 0,
    @FileSizeBytes bigint = NULL,
    @MimeType_Clear bit = 0,
    @MimeType nvarchar(100) = NULL,
    @ErrorMessage_Clear bit = 0,
    @ErrorMessage nvarchar(MAX) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[MeetingRecordingSegment]
    SET
        [MeetingID] = ISNULL(@MeetingID, [MeetingID]),
        [FileID] = CASE WHEN @FileID_Clear = 1 THEN NULL ELSE ISNULL(@FileID, [FileID]) END,
        [EgressID] = ISNULL(@EgressID, [EgressID]),
        [SegmentIndex] = ISNULL(@SegmentIndex, [SegmentIndex]),
        [RecordingMode] = ISNULL(@RecordingMode, [RecordingMode]),
        [Status] = ISNULL(@Status, [Status]),
        [StartedAt] = ISNULL(@StartedAt, [StartedAt]),
        [EndedAt] = CASE WHEN @EndedAt_Clear = 1 THEN NULL ELSE ISNULL(@EndedAt, [EndedAt]) END,
        [DurationSeconds] = CASE WHEN @DurationSeconds_Clear = 1 THEN NULL ELSE ISNULL(@DurationSeconds, [DurationSeconds]) END,
        [FileSizeBytes] = CASE WHEN @FileSizeBytes_Clear = 1 THEN NULL ELSE ISNULL(@FileSizeBytes, [FileSizeBytes]) END,
        [MimeType] = CASE WHEN @MimeType_Clear = 1 THEN NULL ELSE ISNULL(@MimeType, [MimeType]) END,
        [ErrorMessage] = CASE WHEN @ErrorMessage_Clear = 1 THEN NULL ELSE ISNULL(@ErrorMessage, [ErrorMessage]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwMeetingRecordingSegments] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwMeetingRecordingSegments]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the MeetingRecordingSegment table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateMeetingRecordingSegment]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateMeetingRecordingSegment];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateMeetingRecordingSegment
ON [${flyway:defaultSchema}].[MeetingRecordingSegment]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[MeetingRecordingSegment]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[MeetingRecordingSegment] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Meeting Recording Segments — System-only (CanUpdate = 0 for UI, Developer, Integration) */

/* spDelete SQL for MJ: Meeting Recording Segments */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Recording Segments
-- Item: spDeleteMeetingRecordingSegment
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR MeetingRecordingSegment
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteMeetingRecordingSegment]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteMeetingRecordingSegment];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteMeetingRecordingSegment]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[MeetingRecordingSegment]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO

/* spDelete Permissions for MJ: Meeting Recording Segments — System-only (CanDelete = 0 for UI, Developer, Integration) */

/* SQL text to insert 2 virtual entity field(s) for vwMeetingRecordingSegments */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c4d716d4-7204-43d8-a0c6-ca5c1539694d' OR (EntityID = '32B37498-8C27-4240-A557-C046AF0F91C1' AND Name = 'Meeting')) BEGIN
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
            'c4d716d4-7204-43d8-a0c6-ca5c1539694d',
            '32B37498-8C27-4240-A557-C046AF0F91C1', -- Entity: MJ: Meeting Recording Segments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1'),
            'Meeting',
            'Meeting',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '62faccfd-7413-4685-b9fd-2d80bbaccc87' OR (EntityID = '32B37498-8C27-4240-A557-C046AF0F91C1' AND Name = 'File')) BEGIN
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
            '62faccfd-7413-4685-b9fd-2d80bbaccc87',
            '32B37498-8C27-4240-A557-C046AF0F91C1', -- Entity: MJ: Meeting Recording Segments
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1'),
            'File',
            'File',
            NULL,
            'nvarchar',
            1000,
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

/* SQL text to update entity field related entity name field map for entity field ID E43DE0A7-3060-4CA1-9498-5798AF1CCBA8 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='E43DE0A7-3060-4CA1-9498-5798AF1CCBA8', @RelatedEntityNameFieldMap='Meeting';

/* SQL text to update entity field related entity name field map for entity field ID 389D3CD9-597C-47AB-92C8-462114BC61DA */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='389D3CD9-597C-47AB-92C8-462114BC61DA', @RelatedEntityNameFieldMap='File';


INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'bea31082-8897-4040-9f74-f256f1522c86', '32B37498-8C27-4240-A557-C046AF0F91C1', 'IDX_AUTO_MJ_FKEY_MeetingRecordingSegment_FileID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_MeetingRecordingSegment_FileID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f80c5c82-9cc2-4a9d-a54e-5cdbf8689277', ei.[ID], '389D3CD9-597C-47AB-92C8-462114BC61DA', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '32B37498-8C27-4240-A557-C046AF0F91C1' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_MeetingRecordingSegment_FileID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

-- =============================================================================
-- Entity caching, Row Level Security Filter, Entity Permissions, and Native RLS
-- =============================================================================
UPDATE [${flyway:defaultSchema}].[Entity]
SET [AllowCaching] = 0
WHERE [Name] = N'MJ: Meeting Recording Segments';
GO

-- Save MJ: Row Level Security Filters (UI: Meeting Recording Segments - Readable Rows)
DECLARE @ID_mrs_read UNIQUEIDENTIFIER = 'A6311887-5E0A-4B84-878B-7BCB40F6D2CC',
        @Name_mrs_read NVARCHAR(100) = N'UI: Meeting Recording Segments - Readable Rows',
        @Description_mrs_read NVARCHAR(MAX) = N'Allows reading MJ: Meeting Recording Segments only when the caller is HostUserID of the parent Meeting or an unbanned MeetingParticipant of that Meeting.',
        @FilterText_mrs_read NVARCHAR(MAX) = N'([MeetingID] IN (SELECT [m].[ID] FROM [${flyway:defaultSchema}].[Meeting] [m] WHERE [m].[HostUserID] = ''{{UserID}}'') OR [MeetingID] IN (SELECT [mp].[MeetingID] FROM [${flyway:defaultSchema}].[MeetingParticipant] [mp] WHERE [mp].[UserID] = ''{{UserID}}'' AND [mp].[BannedAt] IS NULL))',
        @PlatformVariants_mrs_read NVARCHAR(MAX) = N'{"FilterText":{"postgresql":"(\"MeetingID\" IN (SELECT m.\"ID\" FROM \"__mj\".\"Meeting\" m WHERE m.\"HostUserID\" = ''{{UserID}}'') OR \"MeetingID\" IN (SELECT mp.\"MeetingID\" FROM \"__mj\".\"MeetingParticipant\" mp WHERE mp.\"UserID\" = ''{{UserID}}'' AND mp.\"BannedAt\" IS NULL))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}',
        @EnforcementAnalysis_mrs_read NVARCHAR(MAX) = N'{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-15T06:29:30.548Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false},{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingRecordingSegment","Columns":["MeetingID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Recording Segments''"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false},{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingRecordingSegment","Columns":["MeetingID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Recording Segments''"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meeting Recording Segments"]}',
        @EnforcementLayer_mrs_read NVARCHAR(20) = N'Native',
        @EnforcementAnalyzedAt_mrs_read DATETIMEOFFSET = '2026-12-15T06:29:30.548Z';
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[RowLevelSecurityFilter] WHERE [ID] = @ID_mrs_read)
BEGIN
    EXEC [${flyway:defaultSchema}].spCreateRowLevelSecurityFilter
        @ID = @ID_mrs_read,
        @Name = @Name_mrs_read,
        @Description = @Description_mrs_read,
        @FilterText = @FilterText_mrs_read,
        @PlatformVariants = @PlatformVariants_mrs_read,
        @EnforcementAnalysis = @EnforcementAnalysis_mrs_read,
        @EnforcementLayer = @EnforcementLayer_mrs_read,
        @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_mrs_read;
END
ELSE
BEGIN
    EXEC [${flyway:defaultSchema}].spUpdateRowLevelSecurityFilter
        @ID = @ID_mrs_read,
        @Name = @Name_mrs_read,
        @Description = @Description_mrs_read,
        @FilterText = @FilterText_mrs_read,
        @PlatformVariants = @PlatformVariants_mrs_read,
        @EnforcementAnalysis = @EnforcementAnalysis_mrs_read,
        @EnforcementLayer = @EnforcementLayer_mrs_read,
        @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_mrs_read;
END;
GO


-- Update UI: Accessible Files RLS filter to include MeetingRecordingSegment (Host or unbanned MeetingParticipant)
UPDATE [${flyway:defaultSchema}].[RowLevelSecurityFilter]
SET [Description] = N'Allows reading MJ: Files via direct RecordAccessGrant, FileEntityRecordLink targets, ArtifactVersion, Conversation/Attachment, NotetakerSession, AI Agent/Prompt Run Media, MeetingRecordingSegment (Host or unbanned MeetingParticipant), or CatalogReadCheck links.',
    [FilterText] = N'([ID] IN (SELECT [rag].[RecordUUID] FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag] INNER JOIN [${flyway:defaultSchema}].[UserEffectivePrincipal] AS [uep] ON [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] WHERE [rag].[EntityID] = ''29248F34-2837-EF11-86D4-6045BDEE16E6'' AND [rag].[RecordUUID] IS NOT NULL AND [uep].[UserID] = ''{{UserID}}'' AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE()) AND [rag].[CanRead] = 1 AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE())) OR [ID] IN (SELECT [rag_b].[RecordUUID] FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag_b] WHERE [rag_b].[EntityID] = ''29248F34-2837-EF11-86D4-6045BDEE16E6'' AND [rag_b].[RecordUUID] IS NOT NULL AND [rag_b].[CanRead] = 1 AND ([rag_b].[ExpiresAt] IS NULL OR [rag_b].[ExpiresAt] > GETUTCDATE()) AND ([rag_b].[PrincipalType] = N''Public'' OR ([rag_b].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')))) OR [ID] IN (SELECT [al].[FileID] FROM [${flyway:defaultSchema}].[FileEntityRecordLink] AS [al] INNER JOIN [${flyway:defaultSchema}].[Entity] AS [te] ON [te].[ID] = [al].[EntityID] WHERE [al].[FileID] IS NOT NULL AND [al].[EntityID] IS NOT NULL AND [al].[EntityID] NOT IN (''29248F34-2837-EF11-86D4-6045BDEE16E6'', ''58C8C895-E3AA-48C2-BA68-808337235873'', ''1615C276-3021-4A0B-B2E8-0121273577E8'', ''D4B4E749-81D8-4341-AE73-19B866CC20E6'', ''12248F34-2837-EF11-86D4-6045BDEE16E6'', ''355ECE47-BC5B-45D7-8B52-967446517137'', ''C43A32A6-3400-4A03-A0E3-8817D24C341D'', ''16AB21D1-8047-41B9-8AEA-CD253DED9743'', ''4EDC5656-949F-4FA4-B909-DFC61AD4E1C3'', ''DE8EE300-B423-4B86-9E92-B06CAF7F0C3E'', ''D2021771-50D7-4E0F-A2A8-27AC37E01B34'', ''F3C49FE2-B5D9-40D4-8562-6596261772A0'', ''99273DAD-560E-4ABC-8332-C97AB58B7463'', ''890BDDC2-36D4-4330-9D37-655655E3491E'', ''0BD74CB0-4984-4684-8D14-C396CB04C76D'', ''1AE6BA62-CE7F-457C-8FA3-E5D12EF86761'', ''AEB408D2-162A-49AE-9DC2-DBE9A21A3C01'', ''5D4BC8D7-AB3F-444E-B85A-FC89297887B2'', ''19846E1A-FD8E-405F-A0FA-42A7AA44758D'', ''C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111'', ''55E5A944-6ECD-491D-A4E9-99E1453FEBDB'', ''2B248F34-2837-EF11-86D4-6045BDEE16E6'', ''E70CB104-6DDB-4590-938B-988D5ECCBA80'', ''FE2D86F3-5F03-4CF7-80EE-8C3F6F938886'', ''2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D'', ''03BDCB52-1A3A-408A-8079-879493A8598A'', ''7CACEB65-9239-4708-9304-95CFA929FB16'', ''122ED707-2BC0-42E8-B25F-6BDDE7164962'', ''47805F46-7EC5-47B6-84E0-1696F4F3F0A6'', ''BB2D871A-6A6B-4A45-A591-459F25CE1D78'', ''B6C212B2-332C-4D3A-8341-7D0BFB100B3E'', ''3F0D6CE5-AC53-4BBA-874A-3161B480CD97'', ''9E7091CE-D7D8-45A3-A9F4-25EF63E914A4'', ''603A95CB-2FF5-4179-BB54-5FCBC966882E'', ''669F9AC2-2A15-4EE0-8012-3709CD861B7C'', ''7532F81D-FD61-4A7B-9039-FCC6900287A7'') AND (([te].[RecordAccessModel] = N''RecordGrant'' AND (EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag] WHERE [rag].[EntityID] = [al].[EntityID] AND (([al].[RecordUUID] IS NOT NULL AND [rag].[RecordUUID] = [al].[RecordUUID]) OR ([al].[RecordUUID] IS NULL AND [rag].[RecordKey] = (CASE WHEN DATALENGTH(LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [al].[RecordID])))) <= 350 THEN CONVERT(NVARCHAR(350), LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [al].[RecordID])))) WHEN LEN(LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [al].[RecordID])))) > 350 AND PATINDEX(N''%['' + NCHAR(128) + N''-'' + NCHAR(65535) + N'']%'', LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [al].[RecordID]))) COLLATE Latin1_General_100_BIN2) = 0 THEN CONVERT(NVARCHAR(350), N''sha256:'' + LOWER(CONVERT(NVARCHAR(64), HASHBYTES(''SHA2_256'', CONVERT(VARCHAR(MAX), LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [al].[RecordID]))))), 2))) ELSE CONVERT(NVARCHAR(350), LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [al].[RecordID])))) END))) AND [rag].[PropagatesToLinked] = 1 AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE())))) OR ([te].[HasContainmentClosure] = 1 AND [al].[RecordUUID] IS NOT NULL AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS [rhc_p] INNER JOIN [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag] ON [rag].[EntityID] = [rhc_p].[EntityID] AND [rag].[RecordUUID] = [rhc_p].[AncestorUUID] WHERE [rhc_p].[EntityID] = [al].[EntityID] AND [rhc_p].[InheritanceScope] = N''Containment'' AND [rhc_p].[DescendantUUID] = [al].[RecordUUID] AND [rhc_p].[Depth] > 0 AND [rag].[PropagatesToLinked] = 1 AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE()))))))) OR ([te].[RecordAccessModel] = N''Catalog'' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[FileEntityRecordLink] AS [al_scoped] INNER JOIN [${flyway:defaultSchema}].[Entity] AS [te_scoped] ON [te_scoped].[ID] = [al_scoped].[EntityID] WHERE [al_scoped].[FileID] = [al].[FileID] AND [te_scoped].[RecordAccessModel] <> N''Catalog'') AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] AS [ep] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [ur] ON [ur].[RoleID] = [ep].[RoleID] WHERE [ep].[EntityID] = [al].[EntityID] AND [ur].[UserID] = ''{{UserID}}'' AND [ep].[CanRead] = 1 AND ([ep].[Type] IS NULL OR [ep].[Type] <> N''Deny'')) AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] AS [epd] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [urd] ON [urd].[RoleID] = [epd].[RoleID] WHERE [epd].[EntityID] = [al].[EntityID] AND [urd].[UserID] = ''{{UserID}}'' AND [epd].[CanRead] = 1 AND [epd].[Type] = N''Deny'')) OR ([te].[RecordAccessModel] = N''LegacyRowFilter'' AND [al].[RecordUUID] IS NOT NULL AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] AS [epd_l] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [urd_l] ON [urd_l].[RoleID] = [epd_l].[RoleID] WHERE [epd_l].[EntityID] = [al].[EntityID] AND [urd_l].[UserID] = ''{{UserID}}'' AND [epd_l].[CanRead] = 1 AND [epd_l].[Type] = N''Deny'') AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] AS [ep_l] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [ur_l] ON [ur_l].[RoleID] = [ep_l].[RoleID] WHERE [ep_l].[EntityID] = [al].[EntityID] AND [ur_l].[UserID] = ''{{UserID}}'' AND [ep_l].[CanRead] = 1 AND ([ep_l].[Type] IS NULL OR [ep_l].[Type] <> N''Deny'') AND (([te].[ID] = ''A9F4E293-3D67-480A-99AB-9AC4ADFC232B'' AND ([ep_l].[ReadRLSFilterID] IS NULL OR ([ep_l].[ReadRLSFilterID] = ''B88C6E58-3CFE-4B89-B994-89C2F7E0474F'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgentSuggestion] AS [lt_0_0] WHERE [lt_0_0].[ID] = [al].[RecordUUID] AND (([lt_0_0].[UserID] = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[User] [u] LEFT JOIN [${flyway:defaultSchema}].[UserRole] [ur] ON [ur].[UserID] = [u].[ID] LEFT JOIN [${flyway:defaultSchema}].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [u].[ID] = ''{{UserID}}'' AND (LTRIM(RTRIM([u].[Type])) = ''Owner'' OR [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration''))))))))) OR ([te].[ID] = ''CDB135CC-6D3C-480B-90AE-25B7805F82C1'' AND ([ep_l].[ReadRLSFilterID] IS NULL OR ([ep_l].[ReadRLSFilterID] = ''6FCE5955-49D9-4AD8-98E1-595EFEC85133'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgent] AS [lt_1_0] WHERE [lt_1_0].[ID] = [al].[RecordUUID] AND (([lt_1_0].[OwnerUserID] = ''{{UserID}}'' OR ([lt_1_0].[BaseAgentID] IS NULL AND [lt_1_0].[ID] NOT IN (SELECT [ap].[AgentID] FROM [${flyway:defaultSchema}].[AIAgentPermission] [ap] WHERE [ap].[AgentID] IS NOT NULL)) OR [lt_1_0].[ID] IN (SELECT [ap].[AgentID] FROM [${flyway:defaultSchema}].[AIAgentPermission] [ap] WHERE [ap].[AgentID] IS NOT NULL AND ([ap].[CanView] = 1 OR [ap].[CanRun] = 1 OR [ap].[CanEdit] = 1 OR [ap].[CanDelete] = 1 OR [ap].[CanInstantiate] = 1) AND ([ap].[UserID] = ''{{UserID}}'' OR [ap].[RoleID] IN (SELECT [ur].[RoleID] FROM [${flyway:defaultSchema}].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[User] [u] LEFT JOIN [${flyway:defaultSchema}].[UserRole] [ur] ON [ur].[UserID] = [u].[ID] LEFT JOIN [${flyway:defaultSchema}].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [u].[ID] = ''{{UserID}}'' AND (LTRIM(RTRIM([u].[Type])) = ''Owner'' OR [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'', ''Agent Administrator''))))))) OR ([ep_l].[ReadRLSFilterID] = ''D3A9E2C4-5F6B-4C7D-AE8F-9A0B1C2D3E4F'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIAgent] AS [lt_1_1] WHERE [lt_1_1].[ID] = [al].[RecordUUID] AND ([lt_1_1].[ID] IN (SELECT [cwi].[PinnedAgentID] FROM [${flyway:defaultSchema}].[ConversationWidgetInstance] [cwi] WHERE [cwi].[Status] = N''Active'' AND [cwi].[PinnedAgentID] IS NOT NULL)))))) OR ([te].[ID] = ''7C1C98D0-3978-4CE8-8E3F-C90301E59767'' AND ([ep_l].[ReadRLSFilterID] IS NULL OR ([ep_l].[ReadRLSFilterID] = ''E1AF0003-0000-4000-B000-000000000003'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AIPromptRun] AS [lt_2_0] WHERE [lt_2_0].[ID] = [al].[RecordUUID] AND ([lt_2_0].[ID] IN (SELECT [ars].[TargetLogID] FROM [${flyway:defaultSchema}].[AIAgentRunStep] [ars] INNER JOIN [${flyway:defaultSchema}].[AIAgentRun] [ar] ON [ar].[ID] = [ars].[AgentRunID] WHERE [ars].[StepType] = N''Prompt'' AND [ars].[TargetLogID] IS NOT NULL AND [ar].[UserID] = ''{{UserID}}'')))))) OR ([te].[ID] = ''6D3D08A7-12F2-42EA-BD15-128FBE4A4259'' AND ([ep_l].[ReadRLSFilterID] IS NULL OR ([ep_l].[ReadRLSFilterID] = ''C04BCFB7-B880-44A6-9D6E-1633A4D03469'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[ApplicationRole] AS [lt_3_0] WHERE [lt_3_0].[ID] = [al].[RecordUUID] AND ([lt_3_0].[RoleID] IN (SELECT [ur].[RoleID] FROM [${flyway:defaultSchema}].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}'')))))) OR ([te].[ID] = ''3BED585D-B150-4899-AB06-8A19624EA9BE'' AND ([ep_l].[ReadRLSFilterID] IS NULL OR ([ep_l].[ReadRLSFilterID] = ''A7AAF229-B929-4A1E-9EA1-2123A0642CEA'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[FeatureValue] AS [lt_4_0] WHERE [lt_4_0].[ID] = [al].[RecordUUID] AND ([lt_4_0].[Source] <> ''Model'' OR [lt_4_0].[MLModelScoringBindingID] IN (SELECT b.ID FROM __mj.MLModelScoringBinding b JOIN __mj.vwUserHeldAuthorizations a ON a.AuthorizationID = b.ViewAuthorizationID WHERE a.UserID = ''{{UserID}}'')))))) OR ([te].[ID] = ''1A487757-9198-4346-85CE-8A5374E82FE9'' AND ([ep_l].[ReadRLSFilterID] IS NULL OR ([ep_l].[ReadRLSFilterID] = ''462D8750-FF1F-4FEC-BF4B-074F1B451481'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Graph] AS [lt_5_0] WHERE [lt_5_0].[ID] = [al].[RecordUUID] AND ((([lt_5_0].[ID] NOT IN (SELECT [d].[GraphID] FROM [${flyway:defaultSchema}].[GraphPermission] [d] WHERE [d].[UserID] = ''{{UserID}}'' AND [d].[PermissionLevel] = ''None'') AND ([lt_5_0].[ID] IN (SELECT [gp].[GraphID] FROM [${flyway:defaultSchema}].[GraphPermission] [gp] WHERE [gp].[PermissionLevel] IN (''Read'', ''Use'', ''Approve'') AND ([gp].[UserID] = ''{{UserID}}'' OR [gp].[RoleID] IN (SELECT [ur].[RoleID] FROM [${flyway:defaultSchema}].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT [ur].[UserID] FROM [${flyway:defaultSchema}].[UserRole] [ur] INNER JOIN [${flyway:defaultSchema}].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [ur].[UserID] = ''{{UserID}}'' AND [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'')))) OR ''{{UserID}}'' IN (SELECT [u].[ID] FROM [${flyway:defaultSchema}].[User] [u] WHERE [u].[ID] = ''{{UserID}}'' AND LTRIM(RTRIM([u].[Type])) = ''Owner''))))))) OR ([te].[ID] = ''7FAA091D-C1A3-48A7-82D2-3D17729470F9'' AND ([ep_l].[ReadRLSFilterID] IS NULL OR ([ep_l].[ReadRLSFilterID] = ''4D421671-D531-4208-8068-2FC92685305A'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[RubricEvaluation] AS [lt_6_0] WHERE [lt_6_0].[ID] = [al].[RecordUUID] AND (([lt_6_0].[EvaluatorUserID] = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AuthorizationRole] AS [ar] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [ur] ON [ur].[RoleID] = [ar].[RoleID] INNER JOIN [${flyway:defaultSchema}].[Authorization] AS [auth] ON [auth].[ID] = [ar].[AuthorizationID] WHERE [ur].[UserID] = ''{{UserID}}'' AND [auth].[Name] = N''Administer Rubric Evaluations'' AND [auth].[IsActive] = 1 AND [ar].[Type] = N''Allow'' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[AuthorizationRole] AS [denied] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [deniedUserRole] ON [deniedUserRole].[RoleID] = [denied].[RoleID] WHERE [deniedUserRole].[UserID] = ''{{UserID}}'' AND [denied].[AuthorizationID] = [auth].[ID] AND [denied].[Type] = N''Deny''))))))))))))) OR [ID] IN (SELECT [av_f].[FileID] FROM [${flyway:defaultSchema}].[ArtifactVersion] AS [av_f] INNER JOIN [${flyway:defaultSchema}].[Artifact] AS [a_f] ON [a_f].[ID] = [av_f].[ArtifactID] WHERE [av_f].[FileID] IS NOT NULL AND ((([a_f].[DelegateEntityID] IS NULL OR [a_f].[DelegateRecordID] IS NULL) AND ([a_f].[UserID] = ''{{UserID}}'' AND [a_f].[UserID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag] WHERE [rag].[EntityID] = ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'' AND [rag].[RecordUUID] = [a_f].[ID] AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE())))) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS [rhc_p] INNER JOIN [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag] ON [rag].[EntityID] = [rhc_p].[EntityID] AND [rag].[RecordUUID] = [rhc_p].[AncestorUUID] WHERE [rhc_p].[EntityID] = ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'' AND [rhc_p].[InheritanceScope] = N''Containment'' AND [rhc_p].[DescendantUUID] = [a_f].[ID] AND [rhc_p].[Depth] > 0 AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE())))) OR ([a_f].[DelegateEntityID] IS NOT NULL AND [a_f].[DelegateEntityID] NOT IN (''58C8C895-E3AA-48C2-BA68-808337235873'', ''1615C276-3021-4A0B-B2E8-0121273577E8'', ''D4B4E749-81D8-4341-AE73-19B866CC20E6'', ''12248F34-2837-EF11-86D4-6045BDEE16E6'', ''355ECE47-BC5B-45D7-8B52-967446517137'', ''C43A32A6-3400-4A03-A0E3-8817D24C341D'', ''16AB21D1-8047-41B9-8AEA-CD253DED9743'', ''4EDC5656-949F-4FA4-B909-DFC61AD4E1C3'', ''DE8EE300-B423-4B86-9E92-B06CAF7F0C3E'', ''D2021771-50D7-4E0F-A2A8-27AC37E01B34'', ''F3C49FE2-B5D9-40D4-8562-6596261772A0'', ''99273DAD-560E-4ABC-8332-C97AB58B7463'', ''890BDDC2-36D4-4330-9D37-655655E3491E'', ''0BD74CB0-4984-4684-8D14-C396CB04C76D'', ''1AE6BA62-CE7F-457C-8FA3-E5D12EF86761'', ''AEB408D2-162A-49AE-9DC2-DBE9A21A3C01'', ''5D4BC8D7-AB3F-444E-B85A-FC89297887B2'', ''19846E1A-FD8E-405F-A0FA-42A7AA44758D'', ''C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111'', ''55E5A944-6ECD-491D-A4E9-99E1453FEBDB'', ''2B248F34-2837-EF11-86D4-6045BDEE16E6'', ''E70CB104-6DDB-4590-938B-988D5ECCBA80'', ''FE2D86F3-5F03-4CF7-80EE-8C3F6F938886'', ''2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D'', ''03BDCB52-1A3A-408A-8079-879493A8598A'', ''7CACEB65-9239-4708-9304-95CFA929FB16'', ''122ED707-2BC0-42E8-B25F-6BDDE7164962'', ''47805F46-7EC5-47B6-84E0-1696F4F3F0A6'', ''BB2D871A-6A6B-4A45-A591-459F25CE1D78'', ''B6C212B2-332C-4D3A-8341-7D0BFB100B3E'', ''3F0D6CE5-AC53-4BBA-874A-3161B480CD97'', ''9E7091CE-D7D8-45A3-A9F4-25EF63E914A4'', ''603A95CB-2FF5-4179-BB54-5FCBC966882E'', ''669F9AC2-2A15-4EE0-8012-3709CD861B7C'', ''7532F81D-FD61-4A7B-9039-FCC6900287A7'', ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'') AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Entity] AS [te] WHERE [a_f].[DelegateEntityID] IS NOT NULL AND [te].[ID] = [a_f].[DelegateEntityID] AND (([te].[RecordAccessModel] = N''RecordGrant'' AND (EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag] WHERE [a_f].[DelegateEntityID] IS NOT NULL AND [rag].[EntityID] = [te].[ID] AND (([a_f].[DelegateRecordUUID] IS NOT NULL AND [rag].[RecordUUID] = [a_f].[DelegateRecordUUID]) OR ([a_f].[DelegateRecordUUID] IS NULL AND [rag].[RecordKey] = (CASE WHEN DATALENGTH(LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [a_f].[DelegateRecordID])))) <= 350 THEN CONVERT(NVARCHAR(350), LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [a_f].[DelegateRecordID])))) WHEN LEN(LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [a_f].[DelegateRecordID])))) > 350 AND PATINDEX(N''%['' + NCHAR(128) + N''-'' + NCHAR(65535) + N'']%'', LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [a_f].[DelegateRecordID]))) COLLATE Latin1_General_100_BIN2) = 0 THEN CONVERT(NVARCHAR(350), N''sha256:'' + LOWER(CONVERT(NVARCHAR(64), HASHBYTES(''SHA2_256'', CONVERT(VARCHAR(MAX), LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [a_f].[DelegateRecordID]))))), 2))) ELSE CONVERT(NVARCHAR(350), LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [a_f].[DelegateRecordID])))) END))) AND [rag].[PropagatesToLinked] = 1 AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE())))) OR ([te].[HasContainmentClosure] = 1 AND [a_f].[DelegateRecordUUID] IS NOT NULL AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS [rhc_p] INNER JOIN [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag] ON [rag].[EntityID] = [rhc_p].[EntityID] AND [rag].[RecordUUID] = [rhc_p].[AncestorUUID] WHERE [a_f].[DelegateEntityID] IS NOT NULL AND [rhc_p].[EntityID] = [te].[ID] AND [rhc_p].[InheritanceScope] = N''Containment'' AND [rhc_p].[DescendantUUID] = [a_f].[DelegateRecordUUID] AND [rhc_p].[Depth] > 0 AND [rag].[PropagatesToLinked] = 1 AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE()))))))) OR ([te].[RecordAccessModel] = N''Catalog'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] AS [ep] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [ur] ON [ur].[RoleID] = [ep].[RoleID] WHERE [a_f].[DelegateEntityID] IS NOT NULL AND [ep].[EntityID] = [te].[ID] AND [ur].[UserID] = ''{{UserID}}'' AND [ep].[CanRead] = 1 AND ([ep].[Type] IS NULL OR [ep].[Type] <> N''Deny'')) AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] AS [epd] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [urd] ON [urd].[RoleID] = [epd].[RoleID] WHERE [a_f].[DelegateEntityID] IS NOT NULL AND [epd].[EntityID] = [te].[ID] AND [urd].[UserID] = ''{{UserID}}'' AND [epd].[CanRead] = 1 AND [epd].[Type] = N''Deny''))))) OR [a_f].[ID] IN (SELECT [rhc_ca].[DescendantUUID] FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS [rhc_ca] INNER JOIN [${flyway:defaultSchema}].[CollectionArtifact] AS [ca] ON [ca].[ArtifactID] = [rhc_ca].[AncestorUUID] WHERE [rhc_ca].[EntityID] = ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'' AND [rhc_ca].[InheritanceScope] = N''Containment'' AND (([rhc_ca].[Depth] = 0 AND (([a_f].[DelegateEntityID] IS NULL OR [a_f].[DelegateRecordID] IS NULL) OR ([a_f].[DelegateEntityID] = ''E50C590A-4FA8-4697-9C21-BD6C3A37F7DC'' AND [a_f].[DelegateRecordUUID] IS NOT NULL AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[NotetakerSession] AS [ns_d] WHERE [ns_d].[ID] = [a_f].[DelegateRecordUUID] AND [ns_d].[VisibilityScope] = N''Shared'')))) OR ([rhc_ca].[Depth] > 0 AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag_co] WHERE [rag_co].[EntityID] = ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'' AND [rag_co].[RecordUUID] = [rhc_ca].[AncestorUUID] AND [rag_co].[SourceKind] = N''Owner''))) AND (EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag_c] WHERE [rag_c].[EntityID] = ''FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'' AND [rag_c].[RecordUUID] = [ca].[CollectionID] AND [rag_c].[CanRead] = 1 AND ([rag_c].[ExpiresAt] IS NULL OR [rag_c].[ExpiresAt] > GETUTCDATE()) AND (([rag_c].[PrincipalType] = N''Public'' OR ([rag_c].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[UserEffectivePrincipal] AS [uep_c] WHERE [uep_c].[UserID] = ''{{UserID}}'' AND [uep_c].[PrincipalType] = [rag_c].[PrincipalType] AND [uep_c].[PrincipalID] = [rag_c].[PrincipalID] AND [uep_c].[MaxVisibilityTier] <= [rag_c].[MaxVisibilityTier] AND ([rag_c].[InheritUpHierarchy] = 1 OR [uep_c].[ViaHierarchy] = 0) AND ([uep_c].[ExpiresAt] IS NULL OR [uep_c].[ExpiresAt] > GETUTCDATE())))) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS [rhc_c] INNER JOIN [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag_c] ON [rag_c].[EntityID] = [rhc_c].[EntityID] AND [rag_c].[RecordUUID] = [rhc_c].[AncestorUUID] WHERE [rhc_c].[EntityID] = ''FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'' AND [rhc_c].[InheritanceScope] = N''Containment'' AND [rhc_c].[DescendantUUID] = [ca].[CollectionID] AND [rhc_c].[Depth] > 0 AND [rag_c].[CanRead] = 1 AND ([rag_c].[ExpiresAt] IS NULL OR [rag_c].[ExpiresAt] > GETUTCDATE()) AND (([rag_c].[PrincipalType] = N''Public'' OR ([rag_c].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[UserEffectivePrincipal] AS [uep_c] WHERE [uep_c].[UserID] = ''{{UserID}}'' AND [uep_c].[PrincipalType] = [rag_c].[PrincipalType] AND [uep_c].[PrincipalID] = [rag_c].[PrincipalID] AND [uep_c].[MaxVisibilityTier] <= [rag_c].[MaxVisibilityTier] AND ([rag_c].[InheritUpHierarchy] = 1 OR [uep_c].[ViaHierarchy] = 0) AND ([uep_c].[ExpiresAt] IS NULL OR [uep_c].[ExpiresAt] > GETUTCDATE())))))))) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Conversation] AS [c_f] WHERE [c_f].[__mj_DeletedAt] IS NULL AND ([c_f].[RecordingFileID] = [File].[ID] OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[ConversationDetailAttachment] AS [cda_f] INNER JOIN [${flyway:defaultSchema}].[ConversationDetail] AS [cd_f] ON [cd_f].[ID] = [cda_f].[ConversationDetailID] WHERE [cda_f].[FileID] = [File].[ID] AND [cd_f].[ConversationID] = [c_f].[ID])) AND ((([c_f].[AnchorType] IS NULL OR [c_f].[LinkedEntityID] IS NULL OR [c_f].[LinkedRecordID] IS NULL) AND ([c_f].[UserID] = ''{{UserID}}'' AND [c_f].[UserID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag] WHERE [rag].[EntityID] = ''13248F34-2837-EF11-86D4-6045BDEE16E6'' AND [rag].[RecordUUID] = [c_f].[ID] AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE())))) OR ([c_f].[AnchorType] IS NOT NULL AND [c_f].[LinkedEntityID] IS NOT NULL AND [c_f].[LinkedEntityID] NOT IN (''58C8C895-E3AA-48C2-BA68-808337235873'', ''1615C276-3021-4A0B-B2E8-0121273577E8'', ''D4B4E749-81D8-4341-AE73-19B866CC20E6'', ''12248F34-2837-EF11-86D4-6045BDEE16E6'', ''355ECE47-BC5B-45D7-8B52-967446517137'', ''C43A32A6-3400-4A03-A0E3-8817D24C341D'', ''16AB21D1-8047-41B9-8AEA-CD253DED9743'', ''4EDC5656-949F-4FA4-B909-DFC61AD4E1C3'', ''DE8EE300-B423-4B86-9E92-B06CAF7F0C3E'', ''D2021771-50D7-4E0F-A2A8-27AC37E01B34'', ''F3C49FE2-B5D9-40D4-8562-6596261772A0'', ''99273DAD-560E-4ABC-8332-C97AB58B7463'', ''890BDDC2-36D4-4330-9D37-655655E3491E'', ''0BD74CB0-4984-4684-8D14-C396CB04C76D'', ''1AE6BA62-CE7F-457C-8FA3-E5D12EF86761'', ''AEB408D2-162A-49AE-9DC2-DBE9A21A3C01'', ''5D4BC8D7-AB3F-444E-B85A-FC89297887B2'', ''19846E1A-FD8E-405F-A0FA-42A7AA44758D'', ''C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111'', ''55E5A944-6ECD-491D-A4E9-99E1453FEBDB'', ''2B248F34-2837-EF11-86D4-6045BDEE16E6'', ''E70CB104-6DDB-4590-938B-988D5ECCBA80'', ''FE2D86F3-5F03-4CF7-80EE-8C3F6F938886'', ''2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D'', ''03BDCB52-1A3A-408A-8079-879493A8598A'', ''7CACEB65-9239-4708-9304-95CFA929FB16'', ''122ED707-2BC0-42E8-B25F-6BDDE7164962'', ''47805F46-7EC5-47B6-84E0-1696F4F3F0A6'', ''BB2D871A-6A6B-4A45-A591-459F25CE1D78'', ''B6C212B2-332C-4D3A-8341-7D0BFB100B3E'', ''3F0D6CE5-AC53-4BBA-874A-3161B480CD97'', ''9E7091CE-D7D8-45A3-A9F4-25EF63E914A4'', ''603A95CB-2FF5-4179-BB54-5FCBC966882E'', ''669F9AC2-2A15-4EE0-8012-3709CD861B7C'', ''7532F81D-FD61-4A7B-9039-FCC6900287A7'', ''13248F34-2837-EF11-86D4-6045BDEE16E6'', ''B46E1990-487D-45D6-B91E-A77D58ED0229'', ''02E26617-130C-4A5A-B4D2-76F06F01C6A1'') AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[Entity] AS [te] WHERE [c_f].[AnchorType] IS NOT NULL AND [c_f].[LinkedEntityID] IS NOT NULL AND [te].[ID] = [c_f].[LinkedEntityID] AND (([te].[RecordAccessModel] = N''RecordGrant'' AND (EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag] WHERE [c_f].[AnchorType] IS NOT NULL AND [c_f].[LinkedEntityID] IS NOT NULL AND [rag].[EntityID] = [te].[ID] AND (([c_f].[LinkedRecordUUID] IS NOT NULL AND [rag].[RecordUUID] = [c_f].[LinkedRecordUUID]) OR ([c_f].[LinkedRecordUUID] IS NULL AND [rag].[RecordKey] = (CASE WHEN DATALENGTH(LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [c_f].[LinkedRecordID])))) <= 350 THEN CONVERT(NVARCHAR(350), LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [c_f].[LinkedRecordID])))) WHEN LEN(LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [c_f].[LinkedRecordID])))) > 350 AND PATINDEX(N''%['' + NCHAR(128) + N''-'' + NCHAR(65535) + N'']%'', LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [c_f].[LinkedRecordID]))) COLLATE Latin1_General_100_BIN2) = 0 THEN CONVERT(NVARCHAR(350), N''sha256:'' + LOWER(CONVERT(NVARCHAR(64), HASHBYTES(''SHA2_256'', CONVERT(VARCHAR(MAX), LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [c_f].[LinkedRecordID]))))), 2))) ELSE CONVERT(NVARCHAR(350), LOWER(TRIM(N'' '' + NCHAR(9) + NCHAR(10) + NCHAR(11) + NCHAR(12) + NCHAR(13) + NCHAR(160) FROM CONVERT(NVARCHAR(MAX), [c_f].[LinkedRecordID])))) END))) AND [rag].[PropagatesToLinked] = 1 AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE())))) OR ([te].[HasContainmentClosure] = 1 AND [c_f].[LinkedRecordUUID] IS NOT NULL AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] AS [rhc_p] INNER JOIN [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag] ON [rag].[EntityID] = [rhc_p].[EntityID] AND [rag].[RecordUUID] = [rhc_p].[AncestorUUID] WHERE [c_f].[AnchorType] IS NOT NULL AND [c_f].[LinkedEntityID] IS NOT NULL AND [rhc_p].[EntityID] = [te].[ID] AND [rhc_p].[InheritanceScope] = N''Containment'' AND [rhc_p].[DescendantUUID] = [c_f].[LinkedRecordUUID] AND [rhc_p].[Depth] > 0 AND [rag].[PropagatesToLinked] = 1 AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE()))))))) OR ([te].[RecordAccessModel] = N''Catalog'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] AS [ep] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [ur] ON [ur].[RoleID] = [ep].[RoleID] WHERE [c_f].[AnchorType] IS NOT NULL AND [c_f].[LinkedEntityID] IS NOT NULL AND [ep].[EntityID] = [te].[ID] AND [ur].[UserID] = ''{{UserID}}'' AND [ep].[CanRead] = 1 AND ([ep].[Type] IS NULL OR [ep].[Type] <> N''Deny'')) AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] AS [epd] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [urd] ON [urd].[RoleID] = [epd].[RoleID] WHERE [c_f].[AnchorType] IS NOT NULL AND [c_f].[LinkedEntityID] IS NOT NULL AND [epd].[EntityID] = [te].[ID] AND [urd].[UserID] = ''{{UserID}}'' AND [epd].[CanRead] = 1 AND [epd].[Type] = N''Deny''))))) OR (([c_f].[AnchorType] IS NULL OR [c_f].[LinkedEntityID] IS NULL OR [c_f].[LinkedRecordID] IS NULL) AND ([c_f].[TypeID] IS NULL OR [c_f].[TypeID] <> N''09E7A069-DB29-4329-BB29-4DF8CB998D94'') AND [c_f].[ParentID] IS NULL AND [c_f].[ProjectID] IS NOT NULL AND (LOWER([c_f].[AdditionalData]) LIKE N''%"inheritfolderaccess":true%'' OR LOWER([c_f].[AdditionalData]) LIKE N''%"inheritfolderaccess": true%'' OR LOWER([c_f].[AdditionalData]) LIKE N''%"inheritfolderaccess":"true"%'' OR LOWER([c_f].[AdditionalData]) LIKE N''%"inheritfolderaccess": "true"%'' OR LOWER([c_f].[AdditionalData]) LIKE N''%"inheritfolderaccess":1%'' OR LOWER([c_f].[AdditionalData]) LIKE N''%"inheritfolderaccess": 1%'') AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag_f] WHERE [c_f].[ProjectID] IS NOT NULL AND [rag_f].[EntityID] = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND [rag_f].[RecordUUID] = [c_f].[ProjectID] AND [rag_f].[CanRead] = 1 AND ([rag_f].[ExpiresAt] IS NULL OR [rag_f].[ExpiresAt] > GETUTCDATE()) AND (([rag_f].[PrincipalType] = N''Public'' OR ([rag_f].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[UserEffectivePrincipal] AS [uep_f] WHERE [uep_f].[UserID] = ''{{UserID}}'' AND [uep_f].[PrincipalType] = [rag_f].[PrincipalType] AND [uep_f].[PrincipalID] = [rag_f].[PrincipalID] AND [uep_f].[MaxVisibilityTier] <= [rag_f].[MaxVisibilityTier] AND ([rag_f].[InheritUpHierarchy] = 1 OR [uep_f].[ViaHierarchy] = 0) AND ([uep_f].[ExpiresAt] IS NULL OR [uep_f].[ExpiresAt] > GETUTCDATE()))))))) OR [ID] IN (SELECT [ns_f].[AudioFileID] FROM [${flyway:defaultSchema}].[NotetakerSession] AS [ns_f] WHERE [ns_f].[AudioFileID] IS NOT NULL AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[RecordAccessGrant] AS [rag] WHERE [rag].[EntityID] = ''E50C590A-4FA8-4697-9C21-BD6C3A37F7DC'' AND [rag].[RecordUUID] = [ns_f].[ID] AND [rag].[CanRead] = 1 AND ([rag].[ExpiresAt] IS NULL OR [rag].[ExpiresAt] > GETUTCDATE()) AND (([rag].[PrincipalType] = N''Public'' OR ([rag].[PrincipalType] = N''Everyone'' AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[User] AS [eu] WHERE [eu].[ID] = ''{{UserID}}'' AND [eu].[ID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[UserEffectivePrincipal] AS [uep] WHERE [uep].[UserID] = ''{{UserID}}'' AND [uep].[PrincipalType] = [rag].[PrincipalType] AND [uep].[PrincipalID] = [rag].[PrincipalID] AND [uep].[MaxVisibilityTier] <= [rag].[MaxVisibilityTier] AND ([rag].[InheritUpHierarchy] = 1 OR [uep].[ViaHierarchy] = 0) AND ([uep].[ExpiresAt] IS NULL OR [uep].[ExpiresAt] > GETUTCDATE()))))) OR [ID] IN (SELECT [aas_f].[RecordingFileID] FROM [${flyway:defaultSchema}].[AIAgentSession] AS [aas_f] WHERE [aas_f].[RecordingFileID] IS NOT NULL AND [aas_f].[UserID] = ''{{UserID}}'' AND [aas_f].[UserID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR [ID] IN (SELECT [arm_f].[FileID] FROM [${flyway:defaultSchema}].[AIAgentRunMedia] AS [arm_f] INNER JOIN [${flyway:defaultSchema}].[AIAgentRun] AS [ar_f] ON [ar_f].[ID] = [arm_f].[AgentRunID] WHERE [arm_f].[FileID] IS NOT NULL AND [ar_f].[UserID] = ''{{UserID}}'' AND [ar_f].[UserID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR [ID] IN (SELECT [prm_f].[FileID] FROM [${flyway:defaultSchema}].[AIPromptRunMedia] AS [prm_f] INNER JOIN [${flyway:defaultSchema}].[AIAgentRunStep] AS [ars_f] ON [ars_f].[TargetLogID] = [prm_f].[PromptRunID] AND [ars_f].[StepType] = N''Prompt'' INNER JOIN [${flyway:defaultSchema}].[AIAgentRun] AS [ar_pf] ON [ar_pf].[ID] = [ars_f].[AgentRunID] WHERE [prm_f].[FileID] IS NOT NULL AND [ar_pf].[UserID] = ''{{UserID}}'' AND [ar_pf].[UserID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR [ID] IN (SELECT [mrs_h].[FileID] FROM [${flyway:defaultSchema}].[MeetingRecordingSegment] AS [mrs_h] INNER JOIN [${flyway:defaultSchema}].[Meeting] AS [m_mrs] ON [m_mrs].[ID] = [mrs_h].[MeetingID] WHERE [mrs_h].[FileID] IS NOT NULL AND [m_mrs].[HostUserID] = ''{{UserID}}'' AND [m_mrs].[HostUserID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR [ID] IN (SELECT [mrs_p].[FileID] FROM [${flyway:defaultSchema}].[MeetingRecordingSegment] AS [mrs_p] INNER JOIN [${flyway:defaultSchema}].[MeetingParticipant] AS [mp_mrs] ON [mp_mrs].[MeetingID] = [mrs_p].[MeetingID] AND [mp_mrs].[BannedAt] IS NULL WHERE [mrs_p].[FileID] IS NOT NULL AND [mp_mrs].[UserID] = ''{{UserID}}'' AND [mp_mrs].[UserID] <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR [ID] IN (SELECT [bka_f].[FileID] FROM [${flyway:defaultSchema}].[BrandKitAsset] AS [bka_f] WHERE [bka_f].[FileID] IS NOT NULL AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] AS [ep_c] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [ur_c] ON [ur_c].[RoleID] = [ep_c].[RoleID] WHERE [ep_c].[EntityID] = ''712D12AA-7673-4221-A3FB-2BB7E4E50677'' AND [ur_c].[UserID] = ''{{UserID}}'' AND [ep_c].[CanRead] = 1 AND ([ep_c].[Type] IS NULL OR [ep_c].[Type] <> N''Deny'')) AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] AS [epd_c] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [urd_c] ON [urd_c].[RoleID] = [epd_c].[RoleID] WHERE [epd_c].[EntityID] = ''712D12AA-7673-4221-A3FB-2BB7E4E50677'' AND [urd_c].[UserID] = ''{{UserID}}'' AND [epd_c].[CanRead] = 1 AND [epd_c].[Type] = N''Deny'')) OR [ID] IN (SELECT [ci_f].[FileID] FROM [${flyway:defaultSchema}].[ContentItem] AS [ci_f] WHERE [ci_f].[FileID] IS NOT NULL AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] AS [ep_c] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [ur_c] ON [ur_c].[RoleID] = [ep_c].[RoleID] WHERE [ep_c].[EntityID] = ''B693AD50-0E66-EF11-A752-C0A5E8ACCB22'' AND [ur_c].[UserID] = ''{{UserID}}'' AND [ep_c].[CanRead] = 1 AND ([ep_c].[Type] IS NULL OR [ep_c].[Type] <> N''Deny'')) AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] AS [epd_c] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [urd_c] ON [urd_c].[RoleID] = [epd_c].[RoleID] WHERE [epd_c].[EntityID] = ''B693AD50-0E66-EF11-A752-C0A5E8ACCB22'' AND [urd_c].[UserID] = ''{{UserID}}'' AND [epd_c].[CanRead] = 1 AND [epd_c].[Type] = N''Deny'')) OR [ID] IN (SELECT [db_f].[FileID] FROM [${flyway:defaultSchema}].[DiagnosticBundle] AS [db_f] WHERE [db_f].[FileID] IS NOT NULL AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] AS [ep_c] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [ur_c] ON [ur_c].[RoleID] = [ep_c].[RoleID] WHERE [ep_c].[EntityID] = ''A385086E-1147-4042-AE36-D808CE850EF9'' AND [ur_c].[UserID] = ''{{UserID}}'' AND [ep_c].[CanRead] = 1 AND ([ep_c].[Type] IS NULL OR [ep_c].[Type] <> N''Deny'')) AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] AS [epd_c] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [urd_c] ON [urd_c].[RoleID] = [epd_c].[RoleID] WHERE [epd_c].[EntityID] = ''A385086E-1147-4042-AE36-D808CE850EF9'' AND [urd_c].[UserID] = ''{{UserID}}'' AND [epd_c].[CanRead] = 1 AND [epd_c].[Type] = N''Deny'')) OR [ID] IN (SELECT [mlm_f].[ArtifactFileID] FROM [${flyway:defaultSchema}].[MLModel] AS [mlm_f] WHERE [mlm_f].[ArtifactFileID] IS NOT NULL AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] AS [ep_c] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [ur_c] ON [ur_c].[RoleID] = [ep_c].[RoleID] WHERE [ep_c].[EntityID] = ''A3997636-011D-46E0-BC01-8B1E61E1087B'' AND [ur_c].[UserID] = ''{{UserID}}'' AND [ep_c].[CanRead] = 1 AND ([ep_c].[Type] IS NULL OR [ep_c].[Type] <> N''Deny'')) AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] AS [epd_c] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [urd_c] ON [urd_c].[RoleID] = [epd_c].[RoleID] WHERE [epd_c].[EntityID] = ''A3997636-011D-46E0-BC01-8B1E61E1087B'' AND [urd_c].[UserID] = ''{{UserID}}'' AND [epd_c].[CanRead] = 1 AND [epd_c].[Type] = N''Deny'')) OR EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[MLTrainingSnapshot] AS [mts_f] WHERE ([mts_f].[MatrixFileID] = [File].[ID] OR [mts_f].[ProvenanceFileID] = [File].[ID] OR [mts_f].[RowManifestFileID] = [File].[ID]) AND EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] AS [ep_c] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [ur_c] ON [ur_c].[RoleID] = [ep_c].[RoleID] WHERE [ep_c].[EntityID] = ''F36CDE0E-DBCD-4527-9AF6-66D8C710C8E6'' AND [ur_c].[UserID] = ''{{UserID}}'' AND [ep_c].[CanRead] = 1 AND ([ep_c].[Type] IS NULL OR [ep_c].[Type] <> N''Deny'')) AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] AS [epd_c] INNER JOIN [${flyway:defaultSchema}].[UserRole] AS [urd_c] ON [urd_c].[RoleID] = [epd_c].[RoleID] WHERE [epd_c].[EntityID] = ''F36CDE0E-DBCD-4527-9AF6-66D8C710C8E6'' AND [urd_c].[UserID] = ''{{UserID}}'' AND [epd_c].[CanRead] = 1 AND [epd_c].[Type] = N''Deny'')))',
    [PlatformVariants] = N'{"FilterText":{"postgresql":"(\"ID\" IN (SELECT rag.\"RecordUUID\" FROM \"__mj\".\"RecordAccessGrant\" AS rag INNER JOIN \"__mj\".\"UserEffectivePrincipal\" AS uep ON uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" WHERE rag.\"EntityID\" = ''29248F34-2837-EF11-86D4-6045BDEE16E6'' AND rag.\"RecordUUID\" IS NOT NULL AND uep.\"UserID\" = ''{{UserID}}'' AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW()) AND rag.\"CanRead\" = TRUE AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW())) OR \"ID\" IN (SELECT rag_b.\"RecordUUID\" FROM \"__mj\".\"RecordAccessGrant\" AS rag_b WHERE rag_b.\"EntityID\" = ''29248F34-2837-EF11-86D4-6045BDEE16E6'' AND rag_b.\"RecordUUID\" IS NOT NULL AND rag_b.\"CanRead\" = TRUE AND (rag_b.\"ExpiresAt\" IS NULL OR rag_b.\"ExpiresAt\" > NOW()) AND (rag_b.\"PrincipalType\" = ''Public'' OR (rag_b.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')))) OR \"ID\" IN (SELECT al.\"FileID\" FROM \"__mj\".\"FileEntityRecordLink\" AS al INNER JOIN \"__mj\".\"Entity\" AS te ON te.\"ID\" = al.\"EntityID\" WHERE al.\"FileID\" IS NOT NULL AND al.\"EntityID\" IS NOT NULL AND al.\"EntityID\" NOT IN (''29248F34-2837-EF11-86D4-6045BDEE16E6'', ''58C8C895-E3AA-48C2-BA68-808337235873'', ''1615C276-3021-4A0B-B2E8-0121273577E8'', ''D4B4E749-81D8-4341-AE73-19B866CC20E6'', ''12248F34-2837-EF11-86D4-6045BDEE16E6'', ''355ECE47-BC5B-45D7-8B52-967446517137'', ''C43A32A6-3400-4A03-A0E3-8817D24C341D'', ''16AB21D1-8047-41B9-8AEA-CD253DED9743'', ''4EDC5656-949F-4FA4-B909-DFC61AD4E1C3'', ''DE8EE300-B423-4B86-9E92-B06CAF7F0C3E'', ''D2021771-50D7-4E0F-A2A8-27AC37E01B34'', ''F3C49FE2-B5D9-40D4-8562-6596261772A0'', ''99273DAD-560E-4ABC-8332-C97AB58B7463'', ''890BDDC2-36D4-4330-9D37-655655E3491E'', ''0BD74CB0-4984-4684-8D14-C396CB04C76D'', ''1AE6BA62-CE7F-457C-8FA3-E5D12EF86761'', ''AEB408D2-162A-49AE-9DC2-DBE9A21A3C01'', ''5D4BC8D7-AB3F-444E-B85A-FC89297887B2'', ''19846E1A-FD8E-405F-A0FA-42A7AA44758D'', ''C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111'', ''55E5A944-6ECD-491D-A4E9-99E1453FEBDB'', ''2B248F34-2837-EF11-86D4-6045BDEE16E6'', ''E70CB104-6DDB-4590-938B-988D5ECCBA80'', ''FE2D86F3-5F03-4CF7-80EE-8C3F6F938886'', ''2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D'', ''03BDCB52-1A3A-408A-8079-879493A8598A'', ''7CACEB65-9239-4708-9304-95CFA929FB16'', ''122ED707-2BC0-42E8-B25F-6BDDE7164962'', ''47805F46-7EC5-47B6-84E0-1696F4F3F0A6'', ''BB2D871A-6A6B-4A45-A591-459F25CE1D78'', ''B6C212B2-332C-4D3A-8341-7D0BFB100B3E'', ''3F0D6CE5-AC53-4BBA-874A-3161B480CD97'', ''9E7091CE-D7D8-45A3-A9F4-25EF63E914A4'', ''603A95CB-2FF5-4179-BB54-5FCBC966882E'', ''669F9AC2-2A15-4EE0-8012-3709CD861B7C'', ''7532F81D-FD61-4A7B-9039-FCC6900287A7'') AND ((te.\"RecordAccessModel\" = ''RecordGrant'' AND (EXISTS (SELECT 1 FROM \"__mj\".\"RecordAccessGrant\" AS rag WHERE rag.\"EntityID\" = al.\"EntityID\" AND ((al.\"RecordUUID\" IS NOT NULL AND rag.\"RecordUUID\" = al.\"RecordUUID\") OR (al.\"RecordUUID\" IS NULL AND rag.\"RecordKey\" = (CASE WHEN octet_length(convert_to(lower(btrim((al.\"RecordID\")::text, E'' \\t\\r\\n\\f\\v\\u00a0'')), ''UTF8'')) <= 350 THEN lower(btrim((al.\"RecordID\")::text, E'' \\t\\r\\n\\f\\v\\u00a0'')) ELSE ''sha256:'' || encode(sha256(convert_to(lower(btrim((al.\"RecordID\")::text, E'' \\t\\r\\n\\f\\v\\u00a0'')), ''UTF8'')), ''hex'') END))) AND rag.\"PropagatesToLinked\" = TRUE AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW())))) OR (te.\"HasContainmentClosure\" = TRUE AND al.\"RecordUUID\" IS NOT NULL AND EXISTS (SELECT 1 FROM \"__mj\".\"RecordHierarchyClosure\" AS rhc_p INNER JOIN \"__mj\".\"RecordAccessGrant\" AS rag ON rag.\"EntityID\" = rhc_p.\"EntityID\" AND rag.\"RecordUUID\" = rhc_p.\"AncestorUUID\" WHERE rhc_p.\"EntityID\" = al.\"EntityID\" AND rhc_p.\"InheritanceScope\" = ''Containment'' AND rhc_p.\"DescendantUUID\" = al.\"RecordUUID\" AND rhc_p.\"Depth\" > 0 AND rag.\"PropagatesToLinked\" = TRUE AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW()))))))) OR (te.\"RecordAccessModel\" = ''Catalog'' AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"FileEntityRecordLink\" AS al_scoped INNER JOIN \"__mj\".\"Entity\" AS te_scoped ON te_scoped.\"ID\" = al_scoped.\"EntityID\" WHERE al_scoped.\"FileID\" = al.\"FileID\" AND te_scoped.\"RecordAccessModel\" <> ''Catalog'') AND EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS ep INNER JOIN \"__mj\".\"UserRole\" AS ur ON ur.\"RoleID\" = ep.\"RoleID\" WHERE ep.\"EntityID\" = al.\"EntityID\" AND ur.\"UserID\" = ''{{UserID}}'' AND ep.\"CanRead\" = TRUE AND (ep.\"Type\" IS NULL OR ep.\"Type\" <> ''Deny'')) AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS epd INNER JOIN \"__mj\".\"UserRole\" AS urd ON urd.\"RoleID\" = epd.\"RoleID\" WHERE epd.\"EntityID\" = al.\"EntityID\" AND urd.\"UserID\" = ''{{UserID}}'' AND epd.\"CanRead\" = TRUE AND epd.\"Type\" = ''Deny'')) OR (te.\"RecordAccessModel\" = ''LegacyRowFilter'' AND al.\"RecordUUID\" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS epd_l INNER JOIN \"__mj\".\"UserRole\" AS urd_l ON urd_l.\"RoleID\" = epd_l.\"RoleID\" WHERE epd_l.\"EntityID\" = al.\"EntityID\" AND urd_l.\"UserID\" = ''{{UserID}}'' AND epd_l.\"CanRead\" = TRUE AND epd_l.\"Type\" = ''Deny'') AND EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS ep_l INNER JOIN \"__mj\".\"UserRole\" AS ur_l ON ur_l.\"RoleID\" = ep_l.\"RoleID\" WHERE ep_l.\"EntityID\" = al.\"EntityID\" AND ur_l.\"UserID\" = ''{{UserID}}'' AND ep_l.\"CanRead\" = TRUE AND (ep_l.\"Type\" IS NULL OR ep_l.\"Type\" <> ''Deny'') AND ((te.\"ID\" = ''A9F4E293-3D67-480A-99AB-9AC4ADFC232B'' AND (ep_l.\"ReadRLSFilterID\" IS NULL OR (ep_l.\"ReadRLSFilterID\" = ''B88C6E58-3CFE-4B89-B994-89C2F7E0474F'' AND EXISTS (SELECT 1 FROM \"__mj\".\"AIAgentSuggestion\" AS lt_0_0 WHERE lt_0_0.\"ID\" = al.\"RecordUUID\" AND ((lt_0_0.\"UserID\" = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM \"__mj\".\"User\" u LEFT JOIN \"__mj\".\"UserRole\" ur ON ur.\"UserID\" = u.\"ID\" LEFT JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE u.\"ID\" = ''{{UserID}}'' AND (BTRIM(u.\"Type\") = ''Owner'' OR r.\"Name\" IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration''))))))))) OR (te.\"ID\" = ''CDB135CC-6D3C-480B-90AE-25B7805F82C1'' AND (ep_l.\"ReadRLSFilterID\" IS NULL OR (ep_l.\"ReadRLSFilterID\" = ''6FCE5955-49D9-4AD8-98E1-595EFEC85133'' AND EXISTS (SELECT 1 FROM \"__mj\".\"AIAgent\" AS lt_1_0 WHERE lt_1_0.\"ID\" = al.\"RecordUUID\" AND ((lt_1_0.\"OwnerUserID\" = ''{{UserID}}'' OR (lt_1_0.\"BaseAgentID\" IS NULL AND lt_1_0.\"ID\" NOT IN (SELECT ap.\"AgentID\" FROM \"__mj\".\"AIAgentPermission\" ap WHERE ap.\"AgentID\" IS NOT NULL)) OR lt_1_0.\"ID\" IN (SELECT ap.\"AgentID\" FROM \"__mj\".\"AIAgentPermission\" ap WHERE ap.\"AgentID\" IS NOT NULL AND (ap.\"CanView\" = TRUE OR ap.\"CanRun\" = TRUE OR ap.\"CanEdit\" = TRUE OR ap.\"CanDelete\" = TRUE OR ap.\"CanInstantiate\" = TRUE) AND (ap.\"UserID\" = ''{{UserID}}'' OR ap.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"User\" u LEFT JOIN \"__mj\".\"UserRole\" ur ON ur.\"UserID\" = u.\"ID\" LEFT JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE u.\"ID\" = ''{{UserID}}'' AND (BTRIM(u.\"Type\") = ''Owner'' OR r.\"Name\" IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'', ''Agent Administrator''))))))) OR (ep_l.\"ReadRLSFilterID\" = ''D3A9E2C4-5F6B-4C7D-AE8F-9A0B1C2D3E4F'' AND EXISTS (SELECT 1 FROM \"__mj\".\"AIAgent\" AS lt_1_1 WHERE lt_1_1.\"ID\" = al.\"RecordUUID\" AND (lt_1_1.\"ID\" IN (SELECT cwi.\"PinnedAgentID\" FROM \"__mj\".\"ConversationWidgetInstance\" cwi WHERE cwi.\"Status\" = ''Active'' AND cwi.\"PinnedAgentID\" IS NOT NULL)))))) OR (te.\"ID\" = ''7C1C98D0-3978-4CE8-8E3F-C90301E59767'' AND (ep_l.\"ReadRLSFilterID\" IS NULL OR (ep_l.\"ReadRLSFilterID\" = ''E1AF0003-0000-4000-B000-000000000003'' AND EXISTS (SELECT 1 FROM \"__mj\".\"AIPromptRun\" AS lt_2_0 WHERE lt_2_0.\"ID\" = al.\"RecordUUID\" AND (lt_2_0.\"ID\" IN (SELECT ars.\"TargetLogID\" FROM \"__mj\".\"AIAgentRunStep\" ars INNER JOIN \"__mj\".\"AIAgentRun\" ar ON ar.\"ID\" = ars.\"AgentRunID\" WHERE ars.\"StepType\" = ''Prompt'' AND ars.\"TargetLogID\" IS NOT NULL AND ar.\"UserID\" = ''{{UserID}}'')))))) OR (te.\"ID\" = ''6D3D08A7-12F2-42EA-BD15-128FBE4A4259'' AND (ep_l.\"ReadRLSFilterID\" IS NULL OR (ep_l.\"ReadRLSFilterID\" = ''C04BCFB7-B880-44A6-9D6E-1633A4D03469'' AND EXISTS (SELECT 1 FROM \"__mj\".\"ApplicationRole\" AS lt_3_0 WHERE lt_3_0.\"ID\" = al.\"RecordUUID\" AND (lt_3_0.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}'')))))) OR (te.\"ID\" = ''3BED585D-B150-4899-AB06-8A19624EA9BE'' AND (ep_l.\"ReadRLSFilterID\" IS NULL OR (ep_l.\"ReadRLSFilterID\" = ''A7AAF229-B929-4A1E-9EA1-2123A0642CEA'' AND EXISTS (SELECT 1 FROM \"__mj\".\"FeatureValue\" AS lt_4_0 WHERE lt_4_0.\"ID\" = al.\"RecordUUID\" AND (lt_4_0.\"Source\" <> ''Model'' OR lt_4_0.\"MLModelScoringBindingID\" IN (SELECT b.\"ID\" FROM \"__mj\".\"MLModelScoringBinding\" b JOIN \"__mj\".\"vwUserHeldAuthorizations\" a ON a.\"AuthorizationID\" = b.\"ViewAuthorizationID\" WHERE a.\"UserID\" = ''{{UserID}}'')))))) OR (te.\"ID\" = ''1A487757-9198-4346-85CE-8A5374E82FE9'' AND (ep_l.\"ReadRLSFilterID\" IS NULL OR (ep_l.\"ReadRLSFilterID\" = ''462D8750-FF1F-4FEC-BF4B-074F1B451481'' AND EXISTS (SELECT 1 FROM \"__mj\".\"Graph\" AS lt_5_0 WHERE lt_5_0.\"ID\" = al.\"RecordUUID\" AND (((lt_5_0.\"ID\" NOT IN (SELECT d.\"GraphID\" FROM \"__mj\".\"GraphPermission\" d WHERE d.\"UserID\" = ''{{UserID}}'' AND d.\"PermissionLevel\" = ''None'') AND (lt_5_0.\"ID\" IN (SELECT gp.\"GraphID\" FROM \"__mj\".\"GraphPermission\" gp WHERE gp.\"PermissionLevel\" IN (''Read'', ''Use'', ''Approve'') AND (gp.\"UserID\" = ''{{UserID}}'' OR gp.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT ur.\"UserID\" FROM \"__mj\".\"UserRole\" ur INNER JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE ur.\"UserID\" = ''{{UserID}}'' AND LOWER(BTRIM(r.\"Name\")) IN (''system administrator'', ''administrator'', ''admin'', ''administration'')))) OR ''{{UserID}}'' IN (SELECT u.\"ID\" FROM \"__mj\".\"User\" u WHERE u.\"ID\" = ''{{UserID}}'' AND LOWER(BTRIM(u.\"Type\")) = ''owner''))))))) OR (te.\"ID\" = ''7FAA091D-C1A3-48A7-82D2-3D17729470F9'' AND (ep_l.\"ReadRLSFilterID\" IS NULL OR (ep_l.\"ReadRLSFilterID\" = ''4D421671-D531-4208-8068-2FC92685305A'' AND EXISTS (SELECT 1 FROM \"__mj\".\"RubricEvaluation\" AS lt_6_0 WHERE lt_6_0.\"ID\" = al.\"RecordUUID\" AND ((lt_6_0.\"EvaluatorUserID\" = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM \"__mj\".\"AuthorizationRole\" ar INNER JOIN \"__mj\".\"UserRole\" ur ON ur.\"RoleID\" = ar.\"RoleID\" INNER JOIN \"__mj\".\"Authorization\" auth ON auth.\"ID\" = ar.\"AuthorizationID\" WHERE ur.\"UserID\" = ''{{UserID}}'' AND auth.\"Name\" = ''Administer Rubric Evaluations'' AND auth.\"IsActive\" = TRUE AND ar.\"Type\" = ''Allow'' AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"AuthorizationRole\" denied INNER JOIN \"__mj\".\"UserRole\" deniedUserRole ON deniedUserRole.\"RoleID\" = denied.\"RoleID\" WHERE deniedUserRole.\"UserID\" = ''{{UserID}}'' AND denied.\"AuthorizationID\" = auth.\"ID\" AND denied.\"Type\" = ''Deny''))))))))))))) OR \"ID\" IN (SELECT av_f.\"FileID\" FROM \"__mj\".\"ArtifactVersion\" AS av_f INNER JOIN \"__mj\".\"Artifact\" AS a_f ON a_f.\"ID\" = av_f.\"ArtifactID\" WHERE av_f.\"FileID\" IS NOT NULL AND (((a_f.\"DelegateEntityID\" IS NULL OR a_f.\"DelegateRecordID\" IS NULL) AND (a_f.\"UserID\" = ''{{UserID}}'' AND a_f.\"UserID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')) OR EXISTS (SELECT 1 FROM \"__mj\".\"RecordAccessGrant\" AS rag WHERE rag.\"EntityID\" = ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'' AND rag.\"RecordUUID\" = a_f.\"ID\" AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW())))) OR EXISTS (SELECT 1 FROM \"__mj\".\"RecordHierarchyClosure\" AS rhc_p INNER JOIN \"__mj\".\"RecordAccessGrant\" AS rag ON rag.\"EntityID\" = rhc_p.\"EntityID\" AND rag.\"RecordUUID\" = rhc_p.\"AncestorUUID\" WHERE rhc_p.\"EntityID\" = ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'' AND rhc_p.\"InheritanceScope\" = ''Containment'' AND rhc_p.\"DescendantUUID\" = a_f.\"ID\" AND rhc_p.\"Depth\" > 0 AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW())))) OR (a_f.\"DelegateEntityID\" IS NOT NULL AND a_f.\"DelegateEntityID\" NOT IN (''58C8C895-E3AA-48C2-BA68-808337235873'', ''1615C276-3021-4A0B-B2E8-0121273577E8'', ''D4B4E749-81D8-4341-AE73-19B866CC20E6'', ''12248F34-2837-EF11-86D4-6045BDEE16E6'', ''355ECE47-BC5B-45D7-8B52-967446517137'', ''C43A32A6-3400-4A03-A0E3-8817D24C341D'', ''16AB21D1-8047-41B9-8AEA-CD253DED9743'', ''4EDC5656-949F-4FA4-B909-DFC61AD4E1C3'', ''DE8EE300-B423-4B86-9E92-B06CAF7F0C3E'', ''D2021771-50D7-4E0F-A2A8-27AC37E01B34'', ''F3C49FE2-B5D9-40D4-8562-6596261772A0'', ''99273DAD-560E-4ABC-8332-C97AB58B7463'', ''890BDDC2-36D4-4330-9D37-655655E3491E'', ''0BD74CB0-4984-4684-8D14-C396CB04C76D'', ''1AE6BA62-CE7F-457C-8FA3-E5D12EF86761'', ''AEB408D2-162A-49AE-9DC2-DBE9A21A3C01'', ''5D4BC8D7-AB3F-444E-B85A-FC89297887B2'', ''19846E1A-FD8E-405F-A0FA-42A7AA44758D'', ''C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111'', ''55E5A944-6ECD-491D-A4E9-99E1453FEBDB'', ''2B248F34-2837-EF11-86D4-6045BDEE16E6'', ''E70CB104-6DDB-4590-938B-988D5ECCBA80'', ''FE2D86F3-5F03-4CF7-80EE-8C3F6F938886'', ''2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D'', ''03BDCB52-1A3A-408A-8079-879493A8598A'', ''7CACEB65-9239-4708-9304-95CFA929FB16'', ''122ED707-2BC0-42E8-B25F-6BDDE7164962'', ''47805F46-7EC5-47B6-84E0-1696F4F3F0A6'', ''BB2D871A-6A6B-4A45-A591-459F25CE1D78'', ''B6C212B2-332C-4D3A-8341-7D0BFB100B3E'', ''3F0D6CE5-AC53-4BBA-874A-3161B480CD97'', ''9E7091CE-D7D8-45A3-A9F4-25EF63E914A4'', ''603A95CB-2FF5-4179-BB54-5FCBC966882E'', ''669F9AC2-2A15-4EE0-8012-3709CD861B7C'', ''7532F81D-FD61-4A7B-9039-FCC6900287A7'', ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'') AND EXISTS (SELECT 1 FROM \"__mj\".\"Entity\" AS te WHERE a_f.\"DelegateEntityID\" IS NOT NULL AND te.\"ID\" = a_f.\"DelegateEntityID\" AND ((te.\"RecordAccessModel\" = ''RecordGrant'' AND (EXISTS (SELECT 1 FROM \"__mj\".\"RecordAccessGrant\" AS rag WHERE a_f.\"DelegateEntityID\" IS NOT NULL AND rag.\"EntityID\" = te.\"ID\" AND ((a_f.\"DelegateRecordUUID\" IS NOT NULL AND rag.\"RecordUUID\" = a_f.\"DelegateRecordUUID\") OR (a_f.\"DelegateRecordUUID\" IS NULL AND rag.\"RecordKey\" = (CASE WHEN octet_length(convert_to(lower(btrim((a_f.\"DelegateRecordID\")::text, E'' \\t\\r\\n\\f\\v\\u00a0'')), ''UTF8'')) <= 350 THEN lower(btrim((a_f.\"DelegateRecordID\")::text, E'' \\t\\r\\n\\f\\v\\u00a0'')) ELSE ''sha256:'' || encode(sha256(convert_to(lower(btrim((a_f.\"DelegateRecordID\")::text, E'' \\t\\r\\n\\f\\v\\u00a0'')), ''UTF8'')), ''hex'') END))) AND rag.\"PropagatesToLinked\" = TRUE AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW())))) OR (te.\"HasContainmentClosure\" = TRUE AND a_f.\"DelegateRecordUUID\" IS NOT NULL AND EXISTS (SELECT 1 FROM \"__mj\".\"RecordHierarchyClosure\" AS rhc_p INNER JOIN \"__mj\".\"RecordAccessGrant\" AS rag ON rag.\"EntityID\" = rhc_p.\"EntityID\" AND rag.\"RecordUUID\" = rhc_p.\"AncestorUUID\" WHERE a_f.\"DelegateEntityID\" IS NOT NULL AND rhc_p.\"EntityID\" = te.\"ID\" AND rhc_p.\"InheritanceScope\" = ''Containment'' AND rhc_p.\"DescendantUUID\" = a_f.\"DelegateRecordUUID\" AND rhc_p.\"Depth\" > 0 AND rag.\"PropagatesToLinked\" = TRUE AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW()))))))) OR (te.\"RecordAccessModel\" = ''Catalog'' AND EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS ep INNER JOIN \"__mj\".\"UserRole\" AS ur ON ur.\"RoleID\" = ep.\"RoleID\" WHERE a_f.\"DelegateEntityID\" IS NOT NULL AND ep.\"EntityID\" = te.\"ID\" AND ur.\"UserID\" = ''{{UserID}}'' AND ep.\"CanRead\" = TRUE AND (ep.\"Type\" IS NULL OR ep.\"Type\" <> ''Deny'')) AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS epd INNER JOIN \"__mj\".\"UserRole\" AS urd ON urd.\"RoleID\" = epd.\"RoleID\" WHERE a_f.\"DelegateEntityID\" IS NOT NULL AND epd.\"EntityID\" = te.\"ID\" AND urd.\"UserID\" = ''{{UserID}}'' AND epd.\"CanRead\" = TRUE AND epd.\"Type\" = ''Deny''))))) OR a_f.\"ID\" IN (SELECT rhc_ca.\"DescendantUUID\" FROM \"__mj\".\"RecordHierarchyClosure\" AS rhc_ca INNER JOIN \"__mj\".\"CollectionArtifact\" AS ca ON ca.\"ArtifactID\" = rhc_ca.\"AncestorUUID\" WHERE rhc_ca.\"EntityID\" = ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'' AND rhc_ca.\"InheritanceScope\" = ''Containment'' AND ((rhc_ca.\"Depth\" = 0 AND ((a_f.\"DelegateEntityID\" IS NULL OR a_f.\"DelegateRecordID\" IS NULL) OR (a_f.\"DelegateEntityID\" = ''F89B45D0-ADF1-4168-B60F-D62D62B94822'' AND a_f.\"DelegateRecordUUID\" IS NOT NULL AND EXISTS (SELECT 1 FROM \"__mj\".\"NotetakerSession\" AS ns_d WHERE ns_d.\"ID\" = a_f.\"DelegateRecordUUID\" AND ns_d.\"VisibilityScope\" = ''Shared'')))) OR (rhc_ca.\"Depth\" > 0 AND EXISTS (SELECT 1 FROM \"__mj\".\"RecordAccessGrant\" AS rag_co WHERE rag_co.\"EntityID\" = ''F48D2341-8667-40BB-BCA8-87D7F80E16CD'' AND rag_co.\"RecordUUID\" = rhc_ca.\"AncestorUUID\" AND rag_co.\"SourceKind\" = ''Owner''))) AND (EXISTS (SELECT 1 FROM \"__mj\".\"RecordAccessGrant\" AS rag_c WHERE rag_c.\"EntityID\" = ''FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'' AND rag_c.\"RecordUUID\" = ca.\"CollectionID\" AND rag_c.\"CanRead\" = TRUE AND (rag_c.\"ExpiresAt\" IS NULL OR rag_c.\"ExpiresAt\" > NOW()) AND ((rag_c.\"PrincipalType\" = ''Public'' OR (rag_c.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep_c WHERE uep_c.\"UserID\" = ''{{UserID}}'' AND uep_c.\"PrincipalType\" = rag_c.\"PrincipalType\" AND uep_c.\"PrincipalID\" = rag_c.\"PrincipalID\" AND uep_c.\"MaxVisibilityTier\" <= rag_c.\"MaxVisibilityTier\" AND (rag_c.\"InheritUpHierarchy\" = TRUE OR uep_c.\"ViaHierarchy\" = FALSE) AND (uep_c.\"ExpiresAt\" IS NULL OR uep_c.\"ExpiresAt\" > NOW())))) OR EXISTS (SELECT 1 FROM \"__mj\".\"RecordHierarchyClosure\" AS rhc_c INNER JOIN \"__mj\".\"RecordAccessGrant\" AS rag_c ON rag_c.\"EntityID\" = rhc_c.\"EntityID\" AND rag_c.\"RecordUUID\" = rhc_c.\"AncestorUUID\" WHERE rhc_c.\"EntityID\" = ''FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E'' AND rhc_c.\"InheritanceScope\" = ''Containment'' AND rhc_c.\"DescendantUUID\" = ca.\"CollectionID\" AND rhc_c.\"Depth\" > 0 AND rag_c.\"CanRead\" = TRUE AND (rag_c.\"ExpiresAt\" IS NULL OR rag_c.\"ExpiresAt\" > NOW()) AND ((rag_c.\"PrincipalType\" = ''Public'' OR (rag_c.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep_c WHERE uep_c.\"UserID\" = ''{{UserID}}'' AND uep_c.\"PrincipalType\" = rag_c.\"PrincipalType\" AND uep_c.\"PrincipalID\" = rag_c.\"PrincipalID\" AND uep_c.\"MaxVisibilityTier\" <= rag_c.\"MaxVisibilityTier\" AND (rag_c.\"InheritUpHierarchy\" = TRUE OR uep_c.\"ViaHierarchy\" = FALSE) AND (uep_c.\"ExpiresAt\" IS NULL OR uep_c.\"ExpiresAt\" > NOW())))))))) OR EXISTS (SELECT 1 FROM \"__mj\".\"Conversation\" AS c_f WHERE c_f.\"__mj_DeletedAt\" IS NULL AND (c_f.\"RecordingFileID\" = \"File\".\"ID\" OR EXISTS (SELECT 1 FROM \"__mj\".\"ConversationDetailAttachment\" AS cda_f INNER JOIN \"__mj\".\"ConversationDetail\" AS cd_f ON cd_f.\"ID\" = cda_f.\"ConversationDetailID\" WHERE cda_f.\"FileID\" = \"File\".\"ID\" AND cd_f.\"ConversationID\" = c_f.\"ID\")) AND (((c_f.\"AnchorType\" IS NULL OR c_f.\"LinkedEntityID\" IS NULL OR c_f.\"LinkedRecordID\" IS NULL) AND (c_f.\"UserID\" = ''{{UserID}}'' AND c_f.\"UserID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'')) OR EXISTS (SELECT 1 FROM \"__mj\".\"RecordAccessGrant\" AS rag WHERE rag.\"EntityID\" = ''13248F34-2837-EF11-86D4-6045BDEE16E6'' AND rag.\"RecordUUID\" = c_f.\"ID\" AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW())))) OR (c_f.\"AnchorType\" IS NOT NULL AND c_f.\"LinkedEntityID\" IS NOT NULL AND c_f.\"LinkedEntityID\" NOT IN (''58C8C895-E3AA-48C2-BA68-808337235873'', ''1615C276-3021-4A0B-B2E8-0121273577E8'', ''D4B4E749-81D8-4341-AE73-19B866CC20E6'', ''12248F34-2837-EF11-86D4-6045BDEE16E6'', ''355ECE47-BC5B-45D7-8B52-967446517137'', ''C43A32A6-3400-4A03-A0E3-8817D24C341D'', ''16AB21D1-8047-41B9-8AEA-CD253DED9743'', ''4EDC5656-949F-4FA4-B909-DFC61AD4E1C3'', ''DE8EE300-B423-4B86-9E92-B06CAF7F0C3E'', ''D2021771-50D7-4E0F-A2A8-27AC37E01B34'', ''F3C49FE2-B5D9-40D4-8562-6596261772A0'', ''99273DAD-560E-4ABC-8332-C97AB58B7463'', ''890BDDC2-36D4-4330-9D37-655655E3491E'', ''0BD74CB0-4984-4684-8D14-C396CB04C76D'', ''1AE6BA62-CE7F-457C-8FA3-E5D12EF86761'', ''AEB408D2-162A-49AE-9DC2-DBE9A21A3C01'', ''5D4BC8D7-AB3F-444E-B85A-FC89297887B2'', ''19846E1A-FD8E-405F-A0FA-42A7AA44758D'', ''C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111'', ''55E5A944-6ECD-491D-A4E9-99E1453FEBDB'', ''2B248F34-2837-EF11-86D4-6045BDEE16E6'', ''E70CB104-6DDB-4590-938B-988D5ECCBA80'', ''FE2D86F3-5F03-4CF7-80EE-8C3F6F938886'', ''2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D'', ''03BDCB52-1A3A-408A-8079-879493A8598A'', ''7CACEB65-9239-4708-9304-95CFA929FB16'', ''122ED707-2BC0-42E8-B25F-6BDDE7164962'', ''47805F46-7EC5-47B6-84E0-1696F4F3F0A6'', ''BB2D871A-6A6B-4A45-A591-459F25CE1D78'', ''B6C212B2-332C-4D3A-8341-7D0BFB100B3E'', ''3F0D6CE5-AC53-4BBA-874A-3161B480CD97'', ''9E7091CE-D7D8-45A3-A9F4-25EF63E914A4'', ''603A95CB-2FF5-4179-BB54-5FCBC966882E'', ''669F9AC2-2A15-4EE0-8012-3709CD861B7C'', ''7532F81D-FD61-4A7B-9039-FCC6900287A7'', ''13248F34-2837-EF11-86D4-6045BDEE16E6'', ''B46E1990-487D-45D6-B91E-A77D58ED0229'', ''02E26617-130C-4A5A-B4D2-76F06F01C6A1'') AND EXISTS (SELECT 1 FROM \"__mj\".\"Entity\" AS te WHERE c_f.\"AnchorType\" IS NOT NULL AND c_f.\"LinkedEntityID\" IS NOT NULL AND te.\"ID\" = c_f.\"LinkedEntityID\" AND ((te.\"RecordAccessModel\" = ''RecordGrant'' AND (EXISTS (SELECT 1 FROM \"__mj\".\"RecordAccessGrant\" AS rag WHERE c_f.\"AnchorType\" IS NOT NULL AND c_f.\"LinkedEntityID\" IS NOT NULL AND rag.\"EntityID\" = te.\"ID\" AND ((c_f.\"LinkedRecordUUID\" IS NOT NULL AND rag.\"RecordUUID\" = c_f.\"LinkedRecordUUID\") OR (c_f.\"LinkedRecordUUID\" IS NULL AND rag.\"RecordKey\" = (CASE WHEN octet_length(convert_to(lower(btrim((c_f.\"LinkedRecordID\")::text, E'' \\t\\r\\n\\f\\v\\u00a0'')), ''UTF8'')) <= 350 THEN lower(btrim((c_f.\"LinkedRecordID\")::text, E'' \\t\\r\\n\\f\\v\\u00a0'')) ELSE ''sha256:'' || encode(sha256(convert_to(lower(btrim((c_f.\"LinkedRecordID\")::text, E'' \\t\\r\\n\\f\\v\\u00a0'')), ''UTF8'')), ''hex'') END))) AND rag.\"PropagatesToLinked\" = TRUE AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW())))) OR (te.\"HasContainmentClosure\" = TRUE AND c_f.\"LinkedRecordUUID\" IS NOT NULL AND EXISTS (SELECT 1 FROM \"__mj\".\"RecordHierarchyClosure\" AS rhc_p INNER JOIN \"__mj\".\"RecordAccessGrant\" AS rag ON rag.\"EntityID\" = rhc_p.\"EntityID\" AND rag.\"RecordUUID\" = rhc_p.\"AncestorUUID\" WHERE c_f.\"AnchorType\" IS NOT NULL AND c_f.\"LinkedEntityID\" IS NOT NULL AND rhc_p.\"EntityID\" = te.\"ID\" AND rhc_p.\"InheritanceScope\" = ''Containment'' AND rhc_p.\"DescendantUUID\" = c_f.\"LinkedRecordUUID\" AND rhc_p.\"Depth\" > 0 AND rag.\"PropagatesToLinked\" = TRUE AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW()))))))) OR (te.\"RecordAccessModel\" = ''Catalog'' AND EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS ep INNER JOIN \"__mj\".\"UserRole\" AS ur ON ur.\"RoleID\" = ep.\"RoleID\" WHERE c_f.\"AnchorType\" IS NOT NULL AND c_f.\"LinkedEntityID\" IS NOT NULL AND ep.\"EntityID\" = te.\"ID\" AND ur.\"UserID\" = ''{{UserID}}'' AND ep.\"CanRead\" = TRUE AND (ep.\"Type\" IS NULL OR ep.\"Type\" <> ''Deny'')) AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS epd INNER JOIN \"__mj\".\"UserRole\" AS urd ON urd.\"RoleID\" = epd.\"RoleID\" WHERE c_f.\"AnchorType\" IS NOT NULL AND c_f.\"LinkedEntityID\" IS NOT NULL AND epd.\"EntityID\" = te.\"ID\" AND urd.\"UserID\" = ''{{UserID}}'' AND epd.\"CanRead\" = TRUE AND epd.\"Type\" = ''Deny''))))) OR ((c_f.\"AnchorType\" IS NULL OR c_f.\"LinkedEntityID\" IS NULL OR c_f.\"LinkedRecordID\" IS NULL) AND (c_f.\"TypeID\" IS NULL OR c_f.\"TypeID\" <> ''09E7A069-DB29-4329-BB29-4DF8CB998D94'') AND c_f.\"ParentID\" IS NULL AND c_f.\"ProjectID\" IS NOT NULL AND (LOWER(c_f.\"AdditionalData\") LIKE ''%\"inheritfolderaccess\":true%'' OR LOWER(c_f.\"AdditionalData\") LIKE ''%\"inheritfolderaccess\": true%'' OR LOWER(c_f.\"AdditionalData\") LIKE ''%\"inheritfolderaccess\":\"true\"%'' OR LOWER(c_f.\"AdditionalData\") LIKE ''%\"inheritfolderaccess\": \"true\"%'' OR LOWER(c_f.\"AdditionalData\") LIKE ''%\"inheritfolderaccess\":1%'' OR LOWER(c_f.\"AdditionalData\") LIKE ''%\"inheritfolderaccess\": 1%'') AND EXISTS (SELECT 1 FROM \"__mj\".\"RecordAccessGrant\" AS rag_f WHERE c_f.\"ProjectID\" IS NOT NULL AND rag_f.\"EntityID\" = ''B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A'' AND rag_f.\"RecordUUID\" = c_f.\"ProjectID\" AND rag_f.\"CanRead\" = TRUE AND (rag_f.\"ExpiresAt\" IS NULL OR rag_f.\"ExpiresAt\" > NOW()) AND ((rag_f.\"PrincipalType\" = ''Public'' OR (rag_f.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep_f WHERE uep_f.\"UserID\" = ''{{UserID}}'' AND uep_f.\"PrincipalType\" = rag_f.\"PrincipalType\" AND uep_f.\"PrincipalID\" = rag_f.\"PrincipalID\" AND uep_f.\"MaxVisibilityTier\" <= rag_f.\"MaxVisibilityTier\" AND (rag_f.\"InheritUpHierarchy\" = TRUE OR uep_f.\"ViaHierarchy\" = FALSE) AND (uep_f.\"ExpiresAt\" IS NULL OR uep_f.\"ExpiresAt\" > NOW()))))))) OR \"ID\" IN (SELECT ns_f.\"AudioFileID\" FROM \"__mj\".\"NotetakerSession\" AS ns_f WHERE ns_f.\"AudioFileID\" IS NOT NULL AND EXISTS (SELECT 1 FROM \"__mj\".\"RecordAccessGrant\" AS rag WHERE rag.\"EntityID\" = ''F89B45D0-ADF1-4168-B60F-D62D62B94822'' AND rag.\"RecordUUID\" = ns_f.\"ID\" AND rag.\"CanRead\" = TRUE AND (rag.\"ExpiresAt\" IS NULL OR rag.\"ExpiresAt\" > NOW()) AND ((rag.\"PrincipalType\" = ''Public'' OR (rag.\"PrincipalType\" = ''Everyone'' AND EXISTS (SELECT 1 FROM \"__mj\".\"User\" AS eu WHERE eu.\"ID\" = ''{{UserID}}'' AND eu.\"ID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"UserEffectivePrincipal\" AS uep WHERE uep.\"UserID\" = ''{{UserID}}'' AND uep.\"PrincipalType\" = rag.\"PrincipalType\" AND uep.\"PrincipalID\" = rag.\"PrincipalID\" AND uep.\"MaxVisibilityTier\" <= rag.\"MaxVisibilityTier\" AND (rag.\"InheritUpHierarchy\" = TRUE OR uep.\"ViaHierarchy\" = FALSE) AND (uep.\"ExpiresAt\" IS NULL OR uep.\"ExpiresAt\" > NOW()))))) OR \"ID\" IN (SELECT aas_f.\"RecordingFileID\" FROM \"__mj\".\"AIAgentSession\" AS aas_f WHERE aas_f.\"RecordingFileID\" IS NOT NULL AND aas_f.\"UserID\" = ''{{UserID}}'' AND aas_f.\"UserID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR \"ID\" IN (SELECT arm_f.\"FileID\" FROM \"__mj\".\"AIAgentRunMedia\" AS arm_f INNER JOIN \"__mj\".\"AIAgentRun\" AS ar_f ON ar_f.\"ID\" = arm_f.\"AgentRunID\" WHERE arm_f.\"FileID\" IS NOT NULL AND ar_f.\"UserID\" = ''{{UserID}}'' AND ar_f.\"UserID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR \"ID\" IN (SELECT prm_f.\"FileID\" FROM \"__mj\".\"AIPromptRunMedia\" AS prm_f INNER JOIN \"__mj\".\"AIAgentRunStep\" AS ars_f ON ars_f.\"TargetLogID\" = prm_f.\"PromptRunID\" AND ars_f.\"StepType\" = ''Prompt'' INNER JOIN \"__mj\".\"AIAgentRun\" AS ar_pf ON ar_pf.\"ID\" = ars_f.\"AgentRunID\" WHERE prm_f.\"FileID\" IS NOT NULL AND ar_pf.\"UserID\" = ''{{UserID}}'' AND ar_pf.\"UserID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR \"ID\" IN (SELECT mrs_h.\"FileID\" FROM \"__mj\".\"MeetingRecordingSegment\" AS mrs_h INNER JOIN \"__mj\".\"Meeting\" AS m_mrs ON m_mrs.\"ID\" = mrs_h.\"MeetingID\" WHERE mrs_h.\"FileID\" IS NOT NULL AND m_mrs.\"HostUserID\" = ''{{UserID}}'' AND m_mrs.\"HostUserID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR \"ID\" IN (SELECT mrs_p.\"FileID\" FROM \"__mj\".\"MeetingRecordingSegment\" AS mrs_p INNER JOIN \"__mj\".\"MeetingParticipant\" AS mp_mrs ON mp_mrs.\"MeetingID\" = mrs_p.\"MeetingID\" AND mp_mrs.\"BannedAt\" IS NULL WHERE mrs_p.\"FileID\" IS NOT NULL AND mp_mrs.\"UserID\" = ''{{UserID}}'' AND mp_mrs.\"UserID\" <> ''273910DF-28F1-45C1-A8F8-6E9AD8E5F008'' AND ''{{IsAnonymous}}'' <> ''1'') OR \"ID\" IN (SELECT bka_f.\"FileID\" FROM \"__mj\".\"BrandKitAsset\" AS bka_f WHERE bka_f.\"FileID\" IS NOT NULL AND EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS ep_c INNER JOIN \"__mj\".\"UserRole\" AS ur_c ON ur_c.\"RoleID\" = ep_c.\"RoleID\" WHERE ep_c.\"EntityID\" = ''712D12AA-7673-4221-A3FB-2BB7E4E50677'' AND ur_c.\"UserID\" = ''{{UserID}}'' AND ep_c.\"CanRead\" = TRUE AND (ep_c.\"Type\" IS NULL OR ep_c.\"Type\" <> ''Deny'')) AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS epd_c INNER JOIN \"__mj\".\"UserRole\" AS urd_c ON urd_c.\"RoleID\" = epd_c.\"RoleID\" WHERE epd_c.\"EntityID\" = ''712D12AA-7673-4221-A3FB-2BB7E4E50677'' AND urd_c.\"UserID\" = ''{{UserID}}'' AND epd_c.\"CanRead\" = TRUE AND epd_c.\"Type\" = ''Deny'')) OR \"ID\" IN (SELECT ci_f.\"FileID\" FROM \"__mj\".\"ContentItem\" AS ci_f WHERE ci_f.\"FileID\" IS NOT NULL AND EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS ep_c INNER JOIN \"__mj\".\"UserRole\" AS ur_c ON ur_c.\"RoleID\" = ep_c.\"RoleID\" WHERE ep_c.\"EntityID\" = ''B693AD50-0E66-EF11-A752-C0A5E8ACCB22'' AND ur_c.\"UserID\" = ''{{UserID}}'' AND ep_c.\"CanRead\" = TRUE AND (ep_c.\"Type\" IS NULL OR ep_c.\"Type\" <> ''Deny'')) AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS epd_c INNER JOIN \"__mj\".\"UserRole\" AS urd_c ON urd_c.\"RoleID\" = epd_c.\"RoleID\" WHERE epd_c.\"EntityID\" = ''B693AD50-0E66-EF11-A752-C0A5E8ACCB22'' AND urd_c.\"UserID\" = ''{{UserID}}'' AND epd_c.\"CanRead\" = TRUE AND epd_c.\"Type\" = ''Deny'')) OR \"ID\" IN (SELECT db_f.\"FileID\" FROM \"__mj\".\"DiagnosticBundle\" AS db_f WHERE db_f.\"FileID\" IS NOT NULL AND EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS ep_c INNER JOIN \"__mj\".\"UserRole\" AS ur_c ON ur_c.\"RoleID\" = ep_c.\"RoleID\" WHERE ep_c.\"EntityID\" = ''A385086E-1147-4042-AE36-D808CE850EF9'' AND ur_c.\"UserID\" = ''{{UserID}}'' AND ep_c.\"CanRead\" = TRUE AND (ep_c.\"Type\" IS NULL OR ep_c.\"Type\" <> ''Deny'')) AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS epd_c INNER JOIN \"__mj\".\"UserRole\" AS urd_c ON urd_c.\"RoleID\" = epd_c.\"RoleID\" WHERE epd_c.\"EntityID\" = ''A385086E-1147-4042-AE36-D808CE850EF9'' AND urd_c.\"UserID\" = ''{{UserID}}'' AND epd_c.\"CanRead\" = TRUE AND epd_c.\"Type\" = ''Deny'')) OR \"ID\" IN (SELECT mlm_f.\"ArtifactFileID\" FROM \"__mj\".\"MLModel\" AS mlm_f WHERE mlm_f.\"ArtifactFileID\" IS NOT NULL AND EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS ep_c INNER JOIN \"__mj\".\"UserRole\" AS ur_c ON ur_c.\"RoleID\" = ep_c.\"RoleID\" WHERE ep_c.\"EntityID\" = ''A3997636-011D-46E0-BC01-8B1E61E1087B'' AND ur_c.\"UserID\" = ''{{UserID}}'' AND ep_c.\"CanRead\" = TRUE AND (ep_c.\"Type\" IS NULL OR ep_c.\"Type\" <> ''Deny'')) AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS epd_c INNER JOIN \"__mj\".\"UserRole\" AS urd_c ON urd_c.\"RoleID\" = epd_c.\"RoleID\" WHERE epd_c.\"EntityID\" = ''A3997636-011D-46E0-BC01-8B1E61E1087B'' AND urd_c.\"UserID\" = ''{{UserID}}'' AND epd_c.\"CanRead\" = TRUE AND epd_c.\"Type\" = ''Deny'')) OR EXISTS (SELECT 1 FROM \"__mj\".\"MLTrainingSnapshot\" AS mts_f WHERE (mts_f.\"MatrixFileID\" = \"File\".\"ID\" OR mts_f.\"ProvenanceFileID\" = \"File\".\"ID\" OR mts_f.\"RowManifestFileID\" = \"File\".\"ID\") AND EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS ep_c INNER JOIN \"__mj\".\"UserRole\" AS ur_c ON ur_c.\"RoleID\" = ep_c.\"RoleID\" WHERE ep_c.\"EntityID\" = ''F36CDE0E-DBCD-4527-9AF6-66D8C710C8E6'' AND ur_c.\"UserID\" = ''{{UserID}}'' AND ep_c.\"CanRead\" = TRUE AND (ep_c.\"Type\" IS NULL OR ep_c.\"Type\" <> ''Deny'')) AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"EntityPermission\" AS epd_c INNER JOIN \"__mj\".\"UserRole\" AS urd_c ON urd_c.\"RoleID\" = epd_c.\"RoleID\" WHERE epd_c.\"EntityID\" = ''F36CDE0E-DBCD-4527-9AF6-66D8C710C8E6'' AND urd_c.\"UserID\" = ''{{UserID}}'' AND epd_c.\"CanRead\" = TRUE AND epd_c.\"Type\" = ''Deny'')))"},"_meta":{"translatedBy":"generator","sourceDialect":"sqlserver","verified":true,"templateHash":"49f1a1387e17345dae65224b8c85f615f50d8f7270f318252211bc0a4aa2f5b6","templateMarker":"-- @mj-rls-template-hash: 49f1a1387e17345dae65224b8c85f615f50d8f7270f318252211bc0a4aa2f5b6","templateSpec":{"AnchorEntityID":"29248F34-2837-EF11-86D4-6045BDEE16E6","AnchorTableName":"File","AnchorPrimaryKeyColumn":"ID","DirectOwnerField":null,"DirectNonAnchoredGuardColumn":null,"VisibilityField":null,"InternalVisibilityValues":[],"LinkTableSchema":"__mj","LinkTableName":"FileEntityRecordLink","LinkFKColumn":"FileID","IsSelfAnchoredLink":false,"SelfAnchorConditionColumn":null,"TargetEntityIDColumn":"EntityID","TargetRecordIDColumn":"RecordID","TargetRecordUUIDColumn":"RecordUUID","UseContainmentOnAnchor":false,"CoreSchema":"__mj","LegacyRowFilterTargets":[{"EntityID":"A9F4E293-3D67-480A-99AB-9AC4ADFC232B","SchemaName":"__mj","BaseTable":"AIAgentSuggestion","PrimaryKeyColumn":"ID","CheckEntityPermissions":true,"RoleFilters":[{"FilterID":"B88C6E58-3CFE-4B89-B994-89C2F7E0474F","SqlServerReadFilterSQL":"([lt_0_0].[UserID] = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM [__mj].[User] [u] LEFT JOIN [__mj].[UserRole] [ur] ON [ur].[UserID] = [u].[ID] LEFT JOIN [__mj].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [u].[ID] = ''{{UserID}}'' AND (LTRIM(RTRIM([u].[Type])) = ''Owner'' OR [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration''))))","PostgresReadFilterSQL":"(lt_0_0.\"UserID\" = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM \"__mj\".\"User\" u LEFT JOIN \"__mj\".\"UserRole\" ur ON ur.\"UserID\" = u.\"ID\" LEFT JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE u.\"ID\" = ''{{UserID}}'' AND (BTRIM(u.\"Type\") = ''Owner'' OR r.\"Name\" IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration''))))"}]},{"EntityID":"CDB135CC-6D3C-480B-90AE-25B7805F82C1","SchemaName":"__mj","BaseTable":"AIAgent","PrimaryKeyColumn":"ID","CheckEntityPermissions":true,"RoleFilters":[{"FilterID":"6FCE5955-49D9-4AD8-98E1-595EFEC85133","SqlServerReadFilterSQL":"([lt_1_0].[OwnerUserID] = ''{{UserID}}'' OR ([lt_1_0].[BaseAgentID] IS NULL AND [lt_1_0].[ID] NOT IN (SELECT [ap].[AgentID] FROM [__mj].[AIAgentPermission] [ap] WHERE [ap].[AgentID] IS NOT NULL)) OR [lt_1_0].[ID] IN (SELECT [ap].[AgentID] FROM [__mj].[AIAgentPermission] [ap] WHERE [ap].[AgentID] IS NOT NULL AND ([ap].[CanView] = 1 OR [ap].[CanRun] = 1 OR [ap].[CanEdit] = 1 OR [ap].[CanDelete] = 1 OR [ap].[CanInstantiate] = 1) AND ([ap].[UserID] = ''{{UserID}}'' OR [ap].[RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))) OR EXISTS (SELECT 1 FROM [__mj].[User] [u] LEFT JOIN [__mj].[UserRole] [ur] ON [ur].[UserID] = [u].[ID] LEFT JOIN [__mj].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [u].[ID] = ''{{UserID}}'' AND (LTRIM(RTRIM([u].[Type])) = ''Owner'' OR [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'', ''Agent Administrator''))))","PostgresReadFilterSQL":"(lt_1_0.\"OwnerUserID\" = ''{{UserID}}'' OR (lt_1_0.\"BaseAgentID\" IS NULL AND lt_1_0.\"ID\" NOT IN (SELECT ap.\"AgentID\" FROM \"__mj\".\"AIAgentPermission\" ap WHERE ap.\"AgentID\" IS NOT NULL)) OR lt_1_0.\"ID\" IN (SELECT ap.\"AgentID\" FROM \"__mj\".\"AIAgentPermission\" ap WHERE ap.\"AgentID\" IS NOT NULL AND (ap.\"CanView\" = TRUE OR ap.\"CanRun\" = TRUE OR ap.\"CanEdit\" = TRUE OR ap.\"CanDelete\" = TRUE OR ap.\"CanInstantiate\" = TRUE) AND (ap.\"UserID\" = ''{{UserID}}'' OR ap.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))) OR EXISTS (SELECT 1 FROM \"__mj\".\"User\" u LEFT JOIN \"__mj\".\"UserRole\" ur ON ur.\"UserID\" = u.\"ID\" LEFT JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE u.\"ID\" = ''{{UserID}}'' AND (BTRIM(u.\"Type\") = ''Owner'' OR r.\"Name\" IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'', ''Agent Administrator''))))"},{"FilterID":"D3A9E2C4-5F6B-4C7D-AE8F-9A0B1C2D3E4F","SqlServerReadFilterSQL":"[lt_1_1].[ID] IN (SELECT [cwi].[PinnedAgentID] FROM [__mj].[ConversationWidgetInstance] [cwi] WHERE [cwi].[Status] = N''Active'' AND [cwi].[PinnedAgentID] IS NOT NULL)","PostgresReadFilterSQL":"lt_1_1.\"ID\" IN (SELECT cwi.\"PinnedAgentID\" FROM \"__mj\".\"ConversationWidgetInstance\" cwi WHERE cwi.\"Status\" = ''Active'' AND cwi.\"PinnedAgentID\" IS NOT NULL)"}]},{"EntityID":"7C1C98D0-3978-4CE8-8E3F-C90301E59767","SchemaName":"__mj","BaseTable":"AIPromptRun","PrimaryKeyColumn":"ID","CheckEntityPermissions":true,"RoleFilters":[{"FilterID":"E1AF0003-0000-4000-B000-000000000003","SqlServerReadFilterSQL":"[lt_2_0].[ID] IN (SELECT [ars].[TargetLogID] FROM [__mj].[AIAgentRunStep] [ars] INNER JOIN [__mj].[AIAgentRun] [ar] ON [ar].[ID] = [ars].[AgentRunID] WHERE [ars].[StepType] = N''Prompt'' AND [ars].[TargetLogID] IS NOT NULL AND [ar].[UserID] = ''{{UserID}}'')","PostgresReadFilterSQL":"lt_2_0.\"ID\" IN (SELECT ars.\"TargetLogID\" FROM \"__mj\".\"AIAgentRunStep\" ars INNER JOIN \"__mj\".\"AIAgentRun\" ar ON ar.\"ID\" = ars.\"AgentRunID\" WHERE ars.\"StepType\" = ''Prompt'' AND ars.\"TargetLogID\" IS NOT NULL AND ar.\"UserID\" = ''{{UserID}}'')"}]},{"EntityID":"6D3D08A7-12F2-42EA-BD15-128FBE4A4259","SchemaName":"__mj","BaseTable":"ApplicationRole","PrimaryKeyColumn":"ID","CheckEntityPermissions":true,"RoleFilters":[{"FilterID":"C04BCFB7-B880-44A6-9D6E-1633A4D03469","SqlServerReadFilterSQL":"[lt_3_0].[RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}'')","PostgresReadFilterSQL":"lt_3_0.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}'')"}]},{"EntityID":"3BED585D-B150-4899-AB06-8A19624EA9BE","SchemaName":"__mj","BaseTable":"FeatureValue","PrimaryKeyColumn":"ID","CheckEntityPermissions":true,"RoleFilters":[{"FilterID":"A7AAF229-B929-4A1E-9EA1-2123A0642CEA","SqlServerReadFilterSQL":"[lt_4_0].[Source] <> ''Model'' OR [lt_4_0].[MLModelScoringBindingID] IN (SELECT b.ID FROM __mj.MLModelScoringBinding b JOIN __mj.vwUserHeldAuthorizations a ON a.AuthorizationID = b.ViewAuthorizationID WHERE a.UserID = ''{{UserID}}'')","PostgresReadFilterSQL":"lt_4_0.\"Source\" <> ''Model'' OR lt_4_0.\"MLModelScoringBindingID\" IN (SELECT b.\"ID\" FROM \"__mj\".\"MLModelScoringBinding\" b JOIN \"__mj\".\"vwUserHeldAuthorizations\" a ON a.\"AuthorizationID\" = b.\"ViewAuthorizationID\" WHERE a.\"UserID\" = ''{{UserID}}'')"}]},{"EntityID":"1A487757-9198-4346-85CE-8A5374E82FE9","SchemaName":"__mj","BaseTable":"Graph","PrimaryKeyColumn":"ID","CheckEntityPermissions":true,"RoleFilters":[{"FilterID":"462D8750-FF1F-4FEC-BF4B-074F1B451481","SqlServerReadFilterSQL":"(([lt_5_0].[ID] NOT IN (SELECT [d].[GraphID] FROM [__mj].[GraphPermission] [d] WHERE [d].[UserID] = ''{{UserID}}'' AND [d].[PermissionLevel] = ''None'') AND ([lt_5_0].[ID] IN (SELECT [gp].[GraphID] FROM [__mj].[GraphPermission] [gp] WHERE [gp].[PermissionLevel] IN (''Read'', ''Use'', ''Approve'') AND ([gp].[UserID] = ''{{UserID}}'' OR [gp].[RoleID] IN (SELECT [ur].[RoleID] FROM [__mj].[UserRole] [ur] WHERE [ur].[UserID] = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT [ur].[UserID] FROM [__mj].[UserRole] [ur] INNER JOIN [__mj].[Role] [r] ON [r].[ID] = [ur].[RoleID] WHERE [ur].[UserID] = ''{{UserID}}'' AND [r].[Name] IN (''System Administrator'', ''Administrator'', ''Admin'', ''Administration'')))) OR ''{{UserID}}'' IN (SELECT [u].[ID] FROM [__mj].[User] [u] WHERE [u].[ID] = ''{{UserID}}'' AND LTRIM(RTRIM([u].[Type])) = ''Owner''))","PostgresReadFilterSQL":"((lt_5_0.\"ID\" NOT IN (SELECT d.\"GraphID\" FROM \"__mj\".\"GraphPermission\" d WHERE d.\"UserID\" = ''{{UserID}}'' AND d.\"PermissionLevel\" = ''None'') AND (lt_5_0.\"ID\" IN (SELECT gp.\"GraphID\" FROM \"__mj\".\"GraphPermission\" gp WHERE gp.\"PermissionLevel\" IN (''Read'', ''Use'', ''Approve'') AND (gp.\"UserID\" = ''{{UserID}}'' OR gp.\"RoleID\" IN (SELECT ur.\"RoleID\" FROM \"__mj\".\"UserRole\" ur WHERE ur.\"UserID\" = ''{{UserID}}''))) OR ''{{UserID}}'' IN (SELECT ur.\"UserID\" FROM \"__mj\".\"UserRole\" ur INNER JOIN \"__mj\".\"Role\" r ON r.\"ID\" = ur.\"RoleID\" WHERE ur.\"UserID\" = ''{{UserID}}'' AND LOWER(BTRIM(r.\"Name\")) IN (''system administrator'', ''administrator'', ''admin'', ''administration'')))) OR ''{{UserID}}'' IN (SELECT u.\"ID\" FROM \"__mj\".\"User\" u WHERE u.\"ID\" = ''{{UserID}}'' AND LOWER(BTRIM(u.\"Type\")) = ''owner''))"}]},{"EntityID":"7FAA091D-C1A3-48A7-82D2-3D17729470F9","SchemaName":"__mj","BaseTable":"RubricEvaluation","PrimaryKeyColumn":"ID","CheckEntityPermissions":true,"RoleFilters":[{"FilterID":"4D421671-D531-4208-8068-2FC92685305A","SqlServerReadFilterSQL":"([lt_6_0].[EvaluatorUserID] = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM [__mj].[AuthorizationRole] AS [ar] INNER JOIN [__mj].[UserRole] AS [ur] ON [ur].[RoleID] = [ar].[RoleID] INNER JOIN [__mj].[Authorization] AS [auth] ON [auth].[ID] = [ar].[AuthorizationID] WHERE [ur].[UserID] = ''{{UserID}}'' AND [auth].[Name] = N''Administer Rubric Evaluations'' AND [auth].[IsActive] = 1 AND [ar].[Type] = N''Allow'' AND NOT EXISTS (SELECT 1 FROM [__mj].[AuthorizationRole] AS [denied] INNER JOIN [__mj].[UserRole] AS [deniedUserRole] ON [deniedUserRole].[RoleID] = [denied].[RoleID] WHERE [deniedUserRole].[UserID] = ''{{UserID}}'' AND [denied].[AuthorizationID] = [auth].[ID] AND [denied].[Type] = N''Deny'')))","PostgresReadFilterSQL":"(lt_6_0.\"EvaluatorUserID\" = ''{{UserID}}'' OR EXISTS (SELECT 1 FROM \"__mj\".\"AuthorizationRole\" ar INNER JOIN \"__mj\".\"UserRole\" ur ON ur.\"RoleID\" = ar.\"RoleID\" INNER JOIN \"__mj\".\"Authorization\" auth ON auth.\"ID\" = ar.\"AuthorizationID\" WHERE ur.\"UserID\" = ''{{UserID}}'' AND auth.\"Name\" = ''Administer Rubric Evaluations'' AND auth.\"IsActive\" = TRUE AND ar.\"Type\" = ''Allow'' AND NOT EXISTS (SELECT 1 FROM \"__mj\".\"AuthorizationRole\" denied INNER JOIN \"__mj\".\"UserRole\" deniedUserRole ON deniedUserRole.\"RoleID\" = denied.\"RoleID\" WHERE deniedUserRole.\"UserID\" = ''{{UserID}}'' AND denied.\"AuthorizationID\" = auth.\"ID\" AND denied.\"Type\" = ''Deny'')))"}]}],"ExtraAccessBranches":[{"Kind":"NestedAttachmentTarget","OuterMatchColumn":"ID","TargetSchema":"__mj","TargetTable":"Artifact","TargetAlias":"a_f","TargetPKColumn":"ID","ViaSingleJoin":{"SchemaName":"__mj","TableName":"ArtifactVersion","Alias":"av_f","OuterFKColumn":"FileID","TargetFKColumn":"ArtifactID"},"TargetSpec":{"AnchorEntityID":"F48D2341-8667-40BB-BCA8-87D7F80E16CD","AnchorTableName":"Artifact","AnchorPrimaryKeyColumn":"ID","DirectOwnerField":"UserID","DirectNonAnchoredGuardColumn":null,"DirectNonAnchoredGuardColumns":["DelegateEntityID","DelegateRecordID"],"VisibilityField":null,"InternalVisibilityValues":[],"LinkTableSchema":"__mj","LinkTableName":"Artifact","LinkFKColumn":null,"IsSelfAnchoredLink":true,"SelfAnchorConditionColumn":null,"TargetEntityIDColumn":"DelegateEntityID","TargetRecordIDColumn":"DelegateRecordID","TargetRecordUUIDColumn":"DelegateRecordUUID","UseContainmentOnAnchor":true,"CoreSchema":"__mj","LegacyRowFilterTargets":[],"CollectionMembershipSpec":{"CollectionEntityID":"FA0D11D1-4E8D-44D6-8C2B-55EEB3208E3E","JunctionSchema":"__mj","JunctionTable":"CollectionArtifact","JunctionCollectionIDColumn":"CollectionID","JunctionVersionIDColumn":null,"VersionSchema":null,"VersionTable":null,"VersionTargetIDColumn":null,"JunctionDirectTargetIDColumn":"ArtifactID","IncludeContainmentAncestors":true,"GuardColumnsAnyNull":["DelegateEntityID","DelegateRecordID"],"DeferDelegate":{"DelegateEntityIDColumn":"DelegateEntityID","DelegateRecordUUIDColumn":"DelegateRecordUUID","DelegateEntityID":"E50C590A-4FA8-4697-9C21-BD6C3A37F7DC","PostgresDelegateEntityID":"F89B45D0-ADF1-4168-B60F-D62D62B94822","TargetSchema":"__mj","TargetTable":"NotetakerSession","TargetPKColumn":"ID","VisibilityField":"VisibilityScope","DeferValues":["Shared"]}},"ExcludeTargetEntityIDs":["58C8C895-E3AA-48C2-BA68-808337235873","1615C276-3021-4A0B-B2E8-0121273577E8","D4B4E749-81D8-4341-AE73-19B866CC20E6","12248F34-2837-EF11-86D4-6045BDEE16E6","355ECE47-BC5B-45D7-8B52-967446517137","C43A32A6-3400-4A03-A0E3-8817D24C341D","16AB21D1-8047-41B9-8AEA-CD253DED9743","4EDC5656-949F-4FA4-B909-DFC61AD4E1C3","DE8EE300-B423-4B86-9E92-B06CAF7F0C3E","D2021771-50D7-4E0F-A2A8-27AC37E01B34","F3C49FE2-B5D9-40D4-8562-6596261772A0","99273DAD-560E-4ABC-8332-C97AB58B7463","890BDDC2-36D4-4330-9D37-655655E3491E","0BD74CB0-4984-4684-8D14-C396CB04C76D","1AE6BA62-CE7F-457C-8FA3-E5D12EF86761","AEB408D2-162A-49AE-9DC2-DBE9A21A3C01","5D4BC8D7-AB3F-444E-B85A-FC89297887B2","19846E1A-FD8E-405F-A0FA-42A7AA44758D","C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111","55E5A944-6ECD-491D-A4E9-99E1453FEBDB","2B248F34-2837-EF11-86D4-6045BDEE16E6","E70CB104-6DDB-4590-938B-988D5ECCBA80","FE2D86F3-5F03-4CF7-80EE-8C3F6F938886","2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D","03BDCB52-1A3A-408A-8079-879493A8598A","7CACEB65-9239-4708-9304-95CFA929FB16","122ED707-2BC0-42E8-B25F-6BDDE7164962","47805F46-7EC5-47B6-84E0-1696F4F3F0A6","BB2D871A-6A6B-4A45-A591-459F25CE1D78","B6C212B2-332C-4D3A-8341-7D0BFB100B3E","3F0D6CE5-AC53-4BBA-874A-3161B480CD97","9E7091CE-D7D8-45A3-A9F4-25EF63E914A4","603A95CB-2FF5-4179-BB54-5FCBC966882E","669F9AC2-2A15-4EE0-8012-3709CD861B7C","7532F81D-FD61-4A7B-9039-FCC6900287A7","F48D2341-8667-40BB-BCA8-87D7F80E16CD"],"OuterTableAlias":"a_f"}},{"Kind":"NestedAttachmentTarget","OuterMatchColumn":"ID","TargetSchema":"__mj","TargetTable":"Conversation","TargetAlias":"c_f","TargetPKColumn":"ID","SoftDeleteColumn":"__mj_DeletedAt","DirectMatchColumns":["RecordingFileID"],"ViaTwoHopJoin":{"LeafSchema":"__mj","LeafTable":"ConversationDetailAttachment","LeafAlias":"cda_f","LeafOuterFKColumn":"FileID","LeafParentFKColumn":"ConversationDetailID","ParentSchema":"__mj","ParentTable":"ConversationDetail","ParentAlias":"cd_f","ParentPKColumn":"ID","ParentTargetFKColumn":"ConversationID"},"TargetSpec":{"AnchorEntityID":"13248F34-2837-EF11-86D4-6045BDEE16E6","AnchorTableName":"Conversation","AnchorPrimaryKeyColumn":"ID","DirectOwnerField":"UserID","DirectNonAnchoredGuardColumn":null,"DirectNonAnchoredGuardColumns":["AnchorType","LinkedEntityID","LinkedRecordID"],"VisibilityField":null,"InternalVisibilityValues":[],"LinkTableSchema":"__mj","LinkTableName":"Conversation","LinkFKColumn":null,"IsSelfAnchoredLink":true,"SelfAnchorConditionColumn":"AnchorType","TargetEntityIDColumn":"LinkedEntityID","TargetRecordIDColumn":"LinkedRecordID","TargetRecordUUIDColumn":"LinkedRecordUUID","UseContainmentOnAnchor":false,"CoreSchema":"__mj","LegacyRowFilterTargets":[],"FolderInheritSpec":{"FolderEntityID":"B7E7DBA2-C9C1-4536-B71C-D50CDFE7673A","FolderIDColumn":"ProjectID","ParentExclusionColumn":"ParentID","OptInJsonColumn":"AdditionalData","OptInTrueSpellings":["\"inheritfolderaccess\":true","\"inheritfolderaccess\": true","\"inheritfolderaccess\":\"true\"","\"inheritfolderaccess\": \"true\"","\"inheritfolderaccess\":1","\"inheritfolderaccess\": 1"],"ExcludeTypeColumn":"TypeID","ExcludeTypeValue":"09E7A069-DB29-4329-BB29-4DF8CB998D94","ExcludeAnchoredColumns":["AnchorType","LinkedEntityID","LinkedRecordID"]},"ExcludeTargetEntityIDs":["58C8C895-E3AA-48C2-BA68-808337235873","1615C276-3021-4A0B-B2E8-0121273577E8","D4B4E749-81D8-4341-AE73-19B866CC20E6","12248F34-2837-EF11-86D4-6045BDEE16E6","355ECE47-BC5B-45D7-8B52-967446517137","C43A32A6-3400-4A03-A0E3-8817D24C341D","16AB21D1-8047-41B9-8AEA-CD253DED9743","4EDC5656-949F-4FA4-B909-DFC61AD4E1C3","DE8EE300-B423-4B86-9E92-B06CAF7F0C3E","D2021771-50D7-4E0F-A2A8-27AC37E01B34","F3C49FE2-B5D9-40D4-8562-6596261772A0","99273DAD-560E-4ABC-8332-C97AB58B7463","890BDDC2-36D4-4330-9D37-655655E3491E","0BD74CB0-4984-4684-8D14-C396CB04C76D","1AE6BA62-CE7F-457C-8FA3-E5D12EF86761","AEB408D2-162A-49AE-9DC2-DBE9A21A3C01","5D4BC8D7-AB3F-444E-B85A-FC89297887B2","19846E1A-FD8E-405F-A0FA-42A7AA44758D","C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111","55E5A944-6ECD-491D-A4E9-99E1453FEBDB","2B248F34-2837-EF11-86D4-6045BDEE16E6","E70CB104-6DDB-4590-938B-988D5ECCBA80","FE2D86F3-5F03-4CF7-80EE-8C3F6F938886","2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D","03BDCB52-1A3A-408A-8079-879493A8598A","7CACEB65-9239-4708-9304-95CFA929FB16","122ED707-2BC0-42E8-B25F-6BDDE7164962","47805F46-7EC5-47B6-84E0-1696F4F3F0A6","BB2D871A-6A6B-4A45-A591-459F25CE1D78","B6C212B2-332C-4D3A-8341-7D0BFB100B3E","3F0D6CE5-AC53-4BBA-874A-3161B480CD97","9E7091CE-D7D8-45A3-A9F4-25EF63E914A4","603A95CB-2FF5-4179-BB54-5FCBC966882E","669F9AC2-2A15-4EE0-8012-3709CD861B7C","7532F81D-FD61-4A7B-9039-FCC6900287A7","13248F34-2837-EF11-86D4-6045BDEE16E6","B46E1990-487D-45D6-B91E-A77D58ED0229","02E26617-130C-4A5A-B4D2-76F06F01C6A1"],"OuterTableAlias":"c_f"}},{"Kind":"RecordGrantTarget","OuterMatchColumn":"ID","TargetSchema":"__mj","TargetTable":"NotetakerSession","TargetAlias":"ns_f","TargetPKColumn":"ID","TargetFKColumn":"AudioFileID","TargetEntityID":"E50C590A-4FA8-4697-9C21-BD6C3A37F7DC","PostgresTargetEntityID":"F89B45D0-ADF1-4168-B60F-D62D62B94822","CoreSchema":"__mj"},{"Kind":"OwnerChain","OuterMatchColumn":"ID","Hops":[{"SchemaName":"__mj","TableName":"AIAgentSession","Alias":"aas_f","MatchLeftColumn":"RecordingFileID"}],"OwnerColumn":"UserID"},{"Kind":"OwnerChain","OuterMatchColumn":"ID","Hops":[{"SchemaName":"__mj","TableName":"AIAgentRunMedia","Alias":"arm_f","MatchLeftColumn":"FileID","NextJoinColumn":"AgentRunID"},{"SchemaName":"__mj","TableName":"AIAgentRun","Alias":"ar_f","MatchLeftColumn":"ID"}],"OwnerColumn":"UserID"},{"Kind":"OwnerChain","OuterMatchColumn":"ID","Hops":[{"SchemaName":"__mj","TableName":"AIPromptRunMedia","Alias":"prm_f","MatchLeftColumn":"FileID","NextJoinColumn":"PromptRunID"},{"SchemaName":"__mj","TableName":"AIAgentRunStep","Alias":"ars_f","MatchLeftColumn":"TargetLogID","NextJoinColumn":"AgentRunID","FilterEqualsColumn":"StepType","FilterEqualsValue":"Prompt"},{"SchemaName":"__mj","TableName":"AIAgentRun","Alias":"ar_pf","MatchLeftColumn":"ID"}],"OwnerColumn":"UserID"},{"Kind":"OwnerChain","OuterMatchColumn":"ID","Hops":[{"SchemaName":"__mj","TableName":"MeetingRecordingSegment","Alias":"mrs_h","MatchLeftColumn":"FileID","NextJoinColumn":"MeetingID"},{"SchemaName":"__mj","TableName":"Meeting","Alias":"m_mrs","MatchLeftColumn":"ID"}],"OwnerColumn":"HostUserID"},{"Kind":"OwnerChain","OuterMatchColumn":"ID","Hops":[{"SchemaName":"__mj","TableName":"MeetingRecordingSegment","Alias":"mrs_p","MatchLeftColumn":"FileID","NextJoinColumn":"MeetingID"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Alias":"mp_mrs","MatchLeftColumn":"MeetingID","FilterIsNullColumn":"BannedAt"}],"OwnerColumn":"UserID"},{"Kind":"CatalogReadCheck","OuterMatchColumn":"ID","TableSchema":"__mj","TableName":"BrandKitAsset","TableAlias":"bka_f","TableFKColumn":"FileID","CatalogEntityID":"712D12AA-7673-4221-A3FB-2BB7E4E50677","CoreSchema":"__mj"},{"Kind":"CatalogReadCheck","OuterMatchColumn":"ID","TableSchema":"__mj","TableName":"ContentItem","TableAlias":"ci_f","TableFKColumn":"FileID","CatalogEntityID":"B693AD50-0E66-EF11-A752-C0A5E8ACCB22","CoreSchema":"__mj"},{"Kind":"CatalogReadCheck","OuterMatchColumn":"ID","TableSchema":"__mj","TableName":"DiagnosticBundle","TableAlias":"db_f","TableFKColumn":"FileID","CatalogEntityID":"A385086E-1147-4042-AE36-D808CE850EF9","CoreSchema":"__mj"},{"Kind":"CatalogReadCheck","OuterMatchColumn":"ID","TableSchema":"__mj","TableName":"MLModel","TableAlias":"mlm_f","TableFKColumn":"ArtifactFileID","CatalogEntityID":"A3997636-011D-46E0-BC01-8B1E61E1087B","CoreSchema":"__mj"},{"Kind":"CatalogReadCheck","OuterMatchColumn":"ID","TableSchema":"__mj","TableName":"MLTrainingSnapshot","TableAlias":"mts_f","TableFKColumns":["MatrixFileID","ProvenanceFileID","RowManifestFileID"],"CatalogEntityID":"F36CDE0E-DBCD-4527-9AF6-66D8C710C8E6","CoreSchema":"__mj"}],"ExcludeTargetEntityIDs":["29248F34-2837-EF11-86D4-6045BDEE16E6","58C8C895-E3AA-48C2-BA68-808337235873","1615C276-3021-4A0B-B2E8-0121273577E8","D4B4E749-81D8-4341-AE73-19B866CC20E6","12248F34-2837-EF11-86D4-6045BDEE16E6","355ECE47-BC5B-45D7-8B52-967446517137","C43A32A6-3400-4A03-A0E3-8817D24C341D","16AB21D1-8047-41B9-8AEA-CD253DED9743","4EDC5656-949F-4FA4-B909-DFC61AD4E1C3","DE8EE300-B423-4B86-9E92-B06CAF7F0C3E","D2021771-50D7-4E0F-A2A8-27AC37E01B34","F3C49FE2-B5D9-40D4-8562-6596261772A0","99273DAD-560E-4ABC-8332-C97AB58B7463","890BDDC2-36D4-4330-9D37-655655E3491E","0BD74CB0-4984-4684-8D14-C396CB04C76D","1AE6BA62-CE7F-457C-8FA3-E5D12EF86761","AEB408D2-162A-49AE-9DC2-DBE9A21A3C01","5D4BC8D7-AB3F-444E-B85A-FC89297887B2","19846E1A-FD8E-405F-A0FA-42A7AA44758D","C754B94F-E7BC-4B8E-AD0B-4EC36C9DA111","55E5A944-6ECD-491D-A4E9-99E1453FEBDB","2B248F34-2837-EF11-86D4-6045BDEE16E6","E70CB104-6DDB-4590-938B-988D5ECCBA80","FE2D86F3-5F03-4CF7-80EE-8C3F6F938886","2CC24F2C-6C7C-4EC8-BDA7-3FDBBEC4535D","03BDCB52-1A3A-408A-8079-879493A8598A","7CACEB65-9239-4708-9304-95CFA929FB16","122ED707-2BC0-42E8-B25F-6BDDE7164962","47805F46-7EC5-47B6-84E0-1696F4F3F0A6","BB2D871A-6A6B-4A45-A591-459F25CE1D78","B6C212B2-332C-4D3A-8341-7D0BFB100B3E","3F0D6CE5-AC53-4BBA-874A-3161B480CD97","9E7091CE-D7D8-45A3-A9F4-25EF63E914A4","603A95CB-2FF5-4179-BB54-5FCBC966882E","669F9AC2-2A15-4EE0-8012-3709CD861B7C","7532F81D-FD61-4A7B-9039-FCC6900287A7"]}}}'
WHERE [ID] = '4A10F2E1-6C11-4A10-9F11-111111110009';
GO

-- Restrict UI / Developer / Integration roles to Read-only with RLS filter; ensure System has full CRUD
UPDATE ep
SET ep.[CanRead] = 1,
    ep.[CanCreate] = 0,
    ep.[CanUpdate] = 0,
    ep.[CanDelete] = 0,
    ep.[ReadRLSFilterID] = 'A6311887-5E0A-4B84-878B-7BCB40F6D2CC',
    ep.[CreateRLSFilterID] = NULL,
    ep.[UpdateRLSFilterID] = NULL,
    ep.[DeleteRLSFilterID] = NULL
FROM [${flyway:defaultSchema}].[EntityPermission] ep
INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = ep.[RoleID]
WHERE e.[Name] = N'MJ: Meeting Recording Segments'
  AND LOWER(ep.[Type]) = LOWER(N'Allow')
  AND LOWER(r.[Name]) IN (LOWER(N'UI'), LOWER(N'Developer'), LOWER(N'Integration'));
GO

INSERT INTO [${flyway:defaultSchema}].[EntityPermission] ([ID], [EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete])
SELECT '7D6A68D7-6424-4A6A-A8C2-9E9B01A5C1D2', e.[ID], r.[ID], N'Allow', 1, 1, 1, 1
FROM [${flyway:defaultSchema}].[Entity] e
CROSS JOIN [${flyway:defaultSchema}].[Role] r
WHERE e.[Name] = N'MJ: Meeting Recording Segments'
  AND LOWER(r.[Name]) = LOWER(N'System')
  AND NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission] ep
      WHERE ep.[EntityID] = e.[ID] AND ep.[RoleID] = r.[ID] AND LOWER(ep.[Type]) = LOWER(N'Allow')
  );
GO

-- Native SQL Server Row-Level Security Policy for MeetingRecordingSegment
-- @mj-rls-rule-hash: 10986a1f2aa98b6ba9b4da7285974ab0a9eaa4ecbb2d25e6deccc076b94f5822
DROP SECURITY POLICY IF EXISTS [${flyway:defaultSchema}].[sp_rls_MeetingRecordingSegment];
GO
DROP FUNCTION IF EXISTS [${flyway:defaultSchema}].[fn_rls_MeetingRecordingSegment_read];
GO
DROP FUNCTION IF EXISTS [${flyway:defaultSchema}].[fn_rls_MeetingRecordingSegment_create];
GO
DROP FUNCTION IF EXISTS [${flyway:defaultSchema}].[fn_rls_MeetingRecordingSegment_update];
GO
DROP FUNCTION IF EXISTS [${flyway:defaultSchema}].[fn_rls_MeetingRecordingSegment_delete];
GO
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_rls_MeetingRecordingSegment_read](@MeetingID uniqueidentifier)
RETURNS TABLE
WITH SCHEMABINDING
AS
-- @mj-rls-rule-hash: 10986a1f2aa98b6ba9b4da7285974ab0a9eaa4ecbb2d25e6deccc076b94f5822
-- Entity: MJ: Meeting Recording Segments | Operation: Read | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Recording Segments - Readable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Recording Segments - Readable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Recording Segments - Readable Rows]
RETURN (
    SELECT 1 AS [fn_rls_result]
    WHERE
    (
        IS_MEMBER(N'mj_rls_bypass') = 1 /* Bypass role: mj_rls_bypass */
        OR (
            NULLIF(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.user_id')), N'') IS NOT NULL
            AND (
                (
                    /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
                    CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
                )
                OR (
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meeting Recording Segments - Readable Rows */
                    (CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0)
                    AND ((@MeetingID IN (SELECT [m].[ID] FROM [${flyway:defaultSchema}].[Meeting] [m] WHERE (IS_MEMBER(N'mj_rls_bypass') = 0 AND NOT (CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0) AND ((CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0))) AND ([m].[HostUserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')))) OR @MeetingID IN (SELECT [mp].[MeetingID] FROM [${flyway:defaultSchema}].[MeetingParticipant] [mp] WHERE (IS_MEMBER(N'mj_rls_bypass') = 0 AND NOT (CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0) AND ((CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0))) AND ([mp].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) AND [mp].[BannedAt] IS NULL))))
                )
            )
        )
    )
);
GO
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_rls_MeetingRecordingSegment_create](@MeetingID uniqueidentifier)
RETURNS TABLE
WITH SCHEMABINDING
AS
-- @mj-rls-rule-hash: 10986a1f2aa98b6ba9b4da7285974ab0a9eaa4ecbb2d25e6deccc076b94f5822
-- Entity: MJ: Meeting Recording Segments | Operation: Create | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1]
RETURN (
    SELECT 1 AS [fn_rls_result]
    WHERE
    (
        IS_MEMBER(N'mj_rls_bypass') = 1 /* Bypass role: mj_rls_bypass */
        OR (
            NULLIF(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.user_id')), N'') IS NOT NULL
            AND (
                (
                    /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
                    CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
                )
            )
        )
    )
);
GO
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_rls_MeetingRecordingSegment_update](@MeetingID uniqueidentifier)
RETURNS TABLE
WITH SCHEMABINDING
AS
-- @mj-rls-rule-hash: 10986a1f2aa98b6ba9b4da7285974ab0a9eaa4ecbb2d25e6deccc076b94f5822
-- Entity: MJ: Meeting Recording Segments | Operation: Update | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1]
RETURN (
    SELECT 1 AS [fn_rls_result]
    WHERE
    (
        IS_MEMBER(N'mj_rls_bypass') = 1 /* Bypass role: mj_rls_bypass */
        OR (
            NULLIF(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.user_id')), N'') IS NOT NULL
            AND (
                (
                    /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
                    CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
                )
            )
        )
    )
);
GO
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_rls_MeetingRecordingSegment_delete](@MeetingID uniqueidentifier)
RETURNS TABLE
WITH SCHEMABINDING
AS
-- @mj-rls-rule-hash: 10986a1f2aa98b6ba9b4da7285974ab0a9eaa4ecbb2d25e6deccc076b94f5822
-- Entity: MJ: Meeting Recording Segments | Operation: Delete | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1]
RETURN (
    SELECT 1 AS [fn_rls_result]
    WHERE
    (
        IS_MEMBER(N'mj_rls_bypass') = 1 /* Bypass role: mj_rls_bypass */
        OR (
            NULLIF(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.user_id')), N'') IS NOT NULL
            AND (
                (
                    /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
                    CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0
                )
            )
        )
    )
);
GO
CREATE SECURITY POLICY [${flyway:defaultSchema}].[sp_rls_MeetingRecordingSegment]
    ADD FILTER PREDICATE [${flyway:defaultSchema}].[fn_rls_MeetingRecordingSegment_read]([MeetingID]) ON [${flyway:defaultSchema}].[MeetingRecordingSegment],
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_MeetingRecordingSegment_create]([MeetingID]) ON [${flyway:defaultSchema}].[MeetingRecordingSegment] AFTER INSERT,
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_MeetingRecordingSegment_update]([MeetingID]) ON [${flyway:defaultSchema}].[MeetingRecordingSegment] BEFORE UPDATE,
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_MeetingRecordingSegment_update]([MeetingID]) ON [${flyway:defaultSchema}].[MeetingRecordingSegment] AFTER UPDATE,
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_MeetingRecordingSegment_delete]([MeetingID]) ON [${flyway:defaultSchema}].[MeetingRecordingSegment] BEFORE DELETE
WITH (STATE = ON, SCHEMABINDING = ON);
GO
DECLARE @mj_rls_payload NVARCHAR(MAX) = (
    SELECT
        CAST(sp.is_enabled AS NVARCHAR(10)) + N'|' + CAST(sp.is_schema_bound AS NVARCHAR(10)) + N'|' +
        ISNULL((
            SELECT STRING_AGG(CAST(pred.predicate_type_desc COLLATE DATABASE_DEFAULT + N':' + ISNULL(pred.operation_desc COLLATE DATABASE_DEFAULT, N'') + N':' + pred.predicate_definition COLLATE DATABASE_DEFAULT AS NVARCHAR(MAX)), N'|')
                   WITHIN GROUP (ORDER BY pred.predicate_type_desc COLLATE DATABASE_DEFAULT, pred.operation_desc COLLATE DATABASE_DEFAULT, pred.predicate_definition COLLATE DATABASE_DEFAULT)
            FROM sys.security_predicates pred
            WHERE pred.object_id = sp.object_id
        ), N'') + N'|' +
        ISNULL((
            SELECT STRING_AGG(CAST(o.name COLLATE DATABASE_DEFAULT + N'=' + ISNULL(m.definition COLLATE DATABASE_DEFAULT, N'') AS NVARCHAR(MAX)), N'|')
                   WITHIN GROUP (ORDER BY o.name COLLATE DATABASE_DEFAULT)
            FROM sys.objects o
            INNER JOIN sys.sql_modules m ON m.object_id = o.object_id
            WHERE o.schema_id = sp.schema_id
              AND o.name IN (N'fn_rls_MeetingRecordingSegment_read', N'fn_rls_MeetingRecordingSegment_create', N'fn_rls_MeetingRecordingSegment_update', N'fn_rls_MeetingRecordingSegment_delete')
        ), N'')
    FROM sys.security_policies sp
    INNER JOIN sys.schemas sch ON sch.schema_id = sp.schema_id
    WHERE sch.name = N'${flyway:defaultSchema}' AND sp.name = N'sp_rls_MeetingRecordingSegment'
);
DECLARE @mj_rls_digest NVARCHAR(64) = LOWER(CONVERT(VARCHAR(64), HASHBYTES('SHA2_256', ISNULL(@mj_rls_payload, N'')), 2));
IF EXISTS (
    SELECT 1 FROM sys.extended_properties ep
    INNER JOIN sys.tables tbl ON tbl.object_id = ep.major_id
    INNER JOIN sys.schemas sch ON sch.schema_id = tbl.schema_id
    WHERE ep.class = 1 AND ep.minor_id = 0 AND ep.name = N'MJ_RLS_IntegrityDigest'
      AND sch.name = N'${flyway:defaultSchema}' AND tbl.name = N'MeetingRecordingSegment'
)
    EXEC sys.sp_updateextendedproperty @name = N'MJ_RLS_IntegrityDigest', @value = @mj_rls_digest, @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'MeetingRecordingSegment';
ELSE
    EXEC sys.sp_addextendedproperty @name = N'MJ_RLS_IntegrityDigest', @value = @mj_rls_digest, @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'MeetingRecordingSegment';
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IDX_RLS_MeetingRecordingSegment_MeetingID' AND object_id = OBJECT_ID(N'${flyway:defaultSchema}.MeetingRecordingSegment'))
    CREATE NONCLUSTERED INDEX [IDX_RLS_MeetingRecordingSegment_MeetingID] ON [${flyway:defaultSchema}].[MeetingRecordingSegment] ([MeetingID]);
GO
