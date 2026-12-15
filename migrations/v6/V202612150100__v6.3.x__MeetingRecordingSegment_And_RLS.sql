/*
 * Migration: MeetingRecordingSegment Table and Native RLS Support (D4)
 *
 * Adds __mj.MeetingRecordingSegment to support multi-segment pause/resume cloud recording,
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

/* SQL text to sync entity unique keys (3 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('6cfc3a06-fe24-4119-b7c0-5277f16107e3', '32B37498-8C27-4240-A557-C046AF0F91C1', 'UQ_MeetingRecordingSegment_EgressID', 'EgressID', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('cfd00850-065f-42a8-a9c7-1e8720db4e9b', '32B37498-8C27-4240-A557-C046AF0F91C1', 'UQ_MeetingRecordingSegment_MeetingID_SegmentIndex', 'MeetingID,SegmentIndex', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('a7c9eb5f-af9b-42c6-a3bc-8d3681f4e993', '6D1A3AFF-B596-41E3-8B55-3BC3BEAB3887', 'UQ_EntityIndexField_EntityIndexID_EntityFieldID', 'EntityIndexID,EntityFieldID', '([EntityFieldID] IS NOT NULL)');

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
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingRecordingSegment] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Meeting Recording Segments */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingRecordingSegment] TO [cdp_Developer], [cdp_Integration];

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

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingRecordingSegment] TO [cdp_Developer], [cdp_Integration]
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

/* spUpdate Permissions for MJ: Meeting Recording Segments */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingRecordingSegment] TO [cdp_Developer], [cdp_Integration];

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
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingRecordingSegment] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Meeting Recording Segments */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingRecordingSegment] TO [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Metadata Overrides */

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
