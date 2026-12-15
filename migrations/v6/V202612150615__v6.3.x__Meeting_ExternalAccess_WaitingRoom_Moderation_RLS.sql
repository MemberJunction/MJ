/*
 * Migration: External Meeting Access, Waiting Room, Moderation, Provenance & RLS Hardening
 *
 * Adds external-access policies, 10-char collision-safe JoinCodes, scrypt PasscodeHash,
 * ScreenSharePolicy, LockState, and polymorphic provenance (SourceEntityID/SourceRecordID)
 * on Meeting; adds moderation fields (CanShareScreen, PromotedToCoHostAt, BannedAt) and
 * 'Guest' Role on MeetingParticipant; introduces MeetingWaitingRoomEntry for fail-closed
 * pre-JWT waiting room gating and lobby chat; and pairs with declarative RLS filters
 * closing the V202610032200 permission gap across Meeting, MeetingParticipant, and
 * MeetingWaitingRoomEntry.
 */

-- =============================================================================
-- 1. Extend Meeting with external access, moderation policies, and provenance
-- =============================================================================
ALTER TABLE [${flyway:defaultSchema}].[Meeting]
    ADD
        [JoinCode]           NVARCHAR(16) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
        [AccessPolicy]       NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL CONSTRAINT [DF_Meeting_AccessPolicy] DEFAULT N'AuthenticatedOnly',
        [WaitingRoomEnabled] BIT NOT NULL CONSTRAINT [DF_Meeting_WaitingRoomEnabled] DEFAULT 0,
        [PasscodeHash]       NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
        [ScreenSharePolicy]  NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL CONSTRAINT [DF_Meeting_ScreenSharePolicy] DEFAULT N'Everyone',
        [LockState]          NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL CONSTRAINT [DF_Meeting_LockState] DEFAULT N'Unlocked',
        [SourceEntityID]     UNIQUEIDENTIFIER NULL,
        [SourceRecordID]     NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[Meeting]
    ADD CONSTRAINT [CK_Meeting_AccessPolicy]
        CHECK ([AccessPolicy] IN (N'AuthenticatedOnly', N'InvitedOnly', N'Passcode', N'MagicLink', N'Open')),
    CONSTRAINT [CK_Meeting_ScreenSharePolicy]
        CHECK ([ScreenSharePolicy] IN (N'Everyone', N'HostOnly', N'Disabled')),
    CONSTRAINT [CK_Meeting_LockState]
        CHECK ([LockState] IN (N'Unlocked', N'Locked')),
    CONSTRAINT [CK_Meeting_JoinCode_Length]
        CHECK ([JoinCode] IS NULL OR LEN([JoinCode]) >= 6),
    CONSTRAINT [FK_Meeting_SourceEntityID]
        FOREIGN KEY ([SourceEntityID]) REFERENCES [${flyway:defaultSchema}].[Entity]([ID]);
GO

CREATE UNIQUE NONCLUSTERED INDEX [UQ_Meeting_JoinCode]
    ON [${flyway:defaultSchema}].[Meeting]([JoinCode])
    WHERE [JoinCode] IS NOT NULL;
GO

CREATE NONCLUSTERED INDEX [IX_Meeting_SourceEntity_SourceRecord]
    ON [${flyway:defaultSchema}].[Meeting]([SourceEntityID], [SourceRecordID])
    WHERE [SourceEntityID] IS NOT NULL AND [SourceRecordID] IS NOT NULL;
GO

EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Short collision-safe alphanumeric join code used in /meet/:code URLs and passcode-protected guest entry.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'Meeting',
    @level2type = N'COLUMN', @level2name = N'JoinCode';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Access policy governing who can join: AuthenticatedOnly, InvitedOnly, Passcode, MagicLink, or Open.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'Meeting',
    @level2type = N'COLUMN', @level2name = N'AccessPolicy';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'When 1, guests and non-host entrants must wait in MeetingWaitingRoomEntry until explicitly admitted.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'Meeting',
    @level2type = N'COLUMN', @level2name = N'WaitingRoomEnabled';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Salted scrypt hash of optional meeting passcode. Never returned to GraphQL or client callers.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'Meeting',
    @level2type = N'COLUMN', @level2name = N'PasscodeHash';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Policy governing participant screen sharing: Everyone, HostOnly, or Disabled.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'Meeting',
    @level2type = N'COLUMN', @level2name = N'ScreenSharePolicy';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Live room lock state controlled by Host/CoHost: Unlocked or Locked.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'Meeting',
    @level2type = N'COLUMN', @level2name = N'LockState';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Optional FK to Entity identifying the origin domain entity for polymorphic provenance links.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'Meeting',
    @level2type = N'COLUMN', @level2name = N'SourceEntityID';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Optional record primary key within SourceEntityID for polymorphic provenance links.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'Meeting',
    @level2type = N'COLUMN', @level2name = N'SourceRecordID';
GO

-- =============================================================================
-- 2. Extend MeetingParticipant for Guest role, screen-share permission & bans
-- =============================================================================
ALTER TABLE [${flyway:defaultSchema}].[MeetingParticipant]
    ADD
        [CanShareScreen]     BIT NOT NULL CONSTRAINT [DF_MeetingParticipant_CanShareScreen] DEFAULT 1,
        [PromotedToCoHostAt] DATETIMEOFFSET(7) NULL,
        [BannedAt]           DATETIMEOFFSET(7) NULL;
GO

ALTER TABLE [${flyway:defaultSchema}].[MeetingParticipant]
    DROP CONSTRAINT [CK_MeetingParticipant_Role];
GO

ALTER TABLE [${flyway:defaultSchema}].[MeetingParticipant]
    ADD CONSTRAINT [CK_MeetingParticipant_Role]
        CHECK ([Role] IN (N'Host', N'CoHost', N'Attendee', N'Agent', N'Guest'));
GO

ALTER TABLE [${flyway:defaultSchema}].[MeetingParticipant]
    DROP CONSTRAINT [CK_MeetingParticipant_ExactlyOneKind];
GO

ALTER TABLE [${flyway:defaultSchema}].[MeetingParticipant]
    ADD CONSTRAINT [CK_MeetingParticipant_ExactlyOneKind] CHECK (
        (CASE WHEN [UserID] IS NOT NULL THEN 1 ELSE 0 END)
        + (CASE WHEN [AgentID] IS NOT NULL THEN 1 ELSE 0 END)
        + (CASE WHEN [ExternalName] IS NOT NULL OR [ExternalEmail] IS NOT NULL OR [ExternalPhone] IS NOT NULL THEN 1 ELSE 0 END)
        = 1
    );
GO

EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Whether this participant is permitted to publish screen-share tracks.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingParticipant',
    @level2type = N'COLUMN', @level2name = N'CanShareScreen';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Timestamp when the participant was promoted to CoHost by the meeting Host.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingParticipant',
    @level2type = N'COLUMN', @level2name = N'PromotedToCoHostAt';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Timestamp when the participant was removed and banned from rejoining this meeting.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingParticipant',
    @level2type = N'COLUMN', @level2name = N'BannedAt';
GO

-- =============================================================================
-- 3. Create MeetingWaitingRoomEntry for pre-JWT external & gated admission
-- =============================================================================
CREATE TABLE [${flyway:defaultSchema}].[MeetingWaitingRoomEntry] (
    [ID]                   UNIQUEIDENTIFIER NOT NULL CONSTRAINT [PK_MeetingWaitingRoomEntry] PRIMARY KEY DEFAULT NEWSEQUENTIALID(),
    [MeetingID]            UNIQUEIDENTIFIER NOT NULL,
    [MeetingParticipantID] UNIQUEIDENTIFIER NULL,
    [GuestDisplayName]     NVARCHAR(200) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [GuestEmail]           NVARCHAR(320) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [SessionNonceHash]     NVARCHAR(128) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Status]               NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL CONSTRAINT [DF_MeetingWaitingRoomEntry_Status] DEFAULT N'Waiting',
    [LobbyMessagesJSON]    NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [RequestedAt]          DATETIMEOFFSET(7) NOT NULL CONSTRAINT [DF_MeetingWaitingRoomEntry_RequestedAt] DEFAULT GETUTCDATE(),
    [DecidedAt]            DATETIMEOFFSET(7) NULL,
    [DecidedByUserID]      UNIQUEIDENTIFIER NULL,
    [DecisionNote]         NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [__mj_CreatedAt]       DATETIMEOFFSET(7) NOT NULL CONSTRAINT [DF_MeetingWaitingRoomEntry_CreatedAt] DEFAULT GETUTCDATE(),
    [__mj_UpdatedAt]       DATETIMEOFFSET(7) NOT NULL CONSTRAINT [DF_MeetingWaitingRoomEntry_UpdatedAt] DEFAULT GETUTCDATE(),
    CONSTRAINT [FK_MeetingWaitingRoomEntry_MeetingID]
        FOREIGN KEY ([MeetingID]) REFERENCES [${flyway:defaultSchema}].[Meeting]([ID]) ON DELETE CASCADE,
    CONSTRAINT [FK_MeetingWaitingRoomEntry_MeetingParticipantID]
        FOREIGN KEY ([MeetingParticipantID]) REFERENCES [${flyway:defaultSchema}].[MeetingParticipant]([ID]),
    CONSTRAINT [FK_MeetingWaitingRoomEntry_DecidedByUserID]
        FOREIGN KEY ([DecidedByUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [CK_MeetingWaitingRoomEntry_Status]
        CHECK ([Status] IN (N'Waiting', N'Admitted', N'Denied', N'Left'))
);
GO

CREATE NONCLUSTERED INDEX [IX_MeetingWaitingRoomEntry_MeetingID_Status]
    ON [${flyway:defaultSchema}].[MeetingWaitingRoomEntry]([MeetingID], [Status], [RequestedAt]);
GO

CREATE NONCLUSTERED INDEX [IX_MeetingWaitingRoomEntry_MeetingParticipantID]
    ON [${flyway:defaultSchema}].[MeetingWaitingRoomEntry]([MeetingParticipantID])
    WHERE [MeetingParticipantID] IS NOT NULL;
GO

EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Pre-admission Waiting Room queue entries holding guest metadata, lobby chat, and admission status prior to LiveKit JWT issuance.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingWaitingRoomEntry';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'FK to the Meeting this guest is requesting admission to.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingWaitingRoomEntry',
    @level2type = N'COLUMN', @level2name = N'MeetingID';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Optional FK to the MeetingParticipant row linked upon admission or denial.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingWaitingRoomEntry',
    @level2type = N'COLUMN', @level2name = N'MeetingParticipantID';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Self-entered or invited display name shown to the Host in the Waiting Room.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingWaitingRoomEntry',
    @level2type = N'COLUMN', @level2name = N'GuestDisplayName';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Optional email address provided by the guest during waiting room entry.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingWaitingRoomEntry',
    @level2type = N'COLUMN', @level2name = N'GuestEmail';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'SHA-256 hash of the guest session nonce used to bind polling and lobby chat to the requesting browser session.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingWaitingRoomEntry',
    @level2type = N'COLUMN', @level2name = N'SessionNonceHash';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Admission state: Waiting, Admitted, Denied, or Left.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingWaitingRoomEntry',
    @level2type = N'COLUMN', @level2name = N'Status';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'JSON array of pre-admission lobby messages exchanged between Host and Waiting guest.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingWaitingRoomEntry',
    @level2type = N'COLUMN', @level2name = N'LobbyMessagesJSON';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'UTC timestamp when the guest requested waiting room admission.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingWaitingRoomEntry',
    @level2type = N'COLUMN', @level2name = N'RequestedAt';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'UTC timestamp when the Host/CoHost admitted or denied this waiting room entry.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingWaitingRoomEntry',
    @level2type = N'COLUMN', @level2name = N'DecidedAt';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'FK to User who admitted or denied this waiting room entry.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingWaitingRoomEntry',
    @level2type = N'COLUMN', @level2name = N'DecidedByUserID';
EXEC sys.sp_addextendedproperty
    @name = N'MS_Description', @value = N'Optional host message attached when denying or admitting the waiting room guest.',
    @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}',
    @level1type = N'TABLE',  @level1name = N'MeetingWaitingRoomEntry',
    @level2type = N'COLUMN', @level2name = N'DecisionNote';
GO





















































-- GENERATED BY MemberJunction CodeGen — DO NOT EDIT BY HAND

/* SQL generated to create new entity MJ: Meeting Waiting Room Entries */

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
         '282a8d90-f751-4a9b-9713-62fb04d454f9',
         'MJ: Meeting Waiting Room Entries',
         'Meeting Waiting Room Entries',
         'Pre-admission Waiting Room queue entries holding guest metadata, lobby chat, and admission status prior to LiveKit JWT issuance.',
         NULL,
         'MeetingWaitingRoomEntry',
         'vwMeetingWaitingRoomEntries',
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

/* SQL generated to add entity MJ: Meeting Waiting Room Entries to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '282a8d90-f751-4a9b-9713-62fb04d454f9', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add new permission for entity MJ: Meeting Waiting Room Entries for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('282a8d90-f751-4a9b-9713-62fb04d454f9' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('282a8d90-f751-4a9b-9713-62fb04d454f9' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Meeting Waiting Room Entries for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('282a8d90-f751-4a9b-9713-62fb04d454f9' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('282a8d90-f751-4a9b-9713-62fb04d454f9' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add new permission for entity MJ: Meeting Waiting Room Entries for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('282a8d90-f751-4a9b-9713-62fb04d454f9' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('282a8d90-f751-4a9b-9713-62fb04d454f9' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = 'AB026D2B-4EDD-4232-835E-76BACB2FD3A1' OR ([EntityID] = 'DB511323-5673-45F9-A47F-5A4604FB19B0' AND [Name] = 'CanShareScreen'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('AB026D2B-4EDD-4232-835E-76BACB2FD3A1', 'DB511323-5673-45F9-A47F-5A4604FB19B0', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DB511323-5673-45F9-A47F-5A4604FB19B0'), 'CanShareScreen', 'Can Share Screen', 'Whether this participant is permitted to publish screen-share tracks.', 'bit', 1, 1, 0, 0, '((1))', 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = '9AAAF63A-EF39-4FAF-8A67-06EEFE5CDA30' OR ([EntityID] = 'DB511323-5673-45F9-A47F-5A4604FB19B0' AND [Name] = 'PromotedToCoHostAt'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('9AAAF63A-EF39-4FAF-8A67-06EEFE5CDA30', 'DB511323-5673-45F9-A47F-5A4604FB19B0', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DB511323-5673-45F9-A47F-5A4604FB19B0'), 'PromotedToCoHostAt', 'Promoted To Co Host At', 'Timestamp when the participant was promoted to CoHost by the meeting Host.', 'datetimeoffset', 10, 34, 7, 1, NULL, 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = 'CF8E349B-6AD8-4048-B4BB-8967CB19918F' OR ([EntityID] = 'DB511323-5673-45F9-A47F-5A4604FB19B0' AND [Name] = 'BannedAt'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('CF8E349B-6AD8-4048-B4BB-8967CB19918F', 'DB511323-5673-45F9-A47F-5A4604FB19B0', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'DB511323-5673-45F9-A47F-5A4604FB19B0'), 'BannedAt', 'Banned At', 'Timestamp when the participant was removed and banned from rejoining this meeting.', 'datetimeoffset', 10, 34, 7, 1, NULL, 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = '2CE6B577-4E9F-4F79-ACCF-6A1A8B0EC60D' OR ([EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND [Name] = 'ID'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('2CE6B577-4E9F-4F79-ACCF-6A1A8B0EC60D', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, 0, '(newsequentialid())', 0, 0, 0, 0, NULL, NULL, 0, 0, 0, 0, 1, 1, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = '16579553-686B-416C-BE68-0C5963DEECFE' OR ([EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND [Name] = 'MeetingID'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('16579553-686B-416C-BE68-0C5963DEECFE', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'MeetingID', 'Meeting ID', 'FK to the Meeting this guest is requesting admission to.', 'uniqueidentifier', 16, 0, 0, 0, NULL, 0, 1, 0, 0, 'D2A67D87-F495-43E3-A91B-5A46E5553C31', 'ID', 0, 0, 1, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = 'A5040A20-2708-4E3C-ADA7-3461B818EFD2' OR ([EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND [Name] = 'MeetingParticipantID'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('A5040A20-2708-4E3C-ADA7-3461B818EFD2', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'MeetingParticipantID', 'Meeting Participant ID', 'Optional FK to the MeetingParticipant row linked upon admission or denial.', 'uniqueidentifier', 16, 0, 0, 1, NULL, 0, 1, 0, 0, 'DB511323-5673-45F9-A47F-5A4604FB19B0', 'ID', 0, 0, 1, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = 'F3232748-2155-405B-91D5-F02D32F41FD2' OR ([EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND [Name] = 'GuestDisplayName'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('F3232748-2155-405B-91D5-F02D32F41FD2', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'GuestDisplayName', 'Guest Display Name', 'Self-entered or invited display name shown to the Host in the Waiting Room.', 'nvarchar', 400, 0, 0, 0, NULL, 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 1, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = '38906863-6D78-46ED-919E-9A20B17E0C9E' OR ([EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND [Name] = 'GuestEmail'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('38906863-6D78-46ED-919E-9A20B17E0C9E', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'GuestEmail', 'Guest Email', 'Optional email address provided by the guest during waiting room entry.', 'nvarchar', 640, 0, 0, 1, NULL, 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 1, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = 'C3282067-EAE3-40CF-8D22-1742A739DDA1' OR ([EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND [Name] = 'SessionNonceHash'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('C3282067-EAE3-40CF-8D22-1742A739DDA1', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'SessionNonceHash', 'Session Nonce Hash', 'SHA-256 hash of the guest session nonce used to bind polling and lobby chat to the requesting browser session.', 'nvarchar', 256, 0, 0, 0, NULL, 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = '61D193B7-8314-4EFF-A158-D5B5CA0BC8E6' OR ([EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND [Name] = 'Status'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('61D193B7-8314-4EFF-A158-D5B5CA0BC8E6', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'Status', 'Status', 'Admission state: Waiting, Admitted, Denied, or Left.', 'nvarchar', 40, 0, 0, 0, '(N''Waiting'')', 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = 'DD0C5799-7773-47F8-9CE7-5AA4C6397A4F' OR ([EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND [Name] = 'LobbyMessagesJSON'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('DD0C5799-7773-47F8-9CE7-5AA4C6397A4F', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'LobbyMessagesJSON', 'Lobby Messages JSON', 'JSON array of pre-admission lobby messages exchanged between Host and Waiting guest.', 'nvarchar', -1, 0, 0, 1, NULL, 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = 'B208F7A9-FA00-4AB0-95B0-6E8824F31B6D' OR ([EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND [Name] = 'RequestedAt'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('B208F7A9-FA00-4AB0-95B0-6E8824F31B6D', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'RequestedAt', 'Requested At', 'UTC timestamp when the guest requested waiting room admission.', 'datetimeoffset', 10, 34, 7, 0, '(getutcdate())', 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = '96D9739D-C687-4DB3-8FD9-61FBB66704FD' OR ([EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND [Name] = 'DecidedAt'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('96D9739D-C687-4DB3-8FD9-61FBB66704FD', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'DecidedAt', 'Decided At', 'UTC timestamp when the Host/CoHost admitted or denied this waiting room entry.', 'datetimeoffset', 10, 34, 7, 1, NULL, 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = '69482ED0-B3C3-4655-B813-99D9F07CAF11' OR ([EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND [Name] = 'DecidedByUserID'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('69482ED0-B3C3-4655-B813-99D9F07CAF11', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'DecidedByUserID', 'Decided By User ID', 'FK to User who admitted or denied this waiting room entry.', 'uniqueidentifier', 16, 0, 0, 1, NULL, 0, 1, 0, 0, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', 0, 0, 1, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = 'D4BCE382-D1D6-4A39-8F44-EC21180CC88E' OR ([EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND [Name] = 'DecisionNote'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('D4BCE382-D1D6-4A39-8F44-EC21180CC88E', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'DecisionNote', 'Decision Note', 'Optional host message attached when denying or admitting the waiting room guest.', 'nvarchar', 1000, 0, 0, 1, NULL, 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = 'ED0C6206-A85F-48FF-AA4E-8B1CC64A3D78' OR ([EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND [Name] = '__mj_CreatedAt'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('ED0C6206-A85F-48FF-AA4E-8B1CC64A3D78', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, 0, '(getutcdate())', 0, 0, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = 'C7E4E5A9-5896-4898-BFFD-3E9DE1C3C6E3' OR ([EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND [Name] = '__mj_UpdatedAt'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('C7E4E5A9-5896-4898-BFFD-3E9DE1C3C6E3', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, 0, '(getutcdate())', 0, 0, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = 'EFBE3905-ACA6-465A-84EB-0078527D790B' OR ([EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND [Name] = 'JoinCode'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('EFBE3905-ACA6-465A-84EB-0078527D790B', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'), 'JoinCode', 'Join Code', 'Short collision-safe alphanumeric join code used in /meet/:code URLs and passcode-protected guest entry.', 'nvarchar', 32, 0, 0, 1, NULL, 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = 'DE440D19-8776-4C64-82C7-B3F0C6978D44' OR ([EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND [Name] = 'AccessPolicy'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('DE440D19-8776-4C64-82C7-B3F0C6978D44', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'), 'AccessPolicy', 'Access Policy', 'Access policy governing who can join: AuthenticatedOnly, InvitedOnly, Passcode, MagicLink, or Open.', 'nvarchar', 60, 0, 0, 0, '(N''AuthenticatedOnly'')', 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = '62D79050-99AF-4D62-9377-3F162DB57AAE' OR ([EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND [Name] = 'WaitingRoomEnabled'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('62D79050-99AF-4D62-9377-3F162DB57AAE', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'), 'WaitingRoomEnabled', 'Waiting Room Enabled', 'When 1, guests and non-host entrants must wait in MeetingWaitingRoomEntry until explicitly admitted.', 'bit', 1, 1, 0, 0, '((0))', 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = '9AAD24D4-D1D9-4F83-A539-96408F9F02FA' OR ([EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND [Name] = 'PasscodeHash'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('9AAD24D4-D1D9-4F83-A539-96408F9F02FA', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'), 'PasscodeHash', 'Passcode Hash', 'Salted scrypt hash of optional meeting passcode. Never returned to GraphQL or client callers.', 'nvarchar', 510, 0, 0, 1, NULL, 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = 'E3BA9AD8-FD06-4F8D-AACE-4E80E7494415' OR ([EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND [Name] = 'ScreenSharePolicy'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('E3BA9AD8-FD06-4F8D-AACE-4E80E7494415', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'), 'ScreenSharePolicy', 'Screen Share Policy', 'Policy governing participant screen sharing: Everyone, HostOnly, or Disabled.', 'nvarchar', 40, 0, 0, 0, '(N''Everyone'')', 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = 'FC4B5DBB-45B3-4695-86AC-5167878315B0' OR ([EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND [Name] = 'LockState'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('FC4B5DBB-45B3-4695-86AC-5167878315B0', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'), 'LockState', 'Lock State', 'Live room lock state controlled by Host/CoHost: Unlocked or Locked.', 'nvarchar', 40, 0, 0, 0, '(N''Unlocked'')', 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = '88296397-3EA9-4896-B467-10C7AC786A52' OR ([EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND [Name] = 'SourceEntityID'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('88296397-3EA9-4896-B467-10C7AC786A52', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'), 'SourceEntityID', 'Source Entity ID', 'Optional FK to Entity identifying the origin domain entity for polymorphic provenance links.', 'uniqueidentifier', 16, 0, 0, 1, NULL, 0, 1, 0, 0, 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', 0, 0, 1, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO
IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [ID] = '0787A5BE-70CF-4261-B187-AC7C14B30D9C' OR ([EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND [Name] = 'SourceRecordID'))
BEGIN
    INSERT INTO [${flyway:defaultSchema}].[EntityField]
    ([ID], [EntityID], [Sequence], [Name], [DisplayName], [Description], [Type], [Length], [Precision], [Scale], [AllowsNull], [DefaultValue], [AutoIncrement], [AllowUpdateAPI], [IsVirtual], [IsComputed], [RelatedEntityID], [RelatedEntityFieldName], [IsNameField], [IncludeInUserSearchAPI], [IncludeRelatedEntityNameFieldInBaseView], [DefaultInView], [IsPrimaryKey], [IsUnique], [RelatedEntityDisplayType], [__mj_CreatedAt], [__mj_UpdatedAt])
    VALUES
    ('0787A5BE-70CF-4261-B187-AC7C14B30D9C', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'), 'SourceRecordID', 'Source Record ID', 'Optional record primary key within SourceEntityID for polymorphic provenance links.', 'nvarchar', 1000, 0, 0, 1, NULL, 0, 1, 0, 0, NULL, NULL, 0, 0, 0, 0, 0, 0, 'Search', GETUTCDATE(), GETUTCDATE());
END
GO

/* SQL text to sync entity unique keys (1 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('524c5107-cc0e-4df8-95e7-5ee8a51f4afc', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', 'UQ_Meeting_JoinCode', 'JoinCode', '([JoinCode] IS NOT NULL)');

/* SQL text to sync entity indexes (6 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'f2a15a80-b85d-4549-b540-2ccd952af71d', '282A8D90-F751-4A9B-9713-62FB04D454F9', 'IX_MeetingWaitingRoomEntry_MeetingID_Status', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND existing.[Name] = 'IX_MeetingWaitingRoomEntry_MeetingID_Status');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3138a8c8-4665-461a-aa02-c537414bfd39', ei.[ID], '16579553-686B-416C-BE68-0C5963DEECFE', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND ei.[Name] = 'IX_MeetingWaitingRoomEntry_MeetingID_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9079c33b-342a-4bee-bad9-e098713fb9f6', ei.[ID], '61D193B7-8314-4EFF-A158-D5B5CA0BC8E6', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND ei.[Name] = 'IX_MeetingWaitingRoomEntry_MeetingID_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6477bd17-c6b7-49cf-ba96-61e6f1897c90', ei.[ID], 'B208F7A9-FA00-4AB0-95B0-6E8824F31B6D', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND ei.[Name] = 'IX_MeetingWaitingRoomEntry_MeetingID_Status' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '33430de8-175e-414d-bc6a-b6a7cd680805', '282A8D90-F751-4A9B-9713-62FB04D454F9', 'IX_MeetingWaitingRoomEntry_MeetingParticipantID', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([MeetingParticipantID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND existing.[Name] = 'IX_MeetingWaitingRoomEntry_MeetingParticipantID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2788a23b-efdc-4572-bcd4-d2e4fdd80a19', ei.[ID], 'A5040A20-2708-4E3C-ADA7-3461B818EFD2', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND ei.[Name] = 'IX_MeetingWaitingRoomEntry_MeetingParticipantID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '846a9dfe-2225-4869-81ce-ddc33f2f9818', '282A8D90-F751-4A9B-9713-62FB04D454F9', 'PK_MeetingWaitingRoomEntry', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND existing.[Name] = 'PK_MeetingWaitingRoomEntry');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8df757a9-af31-4419-9b6f-ec101c53e7c9', ei.[ID], '2CE6B577-4E9F-4F79-ACCF-6A1A8B0EC60D', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND ei.[Name] = 'PK_MeetingWaitingRoomEntry' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '5470403d-f34b-459e-9bd6-53de5399fa56', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', 'IX_Meeting_SourceEntity_SourceRecord', 'BTree', 'NONCLUSTERED', 0, 0, 0, '([SourceEntityID] IS NOT NULL AND [SourceRecordID] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND existing.[Name] = 'IX_Meeting_SourceEntity_SourceRecord');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '62c32605-3788-4965-b82a-0fd40a4ae24e', ei.[ID], '88296397-3EA9-4896-B467-10C7AC786A52', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND ei.[Name] = 'IX_Meeting_SourceEntity_SourceRecord' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9cd8281f-eff1-486f-b02c-d61e8497a3f5', ei.[ID], '0787A5BE-70CF-4261-B187-AC7C14B30D9C', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND ei.[Name] = 'IX_Meeting_SourceEntity_SourceRecord' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '58228d02-ccae-482f-bbb0-7a4720a6a35d', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', 'UQ_Meeting_JoinCode', 'BTree', 'NONCLUSTERED', 1, 0, 0, '([JoinCode] IS NOT NULL)', 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND existing.[Name] = 'UQ_Meeting_JoinCode');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '9dd51d6a-fa22-49d6-9393-60d4332ba9a4', ei.[ID], 'EFBE3905-ACA6-465A-84EB-0078527D790B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND ei.[Name] = 'UQ_Meeting_JoinCode' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

/* SQL text to sync 5 entity field value row(s) for entity field ID DE440D19-8776-4C64-82C7-B3F0C6978D44 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('0e158632-f184-4d95-93a4-d010fed198b6', 'DE440D19-8776-4C64-82C7-B3F0C6978D44', 1, 'AuthenticatedOnly', 'AuthenticatedOnly', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4fca1300-cf3a-4398-ac5b-ef9b14d34303', 'DE440D19-8776-4C64-82C7-B3F0C6978D44', 2, 'InvitedOnly', 'InvitedOnly', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('bc5f7216-f82b-4933-a49c-373626de1fa5', 'DE440D19-8776-4C64-82C7-B3F0C6978D44', 3, 'MagicLink', 'MagicLink', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('eec22f35-f818-4fce-a20d-76f05797b3d0', 'DE440D19-8776-4C64-82C7-B3F0C6978D44', 4, 'Open', 'Open', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('a10b7102-2137-4ed3-82e5-af984f3a42c6', 'DE440D19-8776-4C64-82C7-B3F0C6978D44', 5, 'Passcode', 'Passcode', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID DE440D19-8776-4C64-82C7-B3F0C6978D44 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='DE440D19-8776-4C64-82C7-B3F0C6978D44';

/* SQL text to sync 3 entity field value row(s) for entity field ID E3BA9AD8-FD06-4F8D-AACE-4E80E7494415 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('cb023348-bc32-4439-a192-a933cc2bba50', 'E3BA9AD8-FD06-4F8D-AACE-4E80E7494415', 1, 'Disabled', 'Disabled', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('236b6fa8-3967-4e5b-b80c-68907aa8dc80', 'E3BA9AD8-FD06-4F8D-AACE-4E80E7494415', 2, 'Everyone', 'Everyone', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('098647bd-0f50-433b-8462-54e5e9daf46e', 'E3BA9AD8-FD06-4F8D-AACE-4E80E7494415', 3, 'HostOnly', 'HostOnly', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID E3BA9AD8-FD06-4F8D-AACE-4E80E7494415 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='E3BA9AD8-FD06-4F8D-AACE-4E80E7494415';

/* SQL text to sync 2 entity field value row(s) for entity field ID FC4B5DBB-45B3-4695-86AC-5167878315B0 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('76badb79-cac7-4c96-962a-8cd737bf872f', 'FC4B5DBB-45B3-4695-86AC-5167878315B0', 1, 'Locked', 'Locked', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('5eea0dc5-735a-47ca-ad7a-7e21fc4377b1', 'FC4B5DBB-45B3-4695-86AC-5167878315B0', 2, 'Unlocked', 'Unlocked', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID FC4B5DBB-45B3-4695-86AC-5167878315B0 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='FC4B5DBB-45B3-4695-86AC-5167878315B0';

/* SQL text to sync 2 entity field value row(s) for entity field ID 1627E4DF-796A-4E73-BA99-FC9FBE9F1981 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('b26f3fc3-360a-4f48-8ee1-9a88688d9e35', '1627E4DF-796A-4E73-BA99-FC9FBE9F1981', 4, 'Guest', 'Guest', 'Check', GETUTCDATE(), GETUTCDATE());
UPDATE [${flyway:defaultSchema}].[EntityFieldValue] SET Sequence=5 WHERE ID='CD8F2B13-5CA1-4606-9780-3D440814E6ED';

/* SQL text to sync 4 entity field value row(s) for entity field ID 61D193B7-8314-4EFF-A158-D5B5CA0BC8E6 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4ed7b12f-0d81-47aa-8742-1f13200fad05', '61D193B7-8314-4EFF-A158-D5B5CA0BC8E6', 1, 'Admitted', 'Admitted', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('35e6f532-7176-4994-a68b-d92362132751', '61D193B7-8314-4EFF-A158-D5B5CA0BC8E6', 2, 'Denied', 'Denied', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('1b73e62e-27a7-413b-affb-255592730bd8', '61D193B7-8314-4EFF-A158-D5B5CA0BC8E6', 3, 'Left', 'Left', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('bb041d9f-8eeb-4027-ab7d-481a754cc0df', '61D193B7-8314-4EFF-A158-D5B5CA0BC8E6', 4, 'Waiting', 'Waiting', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 61D193B7-8314-4EFF-A158-D5B5CA0BC8E6 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='61D193B7-8314-4EFF-A158-D5B5CA0BC8E6';

/* Deterministic search-flag hygiene — seed name fields */

         UPDATE [${flyway:defaultSchema}].[EntityField]
         SET [IncludeInUserSearchAPI] = 1,
             [UserSearchPredicateAPI] = 'BeginsWith'
         WHERE [ID] IN (
            SELECT ranked.[ID] FROM (
               SELECT f.[ID],
                      ROW_NUMBER() OVER (
                         PARTITION BY f.[EntityID]
                         ORDER BY f.[Sequence], f.[Name]
                      ) AS rn
               FROM [${flyway:defaultSchema}].[EntityField] f
               INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = f.[EntityID]
               WHERE LOWER(f.[Name]) IN ('name','title','firstname','lastname','middlename','displayname','fullname','label')
                 AND f.[AutoUpdateIncludeInUserSearchAPI] = 1
                 AND f.[IncludeInUserSearchAPI] = 0
                 AND ISNULL(f.[IsPrimaryKey], 0) = 0
                 AND ISNULL(f.[IsVirtual], 0) = 0
                 AND LOWER(f.[Type]) IN ('nvarchar','varchar','char','nchar')
                 AND ISNULL(f.[Length], 0) <> -1
                 AND e.[VirtualEntity] = 0
                 AND e.[AllowUserSearchAPI] = 1
                 AND ISNULL(e.[FullTextSearchEnabled], 0) = 0
                 AND NOT ((e.[Name] = 'Logs' OR e.[Name] LIKE '% Logs') OR (e.[Name] = 'Log' OR e.[Name] LIKE '% Log') OR (e.[Name] = 'Runs' OR e.[Name] LIKE '% Runs') OR (e.[Name] = 'Run' OR e.[Name] LIKE '% Run') OR (e.[Name] = 'Run History' OR e.[Name] LIKE '% Run History') OR (e.[Name] = 'Run Steps' OR e.[Name] LIKE '% Run Steps') OR (e.[Name] = 'Run Messages' OR e.[Name] LIKE '% Run Messages') OR (e.[Name] = 'Execution Logs' OR e.[Name] LIKE '% Execution Logs') OR (e.[Name] = 'Details' OR e.[Name] LIKE '% Details') OR (e.[Name] = 'Detail' OR e.[Name] LIKE '% Detail') OR (e.[Name] = 'Lines' OR e.[Name] LIKE '% Lines') OR (e.[Name] = 'Line' OR e.[Name] LIKE '% Line') OR (e.[Name] = 'Items' OR e.[Name] LIKE '% Items') OR (e.[Name] = 'Item' OR e.[Name] LIKE '% Item') OR (e.[Name] = 'Steps' OR e.[Name] LIKE '% Steps') OR (e.[Name] = 'Step' OR e.[Name] LIKE '% Step') OR (e.[Name] = 'Params' OR e.[Name] LIKE '% Params') OR (e.[Name] = 'Param' OR e.[Name] LIKE '% Param') OR (e.[Name] = 'Mappings' OR e.[Name] LIKE '% Mappings') OR (e.[Name] = 'Mapping' OR e.[Name] LIKE '% Mapping') OR (e.[Name] = 'Audit' OR e.[Name] LIKE 'Audit %' OR e.[Name] LIKE '% Audit' OR e.[Name] LIKE '% Audit %') OR (e.[Name] = 'Record Change' OR e.[Name] LIKE 'Record Change %' OR e.[Name] LIKE '% Record Change' OR e.[Name] LIKE '% Record Change %'))
                 AND e.[SchemaName] NOT IN ('sys','staging')
                 AND NOT EXISTS (
               SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] f2
               WHERE f2.[EntityID] = e.[ID]
                 AND f2.[IncludeInUserSearchAPI] = 1
            )
            ) ranked
            WHERE ranked.rn <= 3
         );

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


/* Create Entity Relationship: MJ: Meeting Participants -> MJ: Meeting Waiting Room Entries (One To Many via MeetingParticipantID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '2de43a40-c129-42e5-8c21-598fb7e736f1' OR ([EntityID] = 'DB511323-5673-45F9-A47F-5A4604FB19B0' AND [RelatedEntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND [RelatedEntityJoinField] = 'MeetingParticipantID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('2de43a40-c129-42e5-8c21-598fb7e736f1', 'DB511323-5673-45F9-A47F-5A4604FB19B0', '282A8D90-F751-4A9B-9713-62FB04D454F9', 'MeetingParticipantID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Meetings -> MJ: Meeting Waiting Room Entries (One To Many via MeetingID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '8249c9c1-fca2-4be4-a9a3-8c7822bc362f' OR ([EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND [RelatedEntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND [RelatedEntityJoinField] = 'MeetingID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('8249c9c1-fca2-4be4-a9a3-8c7822bc362f', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', '282A8D90-F751-4A9B-9713-62FB04D454F9', 'MeetingID', 'One To Many', 1, 1, 3, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Entities -> MJ: Meetings (One To Many via SourceEntityID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '1775ff84-7c59-463e-bf0b-67150769cac7' OR ([EntityID] = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND [RelatedEntityJoinField] = 'SourceEntityID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('1775ff84-7c59-463e-bf0b-67150769cac7', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', 'SourceEntityID', 'One To Many', 1, 1, 126, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: Meeting Waiting Room Entries (One To Many via DecidedByUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '69bab7d0-354d-40f7-90d7-dfd14eb00548' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND [RelatedEntityJoinField] = 'DecidedByUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('69bab7d0-354d-40f7-90d7-dfd14eb00548', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '282A8D90-F751-4A9B-9713-62FB04D454F9', 'DecidedByUserID', 'One To Many', 1, 1, 170, GETUTCDATE(), GETUTCDATE())
   END;

GO
/* Index for Foreign Keys for MeetingParticipant */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Participants
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key MeetingID in table MeetingParticipant
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MeetingParticipant_MeetingID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingParticipant]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingParticipant]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_MeetingParticipant_MeetingID ON [${flyway:defaultSchema}].[MeetingParticipant] ([MeetingID]);

-- Index for foreign key UserID in table MeetingParticipant
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MeetingParticipant_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingParticipant]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingParticipant]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_MeetingParticipant_UserID ON [${flyway:defaultSchema}].[MeetingParticipant] ([UserID]);

-- Index for foreign key AgentID in table MeetingParticipant
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MeetingParticipant_AgentID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingParticipant]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingParticipant]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AgentID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_MeetingParticipant_AgentID ON [${flyway:defaultSchema}].[MeetingParticipant] ([AgentID]);

/* Base View SQL for MJ: Meeting Participants */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Participants
-- Item: vwMeetingParticipants
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Meeting Participants
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  MeetingParticipant
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwMeetingParticipants]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwMeetingParticipants];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwMeetingParticipants]
AS
SELECT
    m.*,
    MJMeeting_MeetingID.[Title] AS [Meeting],
    MJUser_UserID.[Name] AS [User],
    MJAIAgent_AgentID.[Name] AS [Agent]
FROM
    [${flyway:defaultSchema}].[MeetingParticipant] AS m
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Meeting] AS MJMeeting_MeetingID
  ON
    [m].[MeetingID] = MJMeeting_MeetingID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [m].[UserID] = MJUser_UserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AIAgent] AS MJAIAgent_AgentID
  ON
    [m].[AgentID] = MJAIAgent_AgentID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMeetingParticipants] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMeetingParticipants] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMeetingParticipants] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwMeetingParticipants] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Meeting Participants */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Participants
-- Item: Permissions for vwMeetingParticipants
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwMeetingParticipants] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMeetingParticipants] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMeetingParticipants] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwMeetingParticipants] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Meeting Participants */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Participants
-- Item: spCreateMeetingParticipant
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR MeetingParticipant
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateMeetingParticipant]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateMeetingParticipant];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateMeetingParticipant]
    @ID uniqueidentifier = NULL,
    @MeetingID uniqueidentifier,
    @UserID_Clear bit = 0,
    @UserID uniqueidentifier = NULL,
    @AgentID_Clear bit = 0,
    @AgentID uniqueidentifier = NULL,
    @ExternalName_Clear bit = 0,
    @ExternalName nvarchar(255) = NULL,
    @ExternalEmail_Clear bit = 0,
    @ExternalEmail nvarchar(255) = NULL,
    @ExternalPhone_Clear bit = 0,
    @ExternalPhone nvarchar(20) = NULL,
    @Role nvarchar(20) = NULL,
    @InviteStatus nvarchar(20) = NULL,
    @JoinedAt_Clear bit = 0,
    @JoinedAt datetimeoffset = NULL,
    @LeftAt_Clear bit = 0,
    @LeftAt datetimeoffset = NULL,
    @CanShareScreen bit = NULL,
    @PromotedToCoHostAt_Clear bit = 0,
    @PromotedToCoHostAt datetimeoffset = NULL,
    @BannedAt_Clear bit = 0,
    @BannedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[MeetingParticipant]
            (
                [ID],
                [MeetingID],
                [UserID],
                [AgentID],
                [ExternalName],
                [ExternalEmail],
                [ExternalPhone],
                [Role],
                [InviteStatus],
                [JoinedAt],
                [LeftAt],
                [CanShareScreen],
                [PromotedToCoHostAt],
                [BannedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @MeetingID,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END,
                CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, NULL) END,
                CASE WHEN @ExternalName_Clear = 1 THEN NULL ELSE ISNULL(@ExternalName, NULL) END,
                CASE WHEN @ExternalEmail_Clear = 1 THEN NULL ELSE ISNULL(@ExternalEmail, NULL) END,
                CASE WHEN @ExternalPhone_Clear = 1 THEN NULL ELSE ISNULL(@ExternalPhone, NULL) END,
                ISNULL(@Role, 'Attendee'),
                ISNULL(@InviteStatus, 'Invited'),
                CASE WHEN @JoinedAt_Clear = 1 THEN NULL ELSE ISNULL(@JoinedAt, NULL) END,
                CASE WHEN @LeftAt_Clear = 1 THEN NULL ELSE ISNULL(@LeftAt, NULL) END,
                ISNULL(@CanShareScreen, 1),
                CASE WHEN @PromotedToCoHostAt_Clear = 1 THEN NULL ELSE ISNULL(@PromotedToCoHostAt, NULL) END,
                CASE WHEN @BannedAt_Clear = 1 THEN NULL ELSE ISNULL(@BannedAt, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[MeetingParticipant]
            (
                [MeetingID],
                [UserID],
                [AgentID],
                [ExternalName],
                [ExternalEmail],
                [ExternalPhone],
                [Role],
                [InviteStatus],
                [JoinedAt],
                [LeftAt],
                [CanShareScreen],
                [PromotedToCoHostAt],
                [BannedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @MeetingID,
                CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, NULL) END,
                CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, NULL) END,
                CASE WHEN @ExternalName_Clear = 1 THEN NULL ELSE ISNULL(@ExternalName, NULL) END,
                CASE WHEN @ExternalEmail_Clear = 1 THEN NULL ELSE ISNULL(@ExternalEmail, NULL) END,
                CASE WHEN @ExternalPhone_Clear = 1 THEN NULL ELSE ISNULL(@ExternalPhone, NULL) END,
                ISNULL(@Role, 'Attendee'),
                ISNULL(@InviteStatus, 'Invited'),
                CASE WHEN @JoinedAt_Clear = 1 THEN NULL ELSE ISNULL(@JoinedAt, NULL) END,
                CASE WHEN @LeftAt_Clear = 1 THEN NULL ELSE ISNULL(@LeftAt, NULL) END,
                ISNULL(@CanShareScreen, 1),
                CASE WHEN @PromotedToCoHostAt_Clear = 1 THEN NULL ELSE ISNULL(@PromotedToCoHostAt, NULL) END,
                CASE WHEN @BannedAt_Clear = 1 THEN NULL ELSE ISNULL(@BannedAt, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwMeetingParticipants] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingParticipant] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingParticipant] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingParticipant] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Meeting Participants */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingParticipant] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingParticipant] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateMeetingParticipant] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Meeting Participants */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Participants
-- Item: spUpdateMeetingParticipant
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR MeetingParticipant
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateMeetingParticipant]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateMeetingParticipant];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateMeetingParticipant]
    @ID uniqueidentifier,
    @MeetingID uniqueidentifier = NULL,
    @UserID_Clear bit = 0,
    @UserID uniqueidentifier = NULL,
    @AgentID_Clear bit = 0,
    @AgentID uniqueidentifier = NULL,
    @ExternalName_Clear bit = 0,
    @ExternalName nvarchar(255) = NULL,
    @ExternalEmail_Clear bit = 0,
    @ExternalEmail nvarchar(255) = NULL,
    @ExternalPhone_Clear bit = 0,
    @ExternalPhone nvarchar(20) = NULL,
    @Role nvarchar(20) = NULL,
    @InviteStatus nvarchar(20) = NULL,
    @JoinedAt_Clear bit = 0,
    @JoinedAt datetimeoffset = NULL,
    @LeftAt_Clear bit = 0,
    @LeftAt datetimeoffset = NULL,
    @CanShareScreen bit = NULL,
    @PromotedToCoHostAt_Clear bit = 0,
    @PromotedToCoHostAt datetimeoffset = NULL,
    @BannedAt_Clear bit = 0,
    @BannedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[MeetingParticipant]
    SET
        [MeetingID] = ISNULL(@MeetingID, [MeetingID]),
        [UserID] = CASE WHEN @UserID_Clear = 1 THEN NULL ELSE ISNULL(@UserID, [UserID]) END,
        [AgentID] = CASE WHEN @AgentID_Clear = 1 THEN NULL ELSE ISNULL(@AgentID, [AgentID]) END,
        [ExternalName] = CASE WHEN @ExternalName_Clear = 1 THEN NULL ELSE ISNULL(@ExternalName, [ExternalName]) END,
        [ExternalEmail] = CASE WHEN @ExternalEmail_Clear = 1 THEN NULL ELSE ISNULL(@ExternalEmail, [ExternalEmail]) END,
        [ExternalPhone] = CASE WHEN @ExternalPhone_Clear = 1 THEN NULL ELSE ISNULL(@ExternalPhone, [ExternalPhone]) END,
        [Role] = ISNULL(@Role, [Role]),
        [InviteStatus] = ISNULL(@InviteStatus, [InviteStatus]),
        [JoinedAt] = CASE WHEN @JoinedAt_Clear = 1 THEN NULL ELSE ISNULL(@JoinedAt, [JoinedAt]) END,
        [LeftAt] = CASE WHEN @LeftAt_Clear = 1 THEN NULL ELSE ISNULL(@LeftAt, [LeftAt]) END,
        [CanShareScreen] = ISNULL(@CanShareScreen, [CanShareScreen]),
        [PromotedToCoHostAt] = CASE WHEN @PromotedToCoHostAt_Clear = 1 THEN NULL ELSE ISNULL(@PromotedToCoHostAt, [PromotedToCoHostAt]) END,
        [BannedAt] = CASE WHEN @BannedAt_Clear = 1 THEN NULL ELSE ISNULL(@BannedAt, [BannedAt]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwMeetingParticipants] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwMeetingParticipants]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingParticipant] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingParticipant] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingParticipant] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the MeetingParticipant table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateMeetingParticipant]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateMeetingParticipant];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateMeetingParticipant
ON [${flyway:defaultSchema}].[MeetingParticipant]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[MeetingParticipant]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[MeetingParticipant] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Meeting Participants */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingParticipant] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingParticipant] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingParticipant] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Meeting Participants */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Participants
-- Item: spDeleteMeetingParticipant
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR MeetingParticipant
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteMeetingParticipant]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteMeetingParticipant];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteMeetingParticipant]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[MeetingParticipant]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingParticipant] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingParticipant] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingParticipant] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Meeting Participants */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingParticipant] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingParticipant] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingParticipant] TO [cdp_Developer], [cdp_Integration];

/* SQL text to update entity field related entity name field map for entity field ID 16579553-686B-416C-BE68-0C5963DEECFE */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='16579553-686B-416C-BE68-0C5963DEECFE', @RelatedEntityNameFieldMap='Meeting';

/* SQL text to update entity field related entity name field map for entity field ID 88296397-3EA9-4896-B467-10C7AC786A52 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='88296397-3EA9-4896-B467-10C7AC786A52', @RelatedEntityNameFieldMap='SourceEntity';

/* SQL text to update entity field related entity name field map for entity field ID A5040A20-2708-4E3C-ADA7-3461B818EFD2 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='A5040A20-2708-4E3C-ADA7-3461B818EFD2', @RelatedEntityNameFieldMap='MeetingParticipant';

/* SQL text to update entity field related entity name field map for entity field ID 69482ED0-B3C3-4655-B813-99D9F07CAF11 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='69482ED0-B3C3-4655-B813-99D9F07CAF11', @RelatedEntityNameFieldMap='DecidedByUser';

/* Index for Foreign Keys for MeetingWaitingRoomEntry */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Waiting Room Entries
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key MeetingID in table MeetingWaitingRoomEntry
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MeetingWaitingRoomEntry_MeetingID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingWaitingRoomEntry]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingWaitingRoomEntry]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_MeetingWaitingRoomEntry_MeetingID ON [${flyway:defaultSchema}].[MeetingWaitingRoomEntry] ([MeetingID]);

-- Index for foreign key MeetingParticipantID in table MeetingWaitingRoomEntry
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MeetingWaitingRoomEntry_MeetingParticipantID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingWaitingRoomEntry]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingWaitingRoomEntry]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'MeetingParticipantID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_MeetingWaitingRoomEntry_MeetingParticipantID ON [${flyway:defaultSchema}].[MeetingWaitingRoomEntry] ([MeetingParticipantID]);

-- Index for foreign key DecidedByUserID in table MeetingWaitingRoomEntry
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_MeetingWaitingRoomEntry_DecidedByUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingWaitingRoomEntry]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[MeetingWaitingRoomEntry]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DecidedByUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_MeetingWaitingRoomEntry_DecidedByUserID ON [${flyway:defaultSchema}].[MeetingWaitingRoomEntry] ([DecidedByUserID]);

/* Base View SQL for MJ: Meeting Waiting Room Entries */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Waiting Room Entries
-- Item: vwMeetingWaitingRoomEntries
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Meeting Waiting Room Entries
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  MeetingWaitingRoomEntry
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwMeetingWaitingRoomEntries]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwMeetingWaitingRoomEntries];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwMeetingWaitingRoomEntries]
AS
SELECT
    m.*,
    MJMeeting_MeetingID.[Title] AS [Meeting],
    MJMeetingParticipant_MeetingParticipantID.[ExternalName] AS [MeetingParticipant],
    MJUser_DecidedByUserID.[Name] AS [DecidedByUser]
FROM
    [${flyway:defaultSchema}].[MeetingWaitingRoomEntry] AS m
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Meeting] AS MJMeeting_MeetingID
  ON
    [m].[MeetingID] = MJMeeting_MeetingID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[MeetingParticipant] AS MJMeetingParticipant_MeetingParticipantID
  ON
    [m].[MeetingParticipantID] = MJMeetingParticipant_MeetingParticipantID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_DecidedByUserID
  ON
    [m].[DecidedByUserID] = MJUser_DecidedByUserID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwMeetingWaitingRoomEntries] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Meeting Waiting Room Entries */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Waiting Room Entries
-- Item: Permissions for vwMeetingWaitingRoomEntries
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwMeetingWaitingRoomEntries] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Meeting Waiting Room Entries */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Waiting Room Entries
-- Item: spCreateMeetingWaitingRoomEntry
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR MeetingWaitingRoomEntry
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateMeetingWaitingRoomEntry]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateMeetingWaitingRoomEntry];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateMeetingWaitingRoomEntry]
    @ID uniqueidentifier = NULL,
    @MeetingID uniqueidentifier,
    @MeetingParticipantID_Clear bit = 0,
    @MeetingParticipantID uniqueidentifier = NULL,
    @GuestDisplayName nvarchar(200),
    @GuestEmail_Clear bit = 0,
    @GuestEmail nvarchar(320) = NULL,
    @SessionNonceHash nvarchar(128),
    @Status nvarchar(20) = NULL,
    @LobbyMessagesJSON_Clear bit = 0,
    @LobbyMessagesJSON nvarchar(MAX) = NULL,
    @RequestedAt datetimeoffset = NULL,
    @DecidedAt_Clear bit = 0,
    @DecidedAt datetimeoffset = NULL,
    @DecidedByUserID_Clear bit = 0,
    @DecidedByUserID uniqueidentifier = NULL,
    @DecisionNote_Clear bit = 0,
    @DecisionNote nvarchar(500) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[MeetingWaitingRoomEntry]
            (
                [ID],
                [MeetingID],
                [MeetingParticipantID],
                [GuestDisplayName],
                [GuestEmail],
                [SessionNonceHash],
                [Status],
                [LobbyMessagesJSON],
                [RequestedAt],
                [DecidedAt],
                [DecidedByUserID],
                [DecisionNote]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @MeetingID,
                CASE WHEN @MeetingParticipantID_Clear = 1 THEN NULL ELSE ISNULL(@MeetingParticipantID, NULL) END,
                @GuestDisplayName,
                CASE WHEN @GuestEmail_Clear = 1 THEN NULL ELSE ISNULL(@GuestEmail, NULL) END,
                @SessionNonceHash,
                ISNULL(@Status, 'Waiting'),
                CASE WHEN @LobbyMessagesJSON_Clear = 1 THEN NULL ELSE ISNULL(@LobbyMessagesJSON, NULL) END,
                ISNULL(@RequestedAt, getutcdate()),
                CASE WHEN @DecidedAt_Clear = 1 THEN NULL ELSE ISNULL(@DecidedAt, NULL) END,
                CASE WHEN @DecidedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@DecidedByUserID, NULL) END,
                CASE WHEN @DecisionNote_Clear = 1 THEN NULL ELSE ISNULL(@DecisionNote, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[MeetingWaitingRoomEntry]
            (
                [MeetingID],
                [MeetingParticipantID],
                [GuestDisplayName],
                [GuestEmail],
                [SessionNonceHash],
                [Status],
                [LobbyMessagesJSON],
                [RequestedAt],
                [DecidedAt],
                [DecidedByUserID],
                [DecisionNote]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @MeetingID,
                CASE WHEN @MeetingParticipantID_Clear = 1 THEN NULL ELSE ISNULL(@MeetingParticipantID, NULL) END,
                @GuestDisplayName,
                CASE WHEN @GuestEmail_Clear = 1 THEN NULL ELSE ISNULL(@GuestEmail, NULL) END,
                @SessionNonceHash,
                ISNULL(@Status, 'Waiting'),
                CASE WHEN @LobbyMessagesJSON_Clear = 1 THEN NULL ELSE ISNULL(@LobbyMessagesJSON, NULL) END,
                ISNULL(@RequestedAt, getutcdate()),
                CASE WHEN @DecidedAt_Clear = 1 THEN NULL ELSE ISNULL(@DecidedAt, NULL) END,
                CASE WHEN @DecidedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@DecidedByUserID, NULL) END,
                CASE WHEN @DecisionNote_Clear = 1 THEN NULL ELSE ISNULL(@DecisionNote, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwMeetingWaitingRoomEntries] WHERE [ID] = @__mj_InsertedID
END
GO

/* spCreate Permissions for MJ: Meeting Waiting Room Entries — System-only (CanCreate = 0 for UI, Developer, Integration) */

/* spUpdate SQL for MJ: Meeting Waiting Room Entries */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Waiting Room Entries
-- Item: spUpdateMeetingWaitingRoomEntry
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR MeetingWaitingRoomEntry
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateMeetingWaitingRoomEntry]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateMeetingWaitingRoomEntry];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateMeetingWaitingRoomEntry]
    @ID uniqueidentifier,
    @MeetingID uniqueidentifier = NULL,
    @MeetingParticipantID_Clear bit = 0,
    @MeetingParticipantID uniqueidentifier = NULL,
    @GuestDisplayName nvarchar(200) = NULL,
    @GuestEmail_Clear bit = 0,
    @GuestEmail nvarchar(320) = NULL,
    @SessionNonceHash nvarchar(128) = NULL,
    @Status nvarchar(20) = NULL,
    @LobbyMessagesJSON_Clear bit = 0,
    @LobbyMessagesJSON nvarchar(MAX) = NULL,
    @RequestedAt datetimeoffset = NULL,
    @DecidedAt_Clear bit = 0,
    @DecidedAt datetimeoffset = NULL,
    @DecidedByUserID_Clear bit = 0,
    @DecidedByUserID uniqueidentifier = NULL,
    @DecisionNote_Clear bit = 0,
    @DecisionNote nvarchar(500) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[MeetingWaitingRoomEntry]
    SET
        [MeetingID] = ISNULL(@MeetingID, [MeetingID]),
        [MeetingParticipantID] = CASE WHEN @MeetingParticipantID_Clear = 1 THEN NULL ELSE ISNULL(@MeetingParticipantID, [MeetingParticipantID]) END,
        [GuestDisplayName] = ISNULL(@GuestDisplayName, [GuestDisplayName]),
        [GuestEmail] = CASE WHEN @GuestEmail_Clear = 1 THEN NULL ELSE ISNULL(@GuestEmail, [GuestEmail]) END,
        [SessionNonceHash] = ISNULL(@SessionNonceHash, [SessionNonceHash]),
        [Status] = ISNULL(@Status, [Status]),
        [LobbyMessagesJSON] = CASE WHEN @LobbyMessagesJSON_Clear = 1 THEN NULL ELSE ISNULL(@LobbyMessagesJSON, [LobbyMessagesJSON]) END,
        [RequestedAt] = ISNULL(@RequestedAt, [RequestedAt]),
        [DecidedAt] = CASE WHEN @DecidedAt_Clear = 1 THEN NULL ELSE ISNULL(@DecidedAt, [DecidedAt]) END,
        [DecidedByUserID] = CASE WHEN @DecidedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@DecidedByUserID, [DecidedByUserID]) END,
        [DecisionNote] = CASE WHEN @DecisionNote_Clear = 1 THEN NULL ELSE ISNULL(@DecisionNote, [DecisionNote]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwMeetingWaitingRoomEntries] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwMeetingWaitingRoomEntries]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingWaitingRoomEntry] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the MeetingWaitingRoomEntry table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateMeetingWaitingRoomEntry]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateMeetingWaitingRoomEntry];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateMeetingWaitingRoomEntry
ON [${flyway:defaultSchema}].[MeetingWaitingRoomEntry]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[MeetingWaitingRoomEntry]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[MeetingWaitingRoomEntry] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Meeting Waiting Room Entries */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeetingWaitingRoomEntry] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Meeting Waiting Room Entries */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meeting Waiting Room Entries
-- Item: spDeleteMeetingWaitingRoomEntry
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR MeetingWaitingRoomEntry
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteMeetingWaitingRoomEntry]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteMeetingWaitingRoomEntry];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteMeetingWaitingRoomEntry]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[MeetingWaitingRoomEntry]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingWaitingRoomEntry] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Meeting Waiting Room Entries */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeetingWaitingRoomEntry] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for Meeting */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meetings
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key HostUserID in table Meeting
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Meeting_HostUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'HostUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Meeting_HostUserID ON [${flyway:defaultSchema}].[Meeting] ([HostUserID]);

-- Index for foreign key DialInPhoneNumberID in table Meeting
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Meeting_DialInPhoneNumberID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DialInPhoneNumberID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Meeting_DialInPhoneNumberID ON [${flyway:defaultSchema}].[Meeting] ([DialInPhoneNumberID]);

-- Index for foreign key ConversationID in table Meeting
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Meeting_ConversationID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ConversationID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Meeting_ConversationID ON [${flyway:defaultSchema}].[Meeting] ([ConversationID]);

-- Index for foreign key TranscriptID in table Meeting
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Meeting_TranscriptID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'TranscriptID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Meeting_TranscriptID ON [${flyway:defaultSchema}].[Meeting] ([TranscriptID]);

-- Index for foreign key CaptionsFileID in table Meeting
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Meeting_CaptionsFileID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'CaptionsFileID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Meeting_CaptionsFileID ON [${flyway:defaultSchema}].[Meeting] ([CaptionsFileID]);

-- Index for foreign key SourceEntityID in table Meeting
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Meeting_SourceEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SourceEntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Meeting_SourceEntityID ON [${flyway:defaultSchema}].[Meeting] ([SourceEntityID]);

/* Base View SQL for MJ: Meetings */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meetings
-- Item: vwMeetings
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Meetings
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  Meeting
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwMeetings]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwMeetings];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwMeetings]
AS
SELECT
    m.*,
    MJUser_HostUserID.[Name] AS [HostUser],
    MJPhoneNumber_DialInPhoneNumberID.[Number] AS [DialInPhoneNumber],
    MJConversation_ConversationID.[Name] AS [Conversation],
    MJTranscript_TranscriptID.[Title] AS [Transcript],
    MJFile_CaptionsFileID.[Name] AS [CaptionsFile],
    MJEntity_SourceEntityID.[Name] AS [SourceEntity]
FROM
    [${flyway:defaultSchema}].[Meeting] AS m
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_HostUserID
  ON
    [m].[HostUserID] = MJUser_HostUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[PhoneNumber] AS MJPhoneNumber_DialInPhoneNumberID
  ON
    [m].[DialInPhoneNumberID] = MJPhoneNumber_DialInPhoneNumberID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Conversation] AS MJConversation_ConversationID
  ON
    [m].[ConversationID] = MJConversation_ConversationID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Transcript] AS MJTranscript_TranscriptID
  ON
    [m].[TranscriptID] = MJTranscript_TranscriptID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[File] AS MJFile_CaptionsFileID
  ON
    [m].[CaptionsFileID] = MJFile_CaptionsFileID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_SourceEntityID
  ON
    [m].[SourceEntityID] = MJEntity_SourceEntityID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMeetings] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMeetings] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMeetings] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwMeetings] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Meetings */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meetings
-- Item: Permissions for vwMeetings
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwMeetings] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMeetings] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwMeetings] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwMeetings] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Meetings */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meetings
-- Item: spCreateMeeting
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR Meeting
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateMeeting]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateMeeting];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateMeeting]
    @ID uniqueidentifier = NULL,
    @Title nvarchar(255),
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @HostUserID uniqueidentifier,
    @RoomName nvarchar(255),
    @Status nvarchar(20) = NULL,
    @ScheduledStartAt_Clear bit = 0,
    @ScheduledStartAt datetimeoffset = NULL,
    @ScheduledEndAt_Clear bit = 0,
    @ScheduledEndAt datetimeoffset = NULL,
    @StartedAt_Clear bit = 0,
    @StartedAt datetimeoffset = NULL,
    @EndedAt_Clear bit = 0,
    @EndedAt datetimeoffset = NULL,
    @AllowPhoneDialIn bit = NULL,
    @DialInPhoneNumberID_Clear bit = 0,
    @DialInPhoneNumberID uniqueidentifier = NULL,
    @DialInCode_Clear bit = 0,
    @DialInCode nvarchar(20) = NULL,
    @RecordingPolicy nvarchar(20) = NULL,
    @ConversationID_Clear bit = 0,
    @ConversationID uniqueidentifier = NULL,
    @ChatPolicy nvarchar(20) = NULL,
    @TranscriptID_Clear bit = 0,
    @TranscriptID uniqueidentifier = NULL,
    @CaptionsFileID_Clear bit = 0,
    @CaptionsFileID uniqueidentifier = NULL,
    @JoinCode_Clear bit = 0,
    @JoinCode nvarchar(16) = NULL,
    @AccessPolicy nvarchar(30) = NULL,
    @WaitingRoomEnabled bit = NULL,
    @PasscodeHash_Clear bit = 0,
    @PasscodeHash nvarchar(255) = NULL,
    @ScreenSharePolicy nvarchar(20) = NULL,
    @LockState nvarchar(20) = NULL,
    @SourceEntityID_Clear bit = 0,
    @SourceEntityID uniqueidentifier = NULL,
    @SourceRecordID_Clear bit = 0,
    @SourceRecordID nvarchar(500) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[Meeting]
            (
                [ID],
                [Title],
                [Description],
                [HostUserID],
                [RoomName],
                [Status],
                [ScheduledStartAt],
                [ScheduledEndAt],
                [StartedAt],
                [EndedAt],
                [AllowPhoneDialIn],
                [DialInPhoneNumberID],
                [DialInCode],
                [RecordingPolicy],
                [ConversationID],
                [ChatPolicy],
                [TranscriptID],
                [CaptionsFileID],
                [JoinCode],
                [AccessPolicy],
                [WaitingRoomEnabled],
                [PasscodeHash],
                [ScreenSharePolicy],
                [LockState],
                [SourceEntityID],
                [SourceRecordID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @Title,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                @HostUserID,
                @RoomName,
                ISNULL(@Status, 'Scheduled'),
                CASE WHEN @ScheduledStartAt_Clear = 1 THEN NULL ELSE ISNULL(@ScheduledStartAt, NULL) END,
                CASE WHEN @ScheduledEndAt_Clear = 1 THEN NULL ELSE ISNULL(@ScheduledEndAt, NULL) END,
                CASE WHEN @StartedAt_Clear = 1 THEN NULL ELSE ISNULL(@StartedAt, NULL) END,
                CASE WHEN @EndedAt_Clear = 1 THEN NULL ELSE ISNULL(@EndedAt, NULL) END,
                ISNULL(@AllowPhoneDialIn, 0),
                CASE WHEN @DialInPhoneNumberID_Clear = 1 THEN NULL ELSE ISNULL(@DialInPhoneNumberID, NULL) END,
                CASE WHEN @DialInCode_Clear = 1 THEN NULL ELSE ISNULL(@DialInCode, NULL) END,
                ISNULL(@RecordingPolicy, 'Off'),
                CASE WHEN @ConversationID_Clear = 1 THEN NULL ELSE ISNULL(@ConversationID, NULL) END,
                ISNULL(@ChatPolicy, 'Everyone'),
                CASE WHEN @TranscriptID_Clear = 1 THEN NULL ELSE ISNULL(@TranscriptID, NULL) END,
                CASE WHEN @CaptionsFileID_Clear = 1 THEN NULL ELSE ISNULL(@CaptionsFileID, NULL) END,
                CASE WHEN @JoinCode_Clear = 1 THEN NULL ELSE ISNULL(@JoinCode, NULL) END,
                ISNULL(@AccessPolicy, 'AuthenticatedOnly'),
                ISNULL(@WaitingRoomEnabled, 0),
                CASE WHEN @PasscodeHash_Clear = 1 THEN NULL ELSE ISNULL(@PasscodeHash, NULL) END,
                ISNULL(@ScreenSharePolicy, 'Everyone'),
                ISNULL(@LockState, 'Unlocked'),
                CASE WHEN @SourceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@SourceEntityID, NULL) END,
                CASE WHEN @SourceRecordID_Clear = 1 THEN NULL ELSE ISNULL(@SourceRecordID, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[Meeting]
            (
                [Title],
                [Description],
                [HostUserID],
                [RoomName],
                [Status],
                [ScheduledStartAt],
                [ScheduledEndAt],
                [StartedAt],
                [EndedAt],
                [AllowPhoneDialIn],
                [DialInPhoneNumberID],
                [DialInCode],
                [RecordingPolicy],
                [ConversationID],
                [ChatPolicy],
                [TranscriptID],
                [CaptionsFileID],
                [JoinCode],
                [AccessPolicy],
                [WaitingRoomEnabled],
                [PasscodeHash],
                [ScreenSharePolicy],
                [LockState],
                [SourceEntityID],
                [SourceRecordID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @Title,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                @HostUserID,
                @RoomName,
                ISNULL(@Status, 'Scheduled'),
                CASE WHEN @ScheduledStartAt_Clear = 1 THEN NULL ELSE ISNULL(@ScheduledStartAt, NULL) END,
                CASE WHEN @ScheduledEndAt_Clear = 1 THEN NULL ELSE ISNULL(@ScheduledEndAt, NULL) END,
                CASE WHEN @StartedAt_Clear = 1 THEN NULL ELSE ISNULL(@StartedAt, NULL) END,
                CASE WHEN @EndedAt_Clear = 1 THEN NULL ELSE ISNULL(@EndedAt, NULL) END,
                ISNULL(@AllowPhoneDialIn, 0),
                CASE WHEN @DialInPhoneNumberID_Clear = 1 THEN NULL ELSE ISNULL(@DialInPhoneNumberID, NULL) END,
                CASE WHEN @DialInCode_Clear = 1 THEN NULL ELSE ISNULL(@DialInCode, NULL) END,
                ISNULL(@RecordingPolicy, 'Off'),
                CASE WHEN @ConversationID_Clear = 1 THEN NULL ELSE ISNULL(@ConversationID, NULL) END,
                ISNULL(@ChatPolicy, 'Everyone'),
                CASE WHEN @TranscriptID_Clear = 1 THEN NULL ELSE ISNULL(@TranscriptID, NULL) END,
                CASE WHEN @CaptionsFileID_Clear = 1 THEN NULL ELSE ISNULL(@CaptionsFileID, NULL) END,
                CASE WHEN @JoinCode_Clear = 1 THEN NULL ELSE ISNULL(@JoinCode, NULL) END,
                ISNULL(@AccessPolicy, 'AuthenticatedOnly'),
                ISNULL(@WaitingRoomEnabled, 0),
                CASE WHEN @PasscodeHash_Clear = 1 THEN NULL ELSE ISNULL(@PasscodeHash, NULL) END,
                ISNULL(@ScreenSharePolicy, 'Everyone'),
                ISNULL(@LockState, 'Unlocked'),
                CASE WHEN @SourceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@SourceEntityID, NULL) END,
                CASE WHEN @SourceRecordID_Clear = 1 THEN NULL ELSE ISNULL(@SourceRecordID, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwMeetings] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMeeting] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMeeting] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateMeeting] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Meetings */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMeeting] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreateMeeting] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateMeeting] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Meetings */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meetings
-- Item: spUpdateMeeting
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR Meeting
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateMeeting]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateMeeting];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateMeeting]
    @ID uniqueidentifier,
    @Title nvarchar(255) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(MAX) = NULL,
    @HostUserID uniqueidentifier = NULL,
    @RoomName nvarchar(255) = NULL,
    @Status nvarchar(20) = NULL,
    @ScheduledStartAt_Clear bit = 0,
    @ScheduledStartAt datetimeoffset = NULL,
    @ScheduledEndAt_Clear bit = 0,
    @ScheduledEndAt datetimeoffset = NULL,
    @StartedAt_Clear bit = 0,
    @StartedAt datetimeoffset = NULL,
    @EndedAt_Clear bit = 0,
    @EndedAt datetimeoffset = NULL,
    @AllowPhoneDialIn bit = NULL,
    @DialInPhoneNumberID_Clear bit = 0,
    @DialInPhoneNumberID uniqueidentifier = NULL,
    @DialInCode_Clear bit = 0,
    @DialInCode nvarchar(20) = NULL,
    @RecordingPolicy nvarchar(20) = NULL,
    @ConversationID_Clear bit = 0,
    @ConversationID uniqueidentifier = NULL,
    @ChatPolicy nvarchar(20) = NULL,
    @TranscriptID_Clear bit = 0,
    @TranscriptID uniqueidentifier = NULL,
    @CaptionsFileID_Clear bit = 0,
    @CaptionsFileID uniqueidentifier = NULL,
    @JoinCode_Clear bit = 0,
    @JoinCode nvarchar(16) = NULL,
    @AccessPolicy nvarchar(30) = NULL,
    @WaitingRoomEnabled bit = NULL,
    @PasscodeHash_Clear bit = 0,
    @PasscodeHash nvarchar(255) = NULL,
    @ScreenSharePolicy nvarchar(20) = NULL,
    @LockState nvarchar(20) = NULL,
    @SourceEntityID_Clear bit = 0,
    @SourceEntityID uniqueidentifier = NULL,
    @SourceRecordID_Clear bit = 0,
    @SourceRecordID nvarchar(500) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[Meeting]
    SET
        [Title] = ISNULL(@Title, [Title]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [HostUserID] = ISNULL(@HostUserID, [HostUserID]),
        [RoomName] = ISNULL(@RoomName, [RoomName]),
        [Status] = ISNULL(@Status, [Status]),
        [ScheduledStartAt] = CASE WHEN @ScheduledStartAt_Clear = 1 THEN NULL ELSE ISNULL(@ScheduledStartAt, [ScheduledStartAt]) END,
        [ScheduledEndAt] = CASE WHEN @ScheduledEndAt_Clear = 1 THEN NULL ELSE ISNULL(@ScheduledEndAt, [ScheduledEndAt]) END,
        [StartedAt] = CASE WHEN @StartedAt_Clear = 1 THEN NULL ELSE ISNULL(@StartedAt, [StartedAt]) END,
        [EndedAt] = CASE WHEN @EndedAt_Clear = 1 THEN NULL ELSE ISNULL(@EndedAt, [EndedAt]) END,
        [AllowPhoneDialIn] = ISNULL(@AllowPhoneDialIn, [AllowPhoneDialIn]),
        [DialInPhoneNumberID] = CASE WHEN @DialInPhoneNumberID_Clear = 1 THEN NULL ELSE ISNULL(@DialInPhoneNumberID, [DialInPhoneNumberID]) END,
        [DialInCode] = CASE WHEN @DialInCode_Clear = 1 THEN NULL ELSE ISNULL(@DialInCode, [DialInCode]) END,
        [RecordingPolicy] = ISNULL(@RecordingPolicy, [RecordingPolicy]),
        [ConversationID] = CASE WHEN @ConversationID_Clear = 1 THEN NULL ELSE ISNULL(@ConversationID, [ConversationID]) END,
        [ChatPolicy] = ISNULL(@ChatPolicy, [ChatPolicy]),
        [TranscriptID] = CASE WHEN @TranscriptID_Clear = 1 THEN NULL ELSE ISNULL(@TranscriptID, [TranscriptID]) END,
        [CaptionsFileID] = CASE WHEN @CaptionsFileID_Clear = 1 THEN NULL ELSE ISNULL(@CaptionsFileID, [CaptionsFileID]) END,
        [JoinCode] = CASE WHEN @JoinCode_Clear = 1 THEN NULL ELSE ISNULL(@JoinCode, [JoinCode]) END,
        [AccessPolicy] = ISNULL(@AccessPolicy, [AccessPolicy]),
        [WaitingRoomEnabled] = ISNULL(@WaitingRoomEnabled, [WaitingRoomEnabled]),
        [PasscodeHash] = CASE WHEN @PasscodeHash_Clear = 1 THEN NULL ELSE ISNULL(@PasscodeHash, [PasscodeHash]) END,
        [ScreenSharePolicy] = ISNULL(@ScreenSharePolicy, [ScreenSharePolicy]),
        [LockState] = ISNULL(@LockState, [LockState]),
        [SourceEntityID] = CASE WHEN @SourceEntityID_Clear = 1 THEN NULL ELSE ISNULL(@SourceEntityID, [SourceEntityID]) END,
        [SourceRecordID] = CASE WHEN @SourceRecordID_Clear = 1 THEN NULL ELSE ISNULL(@SourceRecordID, [SourceRecordID]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwMeetings] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwMeetings]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeeting] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeeting] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeeting] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Meeting table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateMeeting]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateMeeting];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateMeeting
ON [${flyway:defaultSchema}].[Meeting]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[Meeting]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[Meeting] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Meetings */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeeting] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeeting] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateMeeting] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Meetings */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meetings
-- Item: spDeleteMeeting
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR Meeting
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteMeeting]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteMeeting];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteMeeting]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[Meeting]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeeting] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeeting] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeeting] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Meetings */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeeting] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeeting] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteMeeting] TO [cdp_Developer], [cdp_Integration];

GO
/* SQL text to insert 4 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5bbd1644-cb8a-4aba-9e0f-60b0dc1dccde' OR (EntityID = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND Name = 'SourceEntity')) BEGIN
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
            '5bbd1644-cb8a-4aba-9e0f-60b0dc1dccde',
            'D2A67D87-F495-43E3-A91B-5A46E5553C31', -- Entity: MJ: Meetings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'),
            'SourceEntity',
            'Source Entity',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b957cfa3-ad2d-4305-b2ee-6bba359d497d' OR (EntityID = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND Name = 'Meeting')) BEGIN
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
            'b957cfa3-ad2d-4305-b2ee-6bba359d497d',
            '282A8D90-F751-4A9B-9713-62FB04D454F9', -- Entity: MJ: Meeting Waiting Room Entries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '088f2ccf-37aa-4e78-b070-83202a313737' OR (EntityID = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND Name = 'MeetingParticipant')) BEGIN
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
            '088f2ccf-37aa-4e78-b070-83202a313737',
            '282A8D90-F751-4A9B-9713-62FB04D454F9', -- Entity: MJ: Meeting Waiting Room Entries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9'),
            'MeetingParticipant',
            'Meeting Participant',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c7c1b8cb-e09c-409c-aa44-5fd0b62dca97' OR (EntityID = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND Name = 'DecidedByUser')) BEGIN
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
            'c7c1b8cb-e09c-409c-aa44-5fd0b62dca97',
            '282A8D90-F751-4A9B-9713-62FB04D454F9', -- Entity: MJ: Meeting Waiting Room Entries
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9'),
            'DecidedByUser',
            'Decided By User',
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
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'cb8f0cb9-ea88-4de4-b5df-9b061ec1f90f', '282A8D90-F751-4A9B-9713-62FB04D454F9', 'IDX_AUTO_MJ_FKEY_MeetingWaitingRoomEntry_DecidedByUserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_MeetingWaitingRoomEntry_DecidedByUserID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '46a9fa77-3562-4732-9b89-050bc4fb03f7', ei.[ID], '69482ED0-B3C3-4655-B813-99D9F07CAF11', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_MeetingWaitingRoomEntry_DecidedByUserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'af7811b4-b71f-4b5b-a93e-07ddc56cf8dd', '282A8D90-F751-4A9B-9713-62FB04D454F9', 'IDX_AUTO_MJ_FKEY_MeetingWaitingRoomEntry_MeetingParticipantID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_MeetingWaitingRoomEntry_MeetingParticipantID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '6329df03-8590-4abd-aeb9-7f9e56efaf2a', ei.[ID], 'A5040A20-2708-4E3C-ADA7-3461B818EFD2', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_MeetingWaitingRoomEntry_MeetingParticipantID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '23af926d-41be-4f60-9c4c-e803af5bcb8f', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', 'IDX_AUTO_MJ_FKEY_Meeting_SourceEntityID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_Meeting_SourceEntityID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '44fef953-d8c0-4888-a85d-90fe86ad43b0', ei.[ID], '88296397-3EA9-4896-B467-10C7AC786A52', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_Meeting_SourceEntityID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);


GO

/* Index for Foreign Keys for Meeting */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Meetings
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key HostUserID in table Meeting
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Meeting_HostUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'HostUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Meeting_HostUserID ON [${flyway:defaultSchema}].[Meeting] ([HostUserID]);

-- Index for foreign key DialInPhoneNumberID in table Meeting
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Meeting_DialInPhoneNumberID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DialInPhoneNumberID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Meeting_DialInPhoneNumberID ON [${flyway:defaultSchema}].[Meeting] ([DialInPhoneNumberID]);

-- Index for foreign key ConversationID in table Meeting
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Meeting_ConversationID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ConversationID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Meeting_ConversationID ON [${flyway:defaultSchema}].[Meeting] ([ConversationID]);

-- Index for foreign key TranscriptID in table Meeting
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Meeting_TranscriptID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'TranscriptID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Meeting_TranscriptID ON [${flyway:defaultSchema}].[Meeting] ([TranscriptID]);

-- Index for foreign key CaptionsFileID in table Meeting
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Meeting_CaptionsFileID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'CaptionsFileID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Meeting_CaptionsFileID ON [${flyway:defaultSchema}].[Meeting] ([CaptionsFileID]);

-- Index for foreign key SourceEntityID in table Meeting
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Meeting_SourceEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SourceEntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Meeting_SourceEntityID ON [${flyway:defaultSchema}].[Meeting] ([SourceEntityID]);

-- Index for foreign key SourceRecordID in table Meeting
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_Meeting_SourceRecordID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[Meeting]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'SourceRecordID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_Meeting_SourceRecordID ON [${flyway:defaultSchema}].[Meeting] ([SourceRecordID]);

/* SQL text to sync entity indexes (1 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '459a41dc-2774-4a41-a24a-560072267a6d', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', 'IDX_AUTO_MJ_FKEY_Meeting_SourceRecordID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_Meeting_SourceRecordID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '16265b80-466f-422e-934e-9b35065105e8', ei.[ID], '0787A5BE-70CF-4261-B187-AC7C14B30D9C', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_Meeting_SourceRecordID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);


GO

-- Save MJ: Resource Types (core SP call only)
DECLARE @ID_712b77dacd63 UNIQUEIDENTIFIER,
@Name_712b77dacd63 NVARCHAR(255),
@DisplayName_712b77dacd63 NVARCHAR(255),
@Description_712b77dacd63 NVARCHAR(MAX),
@Icon_712b77dacd63 NVARCHAR(100),
@EntityID_712b77dacd63 UNIQUEIDENTIFIER,
@CategoryEntityID_712b77dacd63 UNIQUEIDENTIFIER,
@DriverClass_712b77dacd63 NVARCHAR(255)
SET
  @ID_712b77dacd63 = '4EA358F2-87DC-453D-9CC2-64990F687A89'
SET
  @Name_712b77dacd63 = N'MJ: Meetings'
SET
  @DisplayName_712b77dacd63 = N'Meetings'
SET
  @Description_712b77dacd63 = N'LiveKit-backed meetings supporting external guest invitations via Magic Link scopes'
SET
  @Icon_712b77dacd63 = N'fa-solid fa-video'
SET
  @EntityID_712b77dacd63 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[Entity]
    WHERE
      LOWER([Name]) = LOWER(N'MJ: Meetings')
  ) IF NOT EXISTS (
    SELECT
      1
    FROM
      [${flyway:defaultSchema}].[ResourceType]
    WHERE
      [ID] = @ID_712b77dacd63
  )
BEGIN
EXEC [${flyway:defaultSchema}].spCreateResourceType @ID = @ID_712b77dacd63,
  @Name = @Name_712b77dacd63,
  @DisplayName = @DisplayName_712b77dacd63,
  @Description = @Description_712b77dacd63,
  @Icon = @Icon_712b77dacd63,
  @EntityID = @EntityID_712b77dacd63,
  @CategoryEntityID = @CategoryEntityID_712b77dacd63,
  @CategoryEntityID_Clear = 1,
  @DriverClass = @DriverClass_712b77dacd63,
  @DriverClass_Clear = 1
END ELSE
BEGIN
EXEC [${flyway:defaultSchema}].spUpdateResourceType @ID = @ID_712b77dacd63,
  @Name = @Name_712b77dacd63,
  @DisplayName = @DisplayName_712b77dacd63,
  @Description = @Description_712b77dacd63,
  @Icon = @Icon_712b77dacd63,
  @EntityID = @EntityID_712b77dacd63,
  @CategoryEntityID = @CategoryEntityID_712b77dacd63,
  @CategoryEntityID_Clear = 1,
  @DriverClass = @DriverClass_712b77dacd63,
  @DriverClass_Clear = 1
END;
GO

-- Save MJ: Entities (core SP call only)
DECLARE @AllowCaching_770e5ef3be66 BIT,
@ID_770e5ef3be66 UNIQUEIDENTIFIER
SET
  @AllowCaching_770e5ef3be66 = 0
SET
  @ID_770e5ef3be66 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[Entity]
    WHERE
      LOWER([Name]) = LOWER(N'MJ: Meetings')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntity @AllowCaching = @AllowCaching_770e5ef3be66,
  @ID = @ID_770e5ef3be66;
GO

-- Save MJ: Entities (core SP call only)
DECLARE @AllowCaching_a0989fd1536f BIT,
@ID_a0989fd1536f UNIQUEIDENTIFIER
SET
  @AllowCaching_a0989fd1536f = 0
SET
  @ID_a0989fd1536f = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[Entity]
    WHERE
      LOWER([Name]) = LOWER(N'MJ: Meeting Participants')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntity @AllowCaching = @AllowCaching_a0989fd1536f,
  @ID = @ID_a0989fd1536f;
GO

-- Save MJ: Entities (core SP call only)
DECLARE @TrackRecordChanges_9385c958ca8d BIT,
@AllowCaching_9385c958ca8d BIT,
@ID_9385c958ca8d UNIQUEIDENTIFIER
SET
  @TrackRecordChanges_9385c958ca8d = 0
SET
  @AllowCaching_9385c958ca8d = 0
SET
  @ID_9385c958ca8d = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[Entity]
    WHERE
      LOWER([Name]) = LOWER(N'MJ: Meeting Waiting Room Entries')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntity @TrackRecordChanges = @TrackRecordChanges_9385c958ca8d,
  @AllowCaching = @AllowCaching_9385c958ca8d,
  @ID = @ID_9385c958ca8d;
GO

-- Save MJ: Entity Fields (core SP call only)
DECLARE @JSONType_2195046a5830 NVARCHAR(255),
@JSONTypeIsArray_2195046a5830 BIT,
@JSONTypeDefinition_2195046a5830 NVARCHAR(MAX),
@ID_2195046a5830 UNIQUEIDENTIFIER
SET
  @JSONType_2195046a5830 = N'IMeetingWaitingRoomLobbyMessage'
SET
  @JSONTypeIsArray_2195046a5830 = 1
SET
  @JSONTypeDefinition_2195046a5830 = N'/**
 * A pre-admission lobby message exchanged between a waiting guest and meeting host/co-host
 * stored in `MeetingWaitingRoomEntry.LobbyMessagesJSON`.
 */
export interface IMeetingWaitingRoomLobbyMessage {
  /** Unique message identifier. */
  MessageID: string;

  /** Role of the author within the waiting room exchange. */
  SenderRole: ''Guest'' | ''Host'' | ''CoHost'';

  /** Display name of the message sender. */
  SenderName: string;

  /** Plain-text message body. */
  Body: string;

  /** ISO-8601 UTC timestamp when the message was posted. */
  SentAt: string;
}
'
SET
  @ID_2195046a5830 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityField]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meeting Waiting Room Entries')
      )
      AND LOWER([Name]) = LOWER(N'LobbyMessagesJSON')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntityField @JSONType = @JSONType_2195046a5830,
  @JSONTypeIsArray = @JSONTypeIsArray_2195046a5830,
  @JSONTypeDefinition = @JSONTypeDefinition_2195046a5830,
  @ID = @ID_2195046a5830;
GO

-- Save MJ: Entity Fields (core SP call only)
DECLARE @EntityIDFieldName_037f70f1c2ef NVARCHAR(100),
@AutoUpdateIsNameField_037f70f1c2ef BIT,
@ID_037f70f1c2ef UNIQUEIDENTIFIER
SET
  @EntityIDFieldName_037f70f1c2ef = N'SourceEntityID'
SET
  @AutoUpdateIsNameField_037f70f1c2ef = 0
SET
  @ID_037f70f1c2ef = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityField]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meetings')
      )
      AND LOWER([Name]) = LOWER(N'SourceRecordID')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntityField @EntityIDFieldName = @EntityIDFieldName_037f70f1c2ef,
  @AutoUpdateIsNameField = @AutoUpdateIsNameField_037f70f1c2ef,
  @ID = @ID_037f70f1c2ef;
GO

-- Save MJ: Row Level Security Filters (core SP call only)
DECLARE @ID_47d3278c4068 UNIQUEIDENTIFIER,
@Name_47d3278c4068 NVARCHAR(100),
@Description_47d3278c4068 NVARCHAR(MAX),
@FilterText_47d3278c4068 NVARCHAR(MAX),
@PlatformVariants_47d3278c4068 NVARCHAR(MAX),
@EnforcementAnalysis_47d3278c4068 NVARCHAR(MAX),
@EnforcementLayer_47d3278c4068 NVARCHAR(20),
@EnforcementAnalyzedAt_47d3278c4068 DATETIMEOFFSET
SET
  @ID_47d3278c4068 = 'ff5fd717-c80c-4359-af39-c8f7dae8115b'
SET
  @Name_47d3278c4068 = N'UI: Meetings - Readable Rows'
SET
  @Description_47d3278c4068 = N'Allows reading MJ: Meetings only when the caller is HostUserID or an unbanned MeetingParticipant.'
SET
  @FilterText_47d3278c4068 = N'([HostUserID] = ''{{UserID}}'' OR [ID] IN (SELECT [mp].[MeetingID] FROM [${flyway:defaultSchema}].[MeetingParticipant] [mp] WHERE [mp].[UserID] = ''{{UserID}}'' AND [mp].[BannedAt] IS NULL))'
SET
  @PlatformVariants_47d3278c4068 = N'{"FilterText":{"postgresql":"(\"HostUserID\" = ''{{UserID}}'' OR \"ID\" IN (SELECT mp.\"MeetingID\" FROM \"__mj\".\"MeetingParticipant\" mp WHERE mp.\"UserID\" = ''{{UserID}}'' AND mp.\"BannedAt\" IS NULL))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
SET
  @EnforcementAnalysis_47d3278c4068 = N'{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-13T18:51:52.273Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"HostUserID","TargetScope":"EntityBaseTable"},{"TableOrAlias":null,"Column":"ID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["HostUserID","ID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Filtered by RLS predicate on ''MJ: Meetings''"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt"],"Reason":"Subquery semi-join projected key in RLS predicate"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"HostUserID","TargetScope":"EntityBaseTable"},{"TableOrAlias":null,"Column":"ID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["HostUserID","ID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Filtered by RLS predicate on ''MJ: Meetings''"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt"],"Reason":"Subquery semi-join projected key in RLS predicate"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meetings"]}'
SET
  @EnforcementLayer_47d3278c4068 = N'Native'
SET
  @EnforcementAnalyzedAt_47d3278c4068 = '2026-12-13T18:51:52.273Z' IF NOT EXISTS (
    SELECT
      1
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      [ID] = @ID_47d3278c4068
  )
BEGIN
EXEC [${flyway:defaultSchema}].spCreateRowLevelSecurityFilter @ID = @ID_47d3278c4068,
  @Name = @Name_47d3278c4068,
  @Description = @Description_47d3278c4068,
  @FilterText = @FilterText_47d3278c4068,
  @PlatformVariants = @PlatformVariants_47d3278c4068,
  @EnforcementAnalysis = @EnforcementAnalysis_47d3278c4068,
  @EnforcementLayer = @EnforcementLayer_47d3278c4068,
  @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_47d3278c4068
END ELSE
BEGIN
EXEC [${flyway:defaultSchema}].spUpdateRowLevelSecurityFilter @ID = @ID_47d3278c4068,
  @Name = @Name_47d3278c4068,
  @Description = @Description_47d3278c4068,
  @FilterText = @FilterText_47d3278c4068,
  @PlatformVariants = @PlatformVariants_47d3278c4068,
  @EnforcementAnalysis = @EnforcementAnalysis_47d3278c4068,
  @EnforcementLayer = @EnforcementLayer_47d3278c4068,
  @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_47d3278c4068
END;
GO

-- Save MJ: Row Level Security Filters (core SP call only)
DECLARE @ID_18cbfb366d32 UNIQUEIDENTIFIER,
@Name_18cbfb366d32 NVARCHAR(100),
@Description_18cbfb366d32 NVARCHAR(MAX),
@FilterText_18cbfb366d32 NVARCHAR(MAX),
@PlatformVariants_18cbfb366d32 NVARCHAR(MAX),
@EnforcementAnalysis_18cbfb366d32 NVARCHAR(MAX),
@EnforcementLayer_18cbfb366d32 NVARCHAR(20),
@EnforcementAnalyzedAt_18cbfb366d32 DATETIMEOFFSET
SET
  @ID_18cbfb366d32 = 'dd8cfce4-2d7f-483d-9e29-9908ebcf14e7'
SET
  @Name_18cbfb366d32 = N'UI: Meetings - Creatable Rows'
SET
  @Description_18cbfb366d32 = N'Allows creating MJ: Meetings rows only when HostUserID matches the caller.'
SET
  @FilterText_18cbfb366d32 = N'[HostUserID] = ''{{UserID}}'''
SET
  @PlatformVariants_18cbfb366d32 = N'{"FilterText":{"postgresql":"\"HostUserID\" = ''{{UserID}}''"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
SET
  @EnforcementAnalysis_18cbfb366d32 = N'{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-13T18:51:52.271Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[],"ReferencedColumns":[{"TableOrAlias":null,"Column":"HostUserID","TargetScope":"EntityBaseTable"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["HostUserID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Filtered by RLS predicate on ''MJ: Meetings''"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[],"ReferencedColumns":[{"TableOrAlias":null,"Column":"HostUserID","TargetScope":"EntityBaseTable"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["HostUserID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Filtered by RLS predicate on ''MJ: Meetings''"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meetings"]}'
SET
  @EnforcementLayer_18cbfb366d32 = N'Native'
SET
  @EnforcementAnalyzedAt_18cbfb366d32 = '2026-12-13T18:51:52.271Z' IF NOT EXISTS (
    SELECT
      1
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      [ID] = @ID_18cbfb366d32
  )
BEGIN
EXEC [${flyway:defaultSchema}].spCreateRowLevelSecurityFilter @ID = @ID_18cbfb366d32,
  @Name = @Name_18cbfb366d32,
  @Description = @Description_18cbfb366d32,
  @FilterText = @FilterText_18cbfb366d32,
  @PlatformVariants = @PlatformVariants_18cbfb366d32,
  @EnforcementAnalysis = @EnforcementAnalysis_18cbfb366d32,
  @EnforcementLayer = @EnforcementLayer_18cbfb366d32,
  @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_18cbfb366d32
END ELSE
BEGIN
EXEC [${flyway:defaultSchema}].spUpdateRowLevelSecurityFilter @ID = @ID_18cbfb366d32,
  @Name = @Name_18cbfb366d32,
  @Description = @Description_18cbfb366d32,
  @FilterText = @FilterText_18cbfb366d32,
  @PlatformVariants = @PlatformVariants_18cbfb366d32,
  @EnforcementAnalysis = @EnforcementAnalysis_18cbfb366d32,
  @EnforcementLayer = @EnforcementLayer_18cbfb366d32,
  @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_18cbfb366d32
END;
GO

-- Save MJ: Row Level Security Filters (core SP call only)
DECLARE @ID_2f3278434005 UNIQUEIDENTIFIER,
@Name_2f3278434005 NVARCHAR(100),
@Description_2f3278434005 NVARCHAR(MAX),
@FilterText_2f3278434005 NVARCHAR(MAX),
@PlatformVariants_2f3278434005 NVARCHAR(MAX),
@EnforcementAnalysis_2f3278434005 NVARCHAR(MAX),
@EnforcementLayer_2f3278434005 NVARCHAR(20),
@EnforcementAnalyzedAt_2f3278434005 DATETIMEOFFSET
SET
  @ID_2f3278434005 = 'd488fe0b-84de-4b7e-a5ee-fb8778c195a0'
SET
  @Name_2f3278434005 = N'UI: Meetings - Updatable Rows'
SET
  @Description_2f3278434005 = N'Allows updating MJ: Meetings rows only for the meeting HostUserID (Co-Host moderation mutations enforce membership server-side).'
SET
  @FilterText_2f3278434005 = N'[HostUserID] = ''{{UserID}}'''
SET
  @PlatformVariants_2f3278434005 = N'{"FilterText":{"postgresql":"\"HostUserID\" = ''{{UserID}}''"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
SET
  @EnforcementAnalysis_2f3278434005 = N'{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-13T18:51:52.274Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[],"ReferencedColumns":[{"TableOrAlias":null,"Column":"HostUserID","TargetScope":"EntityBaseTable"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["HostUserID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Filtered by RLS predicate on ''MJ: Meetings''"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[],"ReferencedColumns":[{"TableOrAlias":null,"Column":"HostUserID","TargetScope":"EntityBaseTable"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["HostUserID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Filtered by RLS predicate on ''MJ: Meetings''"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meetings"]}'
SET
  @EnforcementLayer_2f3278434005 = N'Native'
SET
  @EnforcementAnalyzedAt_2f3278434005 = '2026-12-13T18:51:52.274Z' IF NOT EXISTS (
    SELECT
      1
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      [ID] = @ID_2f3278434005
  )
BEGIN
EXEC [${flyway:defaultSchema}].spCreateRowLevelSecurityFilter @ID = @ID_2f3278434005,
  @Name = @Name_2f3278434005,
  @Description = @Description_2f3278434005,
  @FilterText = @FilterText_2f3278434005,
  @PlatformVariants = @PlatformVariants_2f3278434005,
  @EnforcementAnalysis = @EnforcementAnalysis_2f3278434005,
  @EnforcementLayer = @EnforcementLayer_2f3278434005,
  @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_2f3278434005
END ELSE
BEGIN
EXEC [${flyway:defaultSchema}].spUpdateRowLevelSecurityFilter @ID = @ID_2f3278434005,
  @Name = @Name_2f3278434005,
  @Description = @Description_2f3278434005,
  @FilterText = @FilterText_2f3278434005,
  @PlatformVariants = @PlatformVariants_2f3278434005,
  @EnforcementAnalysis = @EnforcementAnalysis_2f3278434005,
  @EnforcementLayer = @EnforcementLayer_2f3278434005,
  @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_2f3278434005
END;
GO

-- Save MJ: Row Level Security Filters (core SP call only)
DECLARE @ID_1e5c2e875d21 UNIQUEIDENTIFIER,
@Name_1e5c2e875d21 NVARCHAR(100),
@Description_1e5c2e875d21 NVARCHAR(MAX),
@FilterText_1e5c2e875d21 NVARCHAR(MAX),
@PlatformVariants_1e5c2e875d21 NVARCHAR(MAX),
@EnforcementAnalysis_1e5c2e875d21 NVARCHAR(MAX),
@EnforcementLayer_1e5c2e875d21 NVARCHAR(20),
@EnforcementAnalyzedAt_1e5c2e875d21 DATETIMEOFFSET
SET
  @ID_1e5c2e875d21 = '8807aa3e-8489-4795-8908-56c2aaf1b9af'
SET
  @Name_1e5c2e875d21 = N'UI: Meetings - Host Deletable Rows'
SET
  @Description_1e5c2e875d21 = N'Allows deleting MJ: Meetings rows only for the meeting HostUserID.'
SET
  @FilterText_1e5c2e875d21 = N'[HostUserID] = ''{{UserID}}'''
SET
  @PlatformVariants_1e5c2e875d21 = N'{"FilterText":{"postgresql":"\"HostUserID\" = ''{{UserID}}''"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
SET
  @EnforcementAnalysis_1e5c2e875d21 = N'{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-13T18:51:52.269Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[],"ReferencedColumns":[{"TableOrAlias":null,"Column":"HostUserID","TargetScope":"EntityBaseTable"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["HostUserID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Filtered by RLS predicate on ''MJ: Meetings''"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[],"ReferencedColumns":[{"TableOrAlias":null,"Column":"HostUserID","TargetScope":"EntityBaseTable"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["HostUserID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Filtered by RLS predicate on ''MJ: Meetings''"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meetings"]}'
SET
  @EnforcementLayer_1e5c2e875d21 = N'Native'
SET
  @EnforcementAnalyzedAt_1e5c2e875d21 = '2026-12-13T18:51:52.269Z' IF NOT EXISTS (
    SELECT
      1
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      [ID] = @ID_1e5c2e875d21
  )
BEGIN
EXEC [${flyway:defaultSchema}].spCreateRowLevelSecurityFilter @ID = @ID_1e5c2e875d21,
  @Name = @Name_1e5c2e875d21,
  @Description = @Description_1e5c2e875d21,
  @FilterText = @FilterText_1e5c2e875d21,
  @PlatformVariants = @PlatformVariants_1e5c2e875d21,
  @EnforcementAnalysis = @EnforcementAnalysis_1e5c2e875d21,
  @EnforcementLayer = @EnforcementLayer_1e5c2e875d21,
  @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_1e5c2e875d21
END ELSE
BEGIN
EXEC [${flyway:defaultSchema}].spUpdateRowLevelSecurityFilter @ID = @ID_1e5c2e875d21,
  @Name = @Name_1e5c2e875d21,
  @Description = @Description_1e5c2e875d21,
  @FilterText = @FilterText_1e5c2e875d21,
  @PlatformVariants = @PlatformVariants_1e5c2e875d21,
  @EnforcementAnalysis = @EnforcementAnalysis_1e5c2e875d21,
  @EnforcementLayer = @EnforcementLayer_1e5c2e875d21,
  @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_1e5c2e875d21
END;
GO

-- Save MJ: Row Level Security Filters (core SP call only)
DECLARE @ID_a726142a18c5 UNIQUEIDENTIFIER,
@Name_a726142a18c5 NVARCHAR(100),
@Description_a726142a18c5 NVARCHAR(MAX),
@FilterText_a726142a18c5 NVARCHAR(MAX),
@PlatformVariants_a726142a18c5 NVARCHAR(MAX),
@EnforcementAnalysis_a726142a18c5 NVARCHAR(MAX),
@EnforcementLayer_a726142a18c5 NVARCHAR(20),
@EnforcementAnalyzedAt_a726142a18c5 DATETIMEOFFSET
SET
  @ID_a726142a18c5 = 'c6b09c33-cb4e-41a7-afff-350319155847'
SET
  @Name_a726142a18c5 = N'UI: Meeting Participants - Readable Rows'
SET
  @Description_a726142a18c5 = N'Allows reading MJ: Meeting Participants only for the caller''s own unbanned row or for the parent Meeting HostUserID.'
SET
  @FilterText_a726142a18c5 = N'(([UserID] = ''{{UserID}}'' AND [BannedAt] IS NULL) OR [MeetingID] IN (SELECT [m].[ID] FROM [${flyway:defaultSchema}].[Meeting] [m] WHERE [m].[HostUserID] = ''{{UserID}}''))'
SET
  @PlatformVariants_a726142a18c5 = N'{"FilterText":{"postgresql":"((\"UserID\" = ''{{UserID}}'' AND \"BannedAt\" IS NULL) OR \"MeetingID\" IN (SELECT m.\"ID\" FROM \"__mj\".\"Meeting\" m WHERE m.\"HostUserID\" = ''{{UserID}}''))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
SET
  @EnforcementAnalysis_a726142a18c5 = N'{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-13T18:51:52.263Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"UserID","TargetScope":"EntityBaseTable"},{"TableOrAlias":null,"Column":"BannedAt","TargetScope":"EntityBaseTable"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["BannedAt","MeetingID","UserID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["UserID","MeetingID","BannedAt"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Participants''"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"UserID","TargetScope":"EntityBaseTable"},{"TableOrAlias":null,"Column":"BannedAt","TargetScope":"EntityBaseTable"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["BannedAt","MeetingID","UserID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["UserID","MeetingID","BannedAt"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Participants''"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meeting Participants"]}'
SET
  @EnforcementLayer_a726142a18c5 = N'Native'
SET
  @EnforcementAnalyzedAt_a726142a18c5 = '2026-12-13T18:51:52.263Z' IF NOT EXISTS (
    SELECT
      1
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      [ID] = @ID_a726142a18c5
  )
BEGIN
EXEC [${flyway:defaultSchema}].spCreateRowLevelSecurityFilter @ID = @ID_a726142a18c5,
  @Name = @Name_a726142a18c5,
  @Description = @Description_a726142a18c5,
  @FilterText = @FilterText_a726142a18c5,
  @PlatformVariants = @PlatformVariants_a726142a18c5,
  @EnforcementAnalysis = @EnforcementAnalysis_a726142a18c5,
  @EnforcementLayer = @EnforcementLayer_a726142a18c5,
  @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_a726142a18c5
END ELSE
BEGIN
EXEC [${flyway:defaultSchema}].spUpdateRowLevelSecurityFilter @ID = @ID_a726142a18c5,
  @Name = @Name_a726142a18c5,
  @Description = @Description_a726142a18c5,
  @FilterText = @FilterText_a726142a18c5,
  @PlatformVariants = @PlatformVariants_a726142a18c5,
  @EnforcementAnalysis = @EnforcementAnalysis_a726142a18c5,
  @EnforcementLayer = @EnforcementLayer_a726142a18c5,
  @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_a726142a18c5
END;
GO

-- Save MJ: Row Level Security Filters (core SP call only)
DECLARE @ID_27cebb836a8f UNIQUEIDENTIFIER,
@Name_27cebb836a8f NVARCHAR(100),
@Description_27cebb836a8f NVARCHAR(MAX),
@FilterText_27cebb836a8f NVARCHAR(MAX),
@PlatformVariants_27cebb836a8f NVARCHAR(MAX),
@EnforcementAnalysis_27cebb836a8f NVARCHAR(MAX),
@EnforcementLayer_27cebb836a8f NVARCHAR(20),
@EnforcementAnalyzedAt_27cebb836a8f DATETIMEOFFSET
SET
  @ID_27cebb836a8f = '3771c549-19be-4dea-a5b0-fa29137ebefa'
SET
  @Name_27cebb836a8f = N'UI: Meeting Participants - Host Writable Rows'
SET
  @Description_27cebb836a8f = N'Restricts creating, updating, and deleting MJ: Meeting Participants to the parent Meeting HostUserID (Co-Host moderation mutations enforce membership server-side).'
SET
  @FilterText_27cebb836a8f = N'[MeetingID] IN (SELECT [m].[ID] FROM [${flyway:defaultSchema}].[Meeting] [m] WHERE [m].[HostUserID] = ''{{UserID}}'')'
SET
  @PlatformVariants_27cebb836a8f = N'{"FilterText":{"postgresql":"\"MeetingID\" IN (SELECT m.\"ID\" FROM \"__mj\".\"Meeting\" m WHERE m.\"HostUserID\" = ''{{UserID}}'')"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
SET
  @EnforcementAnalysis_27cebb836a8f = N'{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-13T18:51:52.274Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Participants''"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Participants''"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meeting Participants"]}'
SET
  @EnforcementLayer_27cebb836a8f = N'Native'
SET
  @EnforcementAnalyzedAt_27cebb836a8f = '2026-12-13T18:51:52.274Z' IF NOT EXISTS (
    SELECT
      1
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      [ID] = @ID_27cebb836a8f
  )
BEGIN
EXEC [${flyway:defaultSchema}].spCreateRowLevelSecurityFilter @ID = @ID_27cebb836a8f,
  @Name = @Name_27cebb836a8f,
  @Description = @Description_27cebb836a8f,
  @FilterText = @FilterText_27cebb836a8f,
  @PlatformVariants = @PlatformVariants_27cebb836a8f,
  @EnforcementAnalysis = @EnforcementAnalysis_27cebb836a8f,
  @EnforcementLayer = @EnforcementLayer_27cebb836a8f,
  @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_27cebb836a8f
END ELSE
BEGIN
EXEC [${flyway:defaultSchema}].spUpdateRowLevelSecurityFilter @ID = @ID_27cebb836a8f,
  @Name = @Name_27cebb836a8f,
  @Description = @Description_27cebb836a8f,
  @FilterText = @FilterText_27cebb836a8f,
  @PlatformVariants = @PlatformVariants_27cebb836a8f,
  @EnforcementAnalysis = @EnforcementAnalysis_27cebb836a8f,
  @EnforcementLayer = @EnforcementLayer_27cebb836a8f,
  @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_27cebb836a8f
END;
GO

-- Save MJ: Row Level Security Filters (core SP call only)
DECLARE @ID_3636c8786e69 UNIQUEIDENTIFIER,
@Name_3636c8786e69 NVARCHAR(100),
@Description_3636c8786e69 NVARCHAR(MAX),
@FilterText_3636c8786e69 NVARCHAR(MAX),
@PlatformVariants_3636c8786e69 NVARCHAR(MAX),
@EnforcementAnalysis_3636c8786e69 NVARCHAR(MAX),
@EnforcementLayer_3636c8786e69 NVARCHAR(20),
@EnforcementAnalyzedAt_3636c8786e69 DATETIMEOFFSET
SET
  @ID_3636c8786e69 = '71e7a6b9-6e9e-4038-8dba-c1978693ab8a'
SET
  @Name_3636c8786e69 = N'UI: Meeting Waiting Room Entries - Readable Rows'
SET
  @Description_3636c8786e69 = N'Allows reading MJ: Meeting Waiting Room Entries only for the parent Meeting Host/CoHost or the entry''s linked MeetingParticipant user.'
SET
  @FilterText_3636c8786e69 = N'([MeetingID] IN (SELECT [m].[ID] FROM [${flyway:defaultSchema}].[Meeting] [m] WHERE [m].[HostUserID] = ''{{UserID}}'') OR [MeetingID] IN (SELECT [mp].[MeetingID] FROM [${flyway:defaultSchema}].[MeetingParticipant] [mp] WHERE [mp].[UserID] = ''{{UserID}}'' AND [mp].[Role] IN (N''Host'', N''CoHost'') AND [mp].[BannedAt] IS NULL) OR [MeetingParticipantID] IN (SELECT [mp2].[ID] FROM [${flyway:defaultSchema}].[MeetingParticipant] [mp2] WHERE [mp2].[UserID] = ''{{UserID}}'' AND [mp2].[BannedAt] IS NULL))'
SET
  @PlatformVariants_3636c8786e69 = N'{"FilterText":{"postgresql":"(\"MeetingID\" IN (SELECT m.\"ID\" FROM \"__mj\".\"Meeting\" m WHERE m.\"HostUserID\" = ''{{UserID}}'') OR \"MeetingID\" IN (SELECT mp.\"MeetingID\" FROM \"__mj\".\"MeetingParticipant\" mp WHERE mp.\"UserID\" = ''{{UserID}}'' AND mp.\"Role\" IN (''Host'', ''CoHost'') AND mp.\"BannedAt\" IS NULL) OR \"MeetingParticipantID\" IN (SELECT mp2.\"ID\" FROM \"__mj\".\"MeetingParticipant\" mp2 WHERE mp2.\"UserID\" = ''{{UserID}}'' AND mp2.\"BannedAt\" IS NULL))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
SET
  @EnforcementAnalysis_3636c8786e69 = N'{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-13T18:51:52.272Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false},{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"Role","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingParticipantID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp2","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp2","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp2","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID","MeetingParticipantID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt","Role"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingWaitingRoomEntry","Columns":["MeetingID","MeetingParticipantID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Waiting Room Entries''"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false},{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"Role","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingParticipantID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp2","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp2","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp2","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID","MeetingParticipantID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt","Role"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingWaitingRoomEntry","Columns":["MeetingID","MeetingParticipantID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Waiting Room Entries''"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meeting Waiting Room Entries"]}'
SET
  @EnforcementLayer_3636c8786e69 = N'Native'
SET
  @EnforcementAnalyzedAt_3636c8786e69 = '2026-12-13T18:51:52.272Z' IF NOT EXISTS (
    SELECT
      1
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      [ID] = @ID_3636c8786e69
  )
BEGIN
EXEC [${flyway:defaultSchema}].spCreateRowLevelSecurityFilter @ID = @ID_3636c8786e69,
  @Name = @Name_3636c8786e69,
  @Description = @Description_3636c8786e69,
  @FilterText = @FilterText_3636c8786e69,
  @PlatformVariants = @PlatformVariants_3636c8786e69,
  @EnforcementAnalysis = @EnforcementAnalysis_3636c8786e69,
  @EnforcementLayer = @EnforcementLayer_3636c8786e69,
  @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_3636c8786e69
END ELSE
BEGIN
EXEC [${flyway:defaultSchema}].spUpdateRowLevelSecurityFilter @ID = @ID_3636c8786e69,
  @Name = @Name_3636c8786e69,
  @Description = @Description_3636c8786e69,
  @FilterText = @FilterText_3636c8786e69,
  @PlatformVariants = @PlatformVariants_3636c8786e69,
  @EnforcementAnalysis = @EnforcementAnalysis_3636c8786e69,
  @EnforcementLayer = @EnforcementLayer_3636c8786e69,
  @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_3636c8786e69
END;
GO

-- Save MJ: Row Level Security Filters (core SP call only)
DECLARE @ID_9f5a7103b910 UNIQUEIDENTIFIER,
@Name_9f5a7103b910 NVARCHAR(100),
@Description_9f5a7103b910 NVARCHAR(MAX),
@FilterText_9f5a7103b910 NVARCHAR(MAX),
@PlatformVariants_9f5a7103b910 NVARCHAR(MAX),
@EnforcementAnalysis_9f5a7103b910 NVARCHAR(MAX),
@EnforcementLayer_9f5a7103b910 NVARCHAR(20),
@EnforcementAnalyzedAt_9f5a7103b910 DATETIMEOFFSET
SET
  @ID_9f5a7103b910 = 'afb4d3d0-f50c-49b2-824a-69444b2eeed9'
SET
  @Name_9f5a7103b910 = N'UI: Meeting Waiting Room Entries - Creatable Rows'
SET
  @Description_9f5a7103b910 = N'Allows creating MJ: Meeting Waiting Room Entries only for parent Meeting Host or an unbanned CoHost (external guests enter via server-side GuestMeetingResolver).'
SET
  @FilterText_9f5a7103b910 = N'([MeetingID] IN (SELECT [m].[ID] FROM [${flyway:defaultSchema}].[Meeting] [m] WHERE [m].[HostUserID] = ''{{UserID}}'') OR [MeetingID] IN (SELECT [mp].[MeetingID] FROM [${flyway:defaultSchema}].[MeetingParticipant] [mp] WHERE [mp].[UserID] = ''{{UserID}}'' AND [mp].[Role] IN (N''Host'', N''CoHost'') AND [mp].[BannedAt] IS NULL))'
SET
  @PlatformVariants_9f5a7103b910 = N'{"FilterText":{"postgresql":"(\"MeetingID\" IN (SELECT m.\"ID\" FROM \"__mj\".\"Meeting\" m WHERE m.\"HostUserID\" = ''{{UserID}}'') OR \"MeetingID\" IN (SELECT mp.\"MeetingID\" FROM \"__mj\".\"MeetingParticipant\" mp WHERE mp.\"UserID\" = ''{{UserID}}'' AND mp.\"Role\" IN (''Host'', ''CoHost'') AND mp.\"BannedAt\" IS NULL))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
SET
  @EnforcementAnalysis_9f5a7103b910 = N'{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-13T18:51:52.270Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false},{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"Role","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt","Role"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingWaitingRoomEntry","Columns":["MeetingID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Waiting Room Entries''"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false},{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"Role","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt","Role"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingWaitingRoomEntry","Columns":["MeetingID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Waiting Room Entries''"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meeting Waiting Room Entries"]}'
SET
  @EnforcementLayer_9f5a7103b910 = N'Native'
SET
  @EnforcementAnalyzedAt_9f5a7103b910 = '2026-12-13T18:51:52.270Z' IF NOT EXISTS (
    SELECT
      1
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      [ID] = @ID_9f5a7103b910
  )
BEGIN
EXEC [${flyway:defaultSchema}].spCreateRowLevelSecurityFilter @ID = @ID_9f5a7103b910,
  @Name = @Name_9f5a7103b910,
  @Description = @Description_9f5a7103b910,
  @FilterText = @FilterText_9f5a7103b910,
  @PlatformVariants = @PlatformVariants_9f5a7103b910,
  @EnforcementAnalysis = @EnforcementAnalysis_9f5a7103b910,
  @EnforcementLayer = @EnforcementLayer_9f5a7103b910,
  @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_9f5a7103b910
END ELSE
BEGIN
EXEC [${flyway:defaultSchema}].spUpdateRowLevelSecurityFilter @ID = @ID_9f5a7103b910,
  @Name = @Name_9f5a7103b910,
  @Description = @Description_9f5a7103b910,
  @FilterText = @FilterText_9f5a7103b910,
  @PlatformVariants = @PlatformVariants_9f5a7103b910,
  @EnforcementAnalysis = @EnforcementAnalysis_9f5a7103b910,
  @EnforcementLayer = @EnforcementLayer_9f5a7103b910,
  @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_9f5a7103b910
END;
GO

-- Save MJ: Row Level Security Filters (core SP call only)
DECLARE @ID_aaab5d4d1e2d UNIQUEIDENTIFIER,
@Name_aaab5d4d1e2d NVARCHAR(100),
@Description_aaab5d4d1e2d NVARCHAR(MAX),
@FilterText_aaab5d4d1e2d NVARCHAR(MAX),
@PlatformVariants_aaab5d4d1e2d NVARCHAR(MAX),
@EnforcementAnalysis_aaab5d4d1e2d NVARCHAR(MAX),
@EnforcementLayer_aaab5d4d1e2d NVARCHAR(20),
@EnforcementAnalyzedAt_aaab5d4d1e2d DATETIMEOFFSET
SET
  @ID_aaab5d4d1e2d = 'b2e6eb65-6c8f-40b8-8440-fbee99d49691'
SET
  @Name_aaab5d4d1e2d = N'UI: Meeting Waiting Room Entries - Host Writable Rows'
SET
  @Description_aaab5d4d1e2d = N'Restricts admitting, denying, or deleting MJ: Meeting Waiting Room Entries to the parent Meeting Host or an unbanned CoHost.'
SET
  @FilterText_aaab5d4d1e2d = N'([MeetingID] IN (SELECT [m].[ID] FROM [${flyway:defaultSchema}].[Meeting] [m] WHERE [m].[HostUserID] = ''{{UserID}}'') OR [MeetingID] IN (SELECT [mp].[MeetingID] FROM [${flyway:defaultSchema}].[MeetingParticipant] [mp] WHERE [mp].[UserID] = ''{{UserID}}'' AND [mp].[Role] IN (N''Host'', N''CoHost'') AND [mp].[BannedAt] IS NULL))'
SET
  @PlatformVariants_aaab5d4d1e2d = N'{"FilterText":{"postgresql":"(\"MeetingID\" IN (SELECT m.\"ID\" FROM \"__mj\".\"Meeting\" m WHERE m.\"HostUserID\" = ''{{UserID}}'') OR \"MeetingID\" IN (SELECT mp.\"MeetingID\" FROM \"__mj\".\"MeetingParticipant\" mp WHERE mp.\"UserID\" = ''{{UserID}}'' AND mp.\"Role\" IN (''Host'', ''CoHost'') AND mp.\"BannedAt\" IS NULL))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}'
SET
  @EnforcementAnalysis_aaab5d4d1e2d = N'{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-13T18:51:52.275Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false},{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"Role","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt","Role"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingWaitingRoomEntry","Columns":["MeetingID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Waiting Room Entries''"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false},{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"Role","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt","Role"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingWaitingRoomEntry","Columns":["MeetingID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Waiting Room Entries''"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meeting Waiting Room Entries"]}'
SET
  @EnforcementLayer_aaab5d4d1e2d = N'Native'
SET
  @EnforcementAnalyzedAt_aaab5d4d1e2d = '2026-12-13T18:51:52.275Z' IF NOT EXISTS (
    SELECT
      1
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      [ID] = @ID_aaab5d4d1e2d
  )
BEGIN
EXEC [${flyway:defaultSchema}].spCreateRowLevelSecurityFilter @ID = @ID_aaab5d4d1e2d,
  @Name = @Name_aaab5d4d1e2d,
  @Description = @Description_aaab5d4d1e2d,
  @FilterText = @FilterText_aaab5d4d1e2d,
  @PlatformVariants = @PlatformVariants_aaab5d4d1e2d,
  @EnforcementAnalysis = @EnforcementAnalysis_aaab5d4d1e2d,
  @EnforcementLayer = @EnforcementLayer_aaab5d4d1e2d,
  @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_aaab5d4d1e2d
END ELSE
BEGIN
EXEC [${flyway:defaultSchema}].spUpdateRowLevelSecurityFilter @ID = @ID_aaab5d4d1e2d,
  @Name = @Name_aaab5d4d1e2d,
  @Description = @Description_aaab5d4d1e2d,
  @FilterText = @FilterText_aaab5d4d1e2d,
  @PlatformVariants = @PlatformVariants_aaab5d4d1e2d,
  @EnforcementAnalysis = @EnforcementAnalysis_aaab5d4d1e2d,
  @EnforcementLayer = @EnforcementLayer_aaab5d4d1e2d,
  @EnforcementAnalyzedAt = @EnforcementAnalyzedAt_aaab5d4d1e2d
END;
GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @CanCreate_880e41077f66 BIT,
@CanUpdate_880e41077f66 BIT,
@CanDelete_880e41077f66 BIT,
@ReadRLSFilterID_880e41077f66 UNIQUEIDENTIFIER,
@CreateRLSFilterID_880e41077f66 UNIQUEIDENTIFIER,
@UpdateRLSFilterID_880e41077f66 UNIQUEIDENTIFIER,
@DeleteRLSFilterID_880e41077f66 UNIQUEIDENTIFIER,
@ID_880e41077f66 UNIQUEIDENTIFIER
SET
  @CanCreate_880e41077f66 = 1
SET
  @CanUpdate_880e41077f66 = 1
SET
  @CanDelete_880e41077f66 = 1
SET
  @ReadRLSFilterID_880e41077f66 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meetings - Readable Rows')
  )
SET
  @CreateRLSFilterID_880e41077f66 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meetings - Creatable Rows')
  )
SET
  @UpdateRLSFilterID_880e41077f66 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meetings - Updatable Rows')
  )
SET
  @DeleteRLSFilterID_880e41077f66 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meetings - Host Deletable Rows')
  )
SET
  @ID_880e41077f66 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityPermission]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meetings')
      )
      AND [RoleID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Role]
        WHERE
          LOWER([Name]) = LOWER(N'UI')
      )
      AND LOWER([Type]) = LOWER(N'Allow')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @CanCreate = @CanCreate_880e41077f66,
  @CanUpdate = @CanUpdate_880e41077f66,
  @CanDelete = @CanDelete_880e41077f66,
  @ReadRLSFilterID = @ReadRLSFilterID_880e41077f66,
  @CreateRLSFilterID = @CreateRLSFilterID_880e41077f66,
  @UpdateRLSFilterID = @UpdateRLSFilterID_880e41077f66,
  @DeleteRLSFilterID = @DeleteRLSFilterID_880e41077f66,
  @ID = @ID_880e41077f66;
GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @ReadRLSFilterID_df6f4f6c7042 UNIQUEIDENTIFIER,
@CreateRLSFilterID_df6f4f6c7042 UNIQUEIDENTIFIER,
@UpdateRLSFilterID_df6f4f6c7042 UNIQUEIDENTIFIER,
@DeleteRLSFilterID_df6f4f6c7042 UNIQUEIDENTIFIER,
@ID_df6f4f6c7042 UNIQUEIDENTIFIER
SET
  @ReadRLSFilterID_df6f4f6c7042 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meetings - Readable Rows')
  )
SET
  @CreateRLSFilterID_df6f4f6c7042 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meetings - Creatable Rows')
  )
SET
  @UpdateRLSFilterID_df6f4f6c7042 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meetings - Updatable Rows')
  )
SET
  @DeleteRLSFilterID_df6f4f6c7042 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meetings - Host Deletable Rows')
  )
SET
  @ID_df6f4f6c7042 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityPermission]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meetings')
      )
      AND [RoleID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Role]
        WHERE
          LOWER([Name]) = LOWER(N'Developer')
      )
      AND LOWER([Type]) = LOWER(N'Allow')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @ReadRLSFilterID = @ReadRLSFilterID_df6f4f6c7042,
  @CreateRLSFilterID = @CreateRLSFilterID_df6f4f6c7042,
  @UpdateRLSFilterID = @UpdateRLSFilterID_df6f4f6c7042,
  @DeleteRLSFilterID = @DeleteRLSFilterID_df6f4f6c7042,
  @ID = @ID_df6f4f6c7042;
GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @ReadRLSFilterID_7ff189410edb UNIQUEIDENTIFIER,
@CreateRLSFilterID_7ff189410edb UNIQUEIDENTIFIER,
@UpdateRLSFilterID_7ff189410edb UNIQUEIDENTIFIER,
@DeleteRLSFilterID_7ff189410edb UNIQUEIDENTIFIER,
@ID_7ff189410edb UNIQUEIDENTIFIER
SET
  @ReadRLSFilterID_7ff189410edb = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meetings - Readable Rows')
  )
SET
  @CreateRLSFilterID_7ff189410edb = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meetings - Creatable Rows')
  )
SET
  @UpdateRLSFilterID_7ff189410edb = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meetings - Updatable Rows')
  )
SET
  @DeleteRLSFilterID_7ff189410edb = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meetings - Host Deletable Rows')
  )
SET
  @ID_7ff189410edb = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityPermission]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meetings')
      )
      AND [RoleID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Role]
        WHERE
          LOWER([Name]) = LOWER(N'Integration')
      )
      AND LOWER([Type]) = LOWER(N'Allow')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @ReadRLSFilterID = @ReadRLSFilterID_7ff189410edb,
  @CreateRLSFilterID = @CreateRLSFilterID_7ff189410edb,
  @UpdateRLSFilterID = @UpdateRLSFilterID_7ff189410edb,
  @DeleteRLSFilterID = @DeleteRLSFilterID_7ff189410edb,
  @ID = @ID_7ff189410edb;
GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @ID_983af5f159ba UNIQUEIDENTIFIER,
@EntityID_983af5f159ba UNIQUEIDENTIFIER,
@RoleID_983af5f159ba UNIQUEIDENTIFIER,
@CanCreate_983af5f159ba BIT,
@CanRead_983af5f159ba BIT,
@CanUpdate_983af5f159ba BIT,
@CanDelete_983af5f159ba BIT,
@ReadRLSFilterID_983af5f159ba UNIQUEIDENTIFIER,
@CreateRLSFilterID_983af5f159ba UNIQUEIDENTIFIER,
@UpdateRLSFilterID_983af5f159ba UNIQUEIDENTIFIER,
@DeleteRLSFilterID_983af5f159ba UNIQUEIDENTIFIER,
@Type_983af5f159ba NVARCHAR(10)
SET
  @ID_983af5f159ba = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityPermission]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meetings')
      )
      AND [RoleID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Role]
        WHERE
          LOWER([Name]) = LOWER(N'System')
      )
      AND LOWER([Type]) = LOWER(N'Allow')
  )
SET
  @EntityID_983af5f159ba = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[Entity]
    WHERE
      LOWER([Name]) = LOWER(N'MJ: Meetings')
  )
SET
  @RoleID_983af5f159ba = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[Role]
    WHERE
      LOWER([Name]) = LOWER(N'System')
  )
SET
  @CanCreate_983af5f159ba = 0
SET
  @CanRead_983af5f159ba = 0
SET
  @CanUpdate_983af5f159ba = 0
SET
  @CanDelete_983af5f159ba = 0
SET
  @Type_983af5f159ba = N'Allow' IF NOT EXISTS (
    SELECT
      1
    FROM
      [${flyway:defaultSchema}].[EntityPermission]
    WHERE
      [ID] = @ID_983af5f159ba
  )
BEGIN
EXEC [${flyway:defaultSchema}].spCreateEntityPermission @ID = @ID_983af5f159ba,
  @EntityID = @EntityID_983af5f159ba,
  @RoleID = @RoleID_983af5f159ba,
  @CanCreate = @CanCreate_983af5f159ba,
  @CanRead = @CanRead_983af5f159ba,
  @CanUpdate = @CanUpdate_983af5f159ba,
  @CanDelete = @CanDelete_983af5f159ba,
  @ReadRLSFilterID = @ReadRLSFilterID_983af5f159ba,
  @ReadRLSFilterID_Clear = 1,
  @CreateRLSFilterID = @CreateRLSFilterID_983af5f159ba,
  @CreateRLSFilterID_Clear = 1,
  @UpdateRLSFilterID = @UpdateRLSFilterID_983af5f159ba,
  @UpdateRLSFilterID_Clear = 1,
  @DeleteRLSFilterID = @DeleteRLSFilterID_983af5f159ba,
  @DeleteRLSFilterID_Clear = 1,
  @Type = @Type_983af5f159ba
END ELSE
BEGIN
EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @ID = @ID_983af5f159ba,
  @EntityID = @EntityID_983af5f159ba,
  @RoleID = @RoleID_983af5f159ba,
  @CanCreate = @CanCreate_983af5f159ba,
  @CanRead = @CanRead_983af5f159ba,
  @CanUpdate = @CanUpdate_983af5f159ba,
  @CanDelete = @CanDelete_983af5f159ba,
  @ReadRLSFilterID = @ReadRLSFilterID_983af5f159ba,
  @ReadRLSFilterID_Clear = 1,
  @CreateRLSFilterID = @CreateRLSFilterID_983af5f159ba,
  @CreateRLSFilterID_Clear = 1,
  @UpdateRLSFilterID = @UpdateRLSFilterID_983af5f159ba,
  @UpdateRLSFilterID_Clear = 1,
  @DeleteRLSFilterID = @DeleteRLSFilterID_983af5f159ba,
  @DeleteRLSFilterID_Clear = 1,
  @Type = @Type_983af5f159ba
END;

GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @CanCreate_983af5f159ba BIT,
@CanRead_983af5f159ba BIT,
@CanUpdate_983af5f159ba BIT,
@CanDelete_983af5f159ba BIT,
@ID_983af5f159ba UNIQUEIDENTIFIER
SET
  @CanCreate_983af5f159ba = 1
SET
  @CanRead_983af5f159ba = 1
SET
  @CanUpdate_983af5f159ba = 1
SET
  @CanDelete_983af5f159ba = 1
SET
  @ID_983af5f159ba = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityPermission]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meetings')
      )
      AND [RoleID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Role]
        WHERE
          LOWER([Name]) = LOWER(N'System')
      )
      AND LOWER([Type]) = LOWER(N'Allow')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @CanCreate = @CanCreate_983af5f159ba,
  @CanRead = @CanRead_983af5f159ba,
  @CanUpdate = @CanUpdate_983af5f159ba,
  @CanDelete = @CanDelete_983af5f159ba,
  @ID = @ID_983af5f159ba;
GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @CanCreate_83f7adc9380a BIT,
@CanUpdate_83f7adc9380a BIT,
@CanDelete_83f7adc9380a BIT,
@ReadRLSFilterID_83f7adc9380a UNIQUEIDENTIFIER,
@CreateRLSFilterID_83f7adc9380a UNIQUEIDENTIFIER,
@UpdateRLSFilterID_83f7adc9380a UNIQUEIDENTIFIER,
@DeleteRLSFilterID_83f7adc9380a UNIQUEIDENTIFIER,
@ID_83f7adc9380a UNIQUEIDENTIFIER
SET
  @CanCreate_83f7adc9380a = 1
SET
  @CanUpdate_83f7adc9380a = 1
SET
  @CanDelete_83f7adc9380a = 1
SET
  @ReadRLSFilterID_83f7adc9380a = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meeting Participants - Readable Rows')
  )
SET
  @CreateRLSFilterID_83f7adc9380a = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meeting Participants - Host Writable Rows')
  )
SET
  @UpdateRLSFilterID_83f7adc9380a = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meeting Participants - Host Writable Rows')
  )
SET
  @DeleteRLSFilterID_83f7adc9380a = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meeting Participants - Host Writable Rows')
  )
SET
  @ID_83f7adc9380a = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityPermission]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meeting Participants')
      )
      AND [RoleID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Role]
        WHERE
          LOWER([Name]) = LOWER(N'UI')
      )
      AND LOWER([Type]) = LOWER(N'Allow')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @CanCreate = @CanCreate_83f7adc9380a,
  @CanUpdate = @CanUpdate_83f7adc9380a,
  @CanDelete = @CanDelete_83f7adc9380a,
  @ReadRLSFilterID = @ReadRLSFilterID_83f7adc9380a,
  @CreateRLSFilterID = @CreateRLSFilterID_83f7adc9380a,
  @UpdateRLSFilterID = @UpdateRLSFilterID_83f7adc9380a,
  @DeleteRLSFilterID = @DeleteRLSFilterID_83f7adc9380a,
  @ID = @ID_83f7adc9380a;
GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @ReadRLSFilterID_ba5457e882f3 UNIQUEIDENTIFIER,
@CreateRLSFilterID_ba5457e882f3 UNIQUEIDENTIFIER,
@UpdateRLSFilterID_ba5457e882f3 UNIQUEIDENTIFIER,
@DeleteRLSFilterID_ba5457e882f3 UNIQUEIDENTIFIER,
@ID_ba5457e882f3 UNIQUEIDENTIFIER
SET
  @ReadRLSFilterID_ba5457e882f3 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meeting Participants - Readable Rows')
  )
SET
  @CreateRLSFilterID_ba5457e882f3 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meeting Participants - Host Writable Rows')
  )
SET
  @UpdateRLSFilterID_ba5457e882f3 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meeting Participants - Host Writable Rows')
  )
SET
  @DeleteRLSFilterID_ba5457e882f3 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meeting Participants - Host Writable Rows')
  )
SET
  @ID_ba5457e882f3 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityPermission]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meeting Participants')
      )
      AND [RoleID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Role]
        WHERE
          LOWER([Name]) = LOWER(N'Developer')
      )
      AND LOWER([Type]) = LOWER(N'Allow')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @ReadRLSFilterID = @ReadRLSFilterID_ba5457e882f3,
  @CreateRLSFilterID = @CreateRLSFilterID_ba5457e882f3,
  @UpdateRLSFilterID = @UpdateRLSFilterID_ba5457e882f3,
  @DeleteRLSFilterID = @DeleteRLSFilterID_ba5457e882f3,
  @ID = @ID_ba5457e882f3;
GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @ReadRLSFilterID_64fb56803af1 UNIQUEIDENTIFIER,
@CreateRLSFilterID_64fb56803af1 UNIQUEIDENTIFIER,
@UpdateRLSFilterID_64fb56803af1 UNIQUEIDENTIFIER,
@DeleteRLSFilterID_64fb56803af1 UNIQUEIDENTIFIER,
@ID_64fb56803af1 UNIQUEIDENTIFIER
SET
  @ReadRLSFilterID_64fb56803af1 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meeting Participants - Readable Rows')
  )
SET
  @CreateRLSFilterID_64fb56803af1 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meeting Participants - Host Writable Rows')
  )
SET
  @UpdateRLSFilterID_64fb56803af1 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meeting Participants - Host Writable Rows')
  )
SET
  @DeleteRLSFilterID_64fb56803af1 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(N'UI: Meeting Participants - Host Writable Rows')
  )
SET
  @ID_64fb56803af1 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityPermission]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meeting Participants')
      )
      AND [RoleID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Role]
        WHERE
          LOWER([Name]) = LOWER(N'Integration')
      )
      AND LOWER([Type]) = LOWER(N'Allow')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @ReadRLSFilterID = @ReadRLSFilterID_64fb56803af1,
  @CreateRLSFilterID = @CreateRLSFilterID_64fb56803af1,
  @UpdateRLSFilterID = @UpdateRLSFilterID_64fb56803af1,
  @DeleteRLSFilterID = @DeleteRLSFilterID_64fb56803af1,
  @ID = @ID_64fb56803af1;
GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @ID_dff3eade1d14 UNIQUEIDENTIFIER,
@EntityID_dff3eade1d14 UNIQUEIDENTIFIER,
@RoleID_dff3eade1d14 UNIQUEIDENTIFIER,
@CanCreate_dff3eade1d14 BIT,
@CanRead_dff3eade1d14 BIT,
@CanUpdate_dff3eade1d14 BIT,
@CanDelete_dff3eade1d14 BIT,
@ReadRLSFilterID_dff3eade1d14 UNIQUEIDENTIFIER,
@CreateRLSFilterID_dff3eade1d14 UNIQUEIDENTIFIER,
@UpdateRLSFilterID_dff3eade1d14 UNIQUEIDENTIFIER,
@DeleteRLSFilterID_dff3eade1d14 UNIQUEIDENTIFIER,
@Type_dff3eade1d14 NVARCHAR(10)
SET
  @ID_dff3eade1d14 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityPermission]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meeting Participants')
      )
      AND [RoleID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Role]
        WHERE
          LOWER([Name]) = LOWER(N'System')
      )
      AND LOWER([Type]) = LOWER(N'Allow')
  )
SET
  @EntityID_dff3eade1d14 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[Entity]
    WHERE
      LOWER([Name]) = LOWER(N'MJ: Meeting Participants')
  )
SET
  @RoleID_dff3eade1d14 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[Role]
    WHERE
      LOWER([Name]) = LOWER(N'System')
  )
SET
  @CanCreate_dff3eade1d14 = 0
SET
  @CanRead_dff3eade1d14 = 0
SET
  @CanUpdate_dff3eade1d14 = 0
SET
  @CanDelete_dff3eade1d14 = 0
SET
  @Type_dff3eade1d14 = N'Allow' IF NOT EXISTS (
    SELECT
      1
    FROM
      [${flyway:defaultSchema}].[EntityPermission]
    WHERE
      [ID] = @ID_dff3eade1d14
  )
BEGIN
EXEC [${flyway:defaultSchema}].spCreateEntityPermission @ID = @ID_dff3eade1d14,
  @EntityID = @EntityID_dff3eade1d14,
  @RoleID = @RoleID_dff3eade1d14,
  @CanCreate = @CanCreate_dff3eade1d14,
  @CanRead = @CanRead_dff3eade1d14,
  @CanUpdate = @CanUpdate_dff3eade1d14,
  @CanDelete = @CanDelete_dff3eade1d14,
  @ReadRLSFilterID = @ReadRLSFilterID_dff3eade1d14,
  @ReadRLSFilterID_Clear = 1,
  @CreateRLSFilterID = @CreateRLSFilterID_dff3eade1d14,
  @CreateRLSFilterID_Clear = 1,
  @UpdateRLSFilterID = @UpdateRLSFilterID_dff3eade1d14,
  @UpdateRLSFilterID_Clear = 1,
  @DeleteRLSFilterID = @DeleteRLSFilterID_dff3eade1d14,
  @DeleteRLSFilterID_Clear = 1,
  @Type = @Type_dff3eade1d14
END ELSE
BEGIN
EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @ID = @ID_dff3eade1d14,
  @EntityID = @EntityID_dff3eade1d14,
  @RoleID = @RoleID_dff3eade1d14,
  @CanCreate = @CanCreate_dff3eade1d14,
  @CanRead = @CanRead_dff3eade1d14,
  @CanUpdate = @CanUpdate_dff3eade1d14,
  @CanDelete = @CanDelete_dff3eade1d14,
  @ReadRLSFilterID = @ReadRLSFilterID_dff3eade1d14,
  @ReadRLSFilterID_Clear = 1,
  @CreateRLSFilterID = @CreateRLSFilterID_dff3eade1d14,
  @CreateRLSFilterID_Clear = 1,
  @UpdateRLSFilterID = @UpdateRLSFilterID_dff3eade1d14,
  @UpdateRLSFilterID_Clear = 1,
  @DeleteRLSFilterID = @DeleteRLSFilterID_dff3eade1d14,
  @DeleteRLSFilterID_Clear = 1,
  @Type = @Type_dff3eade1d14
END;

GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @CanCreate_dff3eade1d14 BIT,
@CanRead_dff3eade1d14 BIT,
@CanUpdate_dff3eade1d14 BIT,
@CanDelete_dff3eade1d14 BIT,
@ID_dff3eade1d14 UNIQUEIDENTIFIER
SET
  @CanCreate_dff3eade1d14 = 1
SET
  @CanRead_dff3eade1d14 = 1
SET
  @CanUpdate_dff3eade1d14 = 1
SET
  @CanDelete_dff3eade1d14 = 1
SET
  @ID_dff3eade1d14 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityPermission]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meeting Participants')
      )
      AND [RoleID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Role]
        WHERE
          LOWER([Name]) = LOWER(N'System')
      )
      AND LOWER([Type]) = LOWER(N'Allow')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @CanCreate = @CanCreate_dff3eade1d14,
  @CanRead = @CanRead_dff3eade1d14,
  @CanUpdate = @CanUpdate_dff3eade1d14,
  @CanDelete = @CanDelete_dff3eade1d14,
  @ID = @ID_dff3eade1d14;
GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @CanCreate_323f803300ab BIT,
@CanUpdate_323f803300ab BIT,
@CanDelete_323f803300ab BIT,
@ReadRLSFilterID_323f803300ab UNIQUEIDENTIFIER,
@CreateRLSFilterID_323f803300ab UNIQUEIDENTIFIER,
@UpdateRLSFilterID_323f803300ab UNIQUEIDENTIFIER,
@DeleteRLSFilterID_323f803300ab UNIQUEIDENTIFIER,
@ID_323f803300ab UNIQUEIDENTIFIER
SET
  @CanCreate_323f803300ab = 0
SET
  @CanUpdate_323f803300ab = 1
SET
  @CanDelete_323f803300ab = 1
SET
  @ReadRLSFilterID_323f803300ab = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(
        N'UI: Meeting Waiting Room Entries - Readable Rows'
      )
  )
SET
  @CreateRLSFilterID_323f803300ab = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(
        N'UI: Meeting Waiting Room Entries - Creatable Rows'
      )
  )
SET
  @UpdateRLSFilterID_323f803300ab = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(
        N'UI: Meeting Waiting Room Entries - Host Writable Rows'
      )
  )
SET
  @DeleteRLSFilterID_323f803300ab = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(
        N'UI: Meeting Waiting Room Entries - Host Writable Rows'
      )
  )
SET
  @ID_323f803300ab = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityPermission]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meeting Waiting Room Entries')
      )
      AND [RoleID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Role]
        WHERE
          LOWER([Name]) = LOWER(N'UI')
      )
      AND LOWER([Type]) = LOWER(N'Allow')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @CanCreate = @CanCreate_323f803300ab,
  @CanUpdate = @CanUpdate_323f803300ab,
  @CanDelete = @CanDelete_323f803300ab,
  @ReadRLSFilterID = @ReadRLSFilterID_323f803300ab,
  @CreateRLSFilterID = @CreateRLSFilterID_323f803300ab,
  @UpdateRLSFilterID = @UpdateRLSFilterID_323f803300ab,
  @DeleteRLSFilterID = @DeleteRLSFilterID_323f803300ab,
  @ID = @ID_323f803300ab;
GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @ReadRLSFilterID_b7145ec449fc UNIQUEIDENTIFIER,
@CreateRLSFilterID_b7145ec449fc UNIQUEIDENTIFIER,
@UpdateRLSFilterID_b7145ec449fc UNIQUEIDENTIFIER,
@DeleteRLSFilterID_b7145ec449fc UNIQUEIDENTIFIER,
@ID_b7145ec449fc UNIQUEIDENTIFIER
SET
  @ReadRLSFilterID_b7145ec449fc = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(
        N'UI: Meeting Waiting Room Entries - Readable Rows'
      )
  )
SET
  @CreateRLSFilterID_b7145ec449fc = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(
        N'UI: Meeting Waiting Room Entries - Creatable Rows'
      )
  )
SET
  @UpdateRLSFilterID_b7145ec449fc = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(
        N'UI: Meeting Waiting Room Entries - Host Writable Rows'
      )
  )
SET
  @DeleteRLSFilterID_b7145ec449fc = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(
        N'UI: Meeting Waiting Room Entries - Host Writable Rows'
      )
  )
SET
  @ID_b7145ec449fc = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityPermission]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meeting Waiting Room Entries')
      )
      AND [RoleID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Role]
        WHERE
          LOWER([Name]) = LOWER(N'Developer')
      )
      AND LOWER([Type]) = LOWER(N'Allow')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @ReadRLSFilterID = @ReadRLSFilterID_b7145ec449fc,
  @CreateRLSFilterID = @CreateRLSFilterID_b7145ec449fc,
  @UpdateRLSFilterID = @UpdateRLSFilterID_b7145ec449fc,
  @DeleteRLSFilterID = @DeleteRLSFilterID_b7145ec449fc,
  @ID = @ID_b7145ec449fc;
GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @ReadRLSFilterID_cf814f6a6d65 UNIQUEIDENTIFIER,
@CreateRLSFilterID_cf814f6a6d65 UNIQUEIDENTIFIER,
@UpdateRLSFilterID_cf814f6a6d65 UNIQUEIDENTIFIER,
@DeleteRLSFilterID_cf814f6a6d65 UNIQUEIDENTIFIER,
@ID_cf814f6a6d65 UNIQUEIDENTIFIER
SET
  @ReadRLSFilterID_cf814f6a6d65 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(
        N'UI: Meeting Waiting Room Entries - Readable Rows'
      )
  )
SET
  @CreateRLSFilterID_cf814f6a6d65 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(
        N'UI: Meeting Waiting Room Entries - Creatable Rows'
      )
  )
SET
  @UpdateRLSFilterID_cf814f6a6d65 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(
        N'UI: Meeting Waiting Room Entries - Host Writable Rows'
      )
  )
SET
  @DeleteRLSFilterID_cf814f6a6d65 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[RowLevelSecurityFilter]
    WHERE
      LOWER([Name]) = LOWER(
        N'UI: Meeting Waiting Room Entries - Host Writable Rows'
      )
  )
SET
  @ID_cf814f6a6d65 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityPermission]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meeting Waiting Room Entries')
      )
      AND [RoleID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Role]
        WHERE
          LOWER([Name]) = LOWER(N'Integration')
      )
      AND LOWER([Type]) = LOWER(N'Allow')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @ReadRLSFilterID = @ReadRLSFilterID_cf814f6a6d65,
  @CreateRLSFilterID = @CreateRLSFilterID_cf814f6a6d65,
  @UpdateRLSFilterID = @UpdateRLSFilterID_cf814f6a6d65,
  @DeleteRLSFilterID = @DeleteRLSFilterID_cf814f6a6d65,
  @ID = @ID_cf814f6a6d65;
GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @ID_93c79711b697 UNIQUEIDENTIFIER,
@EntityID_93c79711b697 UNIQUEIDENTIFIER,
@RoleID_93c79711b697 UNIQUEIDENTIFIER,
@CanCreate_93c79711b697 BIT,
@CanRead_93c79711b697 BIT,
@CanUpdate_93c79711b697 BIT,
@CanDelete_93c79711b697 BIT,
@ReadRLSFilterID_93c79711b697 UNIQUEIDENTIFIER,
@CreateRLSFilterID_93c79711b697 UNIQUEIDENTIFIER,
@UpdateRLSFilterID_93c79711b697 UNIQUEIDENTIFIER,
@DeleteRLSFilterID_93c79711b697 UNIQUEIDENTIFIER,
@Type_93c79711b697 NVARCHAR(10)
SET
  @ID_93c79711b697 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityPermission]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meeting Waiting Room Entries')
      )
      AND [RoleID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Role]
        WHERE
          LOWER([Name]) = LOWER(N'System')
      )
      AND LOWER([Type]) = LOWER(N'Allow')
  )
SET
  @EntityID_93c79711b697 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[Entity]
    WHERE
      LOWER([Name]) = LOWER(N'MJ: Meeting Waiting Room Entries')
  )
SET
  @RoleID_93c79711b697 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[Role]
    WHERE
      LOWER([Name]) = LOWER(N'System')
  )
SET
  @CanCreate_93c79711b697 = 0
SET
  @CanRead_93c79711b697 = 0
SET
  @CanUpdate_93c79711b697 = 0
SET
  @CanDelete_93c79711b697 = 0
SET
  @Type_93c79711b697 = N'Allow' IF NOT EXISTS (
    SELECT
      1
    FROM
      [${flyway:defaultSchema}].[EntityPermission]
    WHERE
      [ID] = @ID_93c79711b697
  )
BEGIN
EXEC [${flyway:defaultSchema}].spCreateEntityPermission @ID = @ID_93c79711b697,
  @EntityID = @EntityID_93c79711b697,
  @RoleID = @RoleID_93c79711b697,
  @CanCreate = @CanCreate_93c79711b697,
  @CanRead = @CanRead_93c79711b697,
  @CanUpdate = @CanUpdate_93c79711b697,
  @CanDelete = @CanDelete_93c79711b697,
  @ReadRLSFilterID = @ReadRLSFilterID_93c79711b697,
  @ReadRLSFilterID_Clear = 1,
  @CreateRLSFilterID = @CreateRLSFilterID_93c79711b697,
  @CreateRLSFilterID_Clear = 1,
  @UpdateRLSFilterID = @UpdateRLSFilterID_93c79711b697,
  @UpdateRLSFilterID_Clear = 1,
  @DeleteRLSFilterID = @DeleteRLSFilterID_93c79711b697,
  @DeleteRLSFilterID_Clear = 1,
  @Type = @Type_93c79711b697
END ELSE
BEGIN
EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @ID = @ID_93c79711b697,
  @EntityID = @EntityID_93c79711b697,
  @RoleID = @RoleID_93c79711b697,
  @CanCreate = @CanCreate_93c79711b697,
  @CanRead = @CanRead_93c79711b697,
  @CanUpdate = @CanUpdate_93c79711b697,
  @CanDelete = @CanDelete_93c79711b697,
  @ReadRLSFilterID = @ReadRLSFilterID_93c79711b697,
  @ReadRLSFilterID_Clear = 1,
  @CreateRLSFilterID = @CreateRLSFilterID_93c79711b697,
  @CreateRLSFilterID_Clear = 1,
  @UpdateRLSFilterID = @UpdateRLSFilterID_93c79711b697,
  @UpdateRLSFilterID_Clear = 1,
  @DeleteRLSFilterID = @DeleteRLSFilterID_93c79711b697,
  @DeleteRLSFilterID_Clear = 1,
  @Type = @Type_93c79711b697
END;

GO

-- Save MJ: Entity Permissions (core SP call only)
DECLARE @CanCreate_93c79711b697 BIT,
@CanRead_93c79711b697 BIT,
@CanUpdate_93c79711b697 BIT,
@CanDelete_93c79711b697 BIT,
@ID_93c79711b697 UNIQUEIDENTIFIER
SET
  @CanCreate_93c79711b697 = 1
SET
  @CanRead_93c79711b697 = 1
SET
  @CanUpdate_93c79711b697 = 1
SET
  @CanDelete_93c79711b697 = 1
SET
  @ID_93c79711b697 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityPermission]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meeting Waiting Room Entries')
      )
      AND [RoleID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Role]
        WHERE
          LOWER([Name]) = LOWER(N'System')
      )
      AND LOWER([Type]) = LOWER(N'Allow')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntityPermission @CanCreate = @CanCreate_93c79711b697,
  @CanRead = @CanRead_93c79711b697,
  @CanUpdate = @CanUpdate_93c79711b697,
  @CanDelete = @CanDelete_93c79711b697,
  @ID = @ID_93c79711b697;
GO

-- Save MJ: Entity Fields (core SP call only)
DECLARE @IncludeInGeneratedForm_152e0e68bb6d BIT,
@ID_152e0e68bb6d UNIQUEIDENTIFIER
SET
  @IncludeInGeneratedForm_152e0e68bb6d = 0
SET
  @ID_152e0e68bb6d = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityField]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meetings')
      )
      AND LOWER([Name]) = LOWER(N'PasscodeHash')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntityField @IncludeInGeneratedForm = @IncludeInGeneratedForm_152e0e68bb6d,
  @ID = @ID_152e0e68bb6d;
GO

-- Save MJ: Entity Fields (core SP call only)
DECLARE @IncludeInGeneratedForm_681bc804ba76 BIT,
@ID_681bc804ba76 UNIQUEIDENTIFIER
SET
  @IncludeInGeneratedForm_681bc804ba76 = 0
SET
  @ID_681bc804ba76 = (
    SELECT
      [ID]
    FROM
      [${flyway:defaultSchema}].[EntityField]
    WHERE
      [EntityID] = (
        SELECT
          [ID]
        FROM
          [${flyway:defaultSchema}].[Entity]
        WHERE
          LOWER([Name]) = LOWER(N'MJ: Meeting Waiting Room Entries')
      )
      AND LOWER([Name]) = LOWER(N'SessionNonceHash')
  )
EXEC [${flyway:defaultSchema}].spUpdateEntityField @IncludeInGeneratedForm = @IncludeInGeneratedForm_681bc804ba76,
  @ID = @ID_681bc804ba76;


-- End of SQL Logging Session
-- Session ID: 8fc1392c-af79-4d63-8959-85e9ac8c119a
-- Completed: 2026-12-13T10:16:30.666Z
-- Duration: 3069ms
-- Total Statements: 4
GO

/* Ensure RecordAccessModel is LegacyRowFilter for Meeting entities protected by ReadRLSFilterID */
UPDATE [${flyway:defaultSchema}].[Entity] SET [RecordAccessModel] = 'LegacyRowFilter', [__mj_UpdatedAt] = GETUTCDATE() WHERE [Name] IN (N'MJ: Meetings', N'MJ: Meeting Participants', N'MJ: Meeting Waiting Room Entries') AND [RecordAccessModel] <> 'LegacyRowFilter';
GO

/* Revoke direct client CanCreate on MJ: Meeting Waiting Room Entries for UI, Developer, and Integration (server creates entries as System) */
UPDATE ep
   SET ep.[CanCreate] = 0,
       ep.[__mj_UpdatedAt] = GETUTCDATE()
  FROM [${flyway:defaultSchema}].[EntityPermission] ep
  INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ep.[EntityID]
  INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = ep.[RoleID]
 WHERE e.[Name] = N'MJ: Meeting Waiting Room Entries'
   AND r.[Name] IN (N'UI', N'Developer', N'Integration')
   AND LOWER(ep.[Type]) = N'allow';
GO

/* Enable Field-Level Security on MJ: Meetings and MJ: Meeting Waiting Room Entries and restrict PasscodeHash / SessionNonceHash to System only */
UPDATE [${flyway:defaultSchema}].[Entity]
   SET [EnableFieldLevelSecurity] = 1,
       [__mj_UpdatedAt] = GETUTCDATE()
 WHERE [Name] IN (N'MJ: Meetings', N'MJ: Meeting Waiting Room Entries')
   AND [EnableFieldLevelSecurity] <> 1;
GO

INSERT INTO [${flyway:defaultSchema}].[EntityFieldPermission] ([EntityFieldID], [RoleID], [ReadAccess], [UpdateAccess], [CreateAccess])
SELECT
    ef.[ID],
    ep.[RoleID],
    CASE
        WHEN ef.[Name] IN (N'PasscodeHash', N'SessionNonceHash') AND r.[Name] <> N'System' THEN N'No Access'
        WHEN ep.[CanRead] = 1 THEN N'Allow'
        ELSE N'No Access'
    END AS [ReadAccess],
    CASE
        WHEN ef.[Name] IN (N'PasscodeHash', N'SessionNonceHash') AND r.[Name] <> N'System' THEN N'No Access'
        WHEN ep.[CanRead] = 1 AND ep.[CanUpdate] = 1 AND ef.[AllowUpdateAPI] = 1 THEN N'Allow'
        ELSE N'No Access'
    END AS [UpdateAccess],
    CASE
        WHEN ef.[Name] IN (N'PasscodeHash', N'SessionNonceHash') AND r.[Name] <> N'System' THEN N'No Access'
        WHEN ep.[CanRead] = 1 AND ep.[CanCreate] = 1 AND ef.[AllowUpdateAPI] = 1 THEN N'Allow'
        ELSE N'No Access'
    END AS [CreateAccess]
FROM [${flyway:defaultSchema}].[Entity] e
INNER JOIN [${flyway:defaultSchema}].[EntityField] ef ON ef.[EntityID] = e.[ID]
INNER JOIN [${flyway:defaultSchema}].[EntityPermission] ep ON ep.[EntityID] = e.[ID] AND LOWER(ep.[Type]) = N'allow'
INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = ep.[RoleID]
WHERE e.[Name] IN (N'MJ: Meetings', N'MJ: Meeting Waiting Room Entries')
  AND ef.[IsPrimaryKey] = 0
  AND ef.[Name] NOT LIKE N'\_\_mj\_%' ESCAPE N'\'
  AND NOT EXISTS (
      SELECT 1
      FROM [${flyway:defaultSchema}].[EntityFieldPermission] efp
      WHERE efp.[EntityFieldID] = ef.[ID]
        AND efp.[RoleID] = ep.[RoleID]
  );
GO

UPDATE efp
   SET efp.[ReadAccess] = CASE WHEN r.[Name] = N'System' THEN N'Allow' ELSE N'No Access' END,
       efp.[UpdateAccess] = CASE WHEN r.[Name] = N'System' THEN N'Allow' ELSE N'No Access' END,
       efp.[CreateAccess] = CASE WHEN r.[Name] = N'System' THEN N'Allow' ELSE N'No Access' END,
       efp.[__mj_UpdatedAt] = GETUTCDATE()
  FROM [${flyway:defaultSchema}].[EntityFieldPermission] efp
  INNER JOIN [${flyway:defaultSchema}].[EntityField] ef ON ef.[ID] = efp.[EntityFieldID]
  INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = ef.[EntityID]
  INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = efp.[RoleID]
 WHERE e.[Name] IN (N'MJ: Meetings', N'MJ: Meeting Waiting Room Entries')
   AND ef.[Name] IN (N'PasscodeHash', N'SessionNonceHash');
GO

/* Native SQL Server Row-Level Security enforcement for MJ: Meetings, Meeting Participants, and Meeting Waiting Room Entries */
GO
IF DATABASE_PRINCIPAL_ID(N'mj_rls_bypass') IS NULL
BEGIN
    CREATE ROLE [mj_rls_bypass];
END;
GO
-- Native SQL Server RLS enforcement for MJ: Meeting Participants (${flyway:defaultSchema}.MeetingParticipant) [ops: Read, Create, Update, Delete]
-- @mj-rls-rule-hash: bebf31b627d00ce9fb13635fbaff12537949a6c1e30a13cda1055302ed0bb4d9
GO
DROP SECURITY POLICY IF EXISTS [${flyway:defaultSchema}].[sp_rls_MeetingParticipant];
GO
DROP FUNCTION IF EXISTS [${flyway:defaultSchema}].[fn_rls_MeetingParticipant_read];
GO
DROP FUNCTION IF EXISTS [${flyway:defaultSchema}].[fn_rls_MeetingParticipant_create];
GO
DROP FUNCTION IF EXISTS [${flyway:defaultSchema}].[fn_rls_MeetingParticipant_update];
GO
DROP FUNCTION IF EXISTS [${flyway:defaultSchema}].[fn_rls_MeetingParticipant_delete];
GO
DECLARE @__mj_drop_rls_h_pass INT = 0;
WHILE @__mj_drop_rls_h_pass < 10
BEGIN
    DECLARE @__mj_drop_rls_h_sql NVARCHAR(MAX) = (
        SELECT STRING_AGG(CAST(N'DROP FUNCTION ' + QUOTENAME(s.name) + N'.' + QUOTENAME(o.name) + N';' AS NVARCHAR(MAX)), CHAR(10))
               WITHIN GROUP (ORDER BY LEN(o.name) ASC, o.name ASC)
        FROM sys.objects o
        INNER JOIN sys.schemas s ON s.schema_id = o.schema_id
        WHERE s.name = N'${flyway:defaultSchema}'
          AND o.type IN ('FN', 'IF', 'TF')
          AND LEFT(o.name, LEN(N'fn_rls_h_MeetingParticipant_')) = N'fn_rls_h_MeetingParticipant_'
          AND (SUBSTRING(o.name, LEN(N'fn_rls_h_MeetingParticipant_') + 1, 5) = N'read_' OR SUBSTRING(o.name, LEN(N'fn_rls_h_MeetingParticipant_') + 1, 7) = N'create_' OR SUBSTRING(o.name, LEN(N'fn_rls_h_MeetingParticipant_') + 1, 7) = N'update_' OR SUBSTRING(o.name, LEN(N'fn_rls_h_MeetingParticipant_') + 1, 7) = N'delete_')
          AND NOT EXISTS (
              SELECT 1
              FROM sys.sql_expression_dependencies d
              WHERE d.referenced_id = o.object_id
                AND d.referencing_id <> o.object_id
                AND d.is_schema_bound_reference = 1
          )
    );
    IF @__mj_drop_rls_h_sql IS NULL OR LEN(@__mj_drop_rls_h_sql) = 0
        BREAK;
    EXEC sys.sp_executesql @__mj_drop_rls_h_sql;
    SET @__mj_drop_rls_h_pass += 1;
END;
GO
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_rls_MeetingParticipant_read](@BannedAt datetimeoffset, @MeetingID uniqueidentifier, @UserID uniqueidentifier)
RETURNS TABLE
WITH SCHEMABINDING
AS
-- @mj-rls-rule-hash: bebf31b627d00ce9fb13635fbaff12537949a6c1e30a13cda1055302ed0bb4d9
-- Entity: MJ: Meeting Participants | Operation: Read | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Readable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Readable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Readable Rows]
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
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meeting Participants - Readable Rows */
                    (CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0)
                    AND (((@UserID = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) AND @BannedAt IS NULL) OR @MeetingID IN (SELECT [m].[ID] FROM [${flyway:defaultSchema}].[Meeting] [m] WHERE (IS_MEMBER(N'mj_rls_bypass') = 0 AND NOT (CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0) AND ((CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0))) AND ([m].[HostUserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id'))))))
                )
            )
        )
    )
);
GO
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_rls_MeetingParticipant_create](@BannedAt datetimeoffset, @MeetingID uniqueidentifier, @UserID uniqueidentifier)
RETURNS TABLE
WITH SCHEMABINDING
AS
-- @mj-rls-rule-hash: bebf31b627d00ce9fb13635fbaff12537949a6c1e30a13cda1055302ed0bb4d9
-- Entity: MJ: Meeting Participants | Operation: Create | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows]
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
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meeting Participants - Host Writable Rows */
                    (CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0)
                    AND (@MeetingID IN (SELECT [m].[ID] FROM [${flyway:defaultSchema}].[Meeting] [m] WHERE (IS_MEMBER(N'mj_rls_bypass') = 0 AND NOT (CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0) AND ((CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0))) AND ([m].[HostUserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')))))
                )
            )
        )
    )
);
GO
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_rls_MeetingParticipant_update](@BannedAt datetimeoffset, @MeetingID uniqueidentifier, @UserID uniqueidentifier)
RETURNS TABLE
WITH SCHEMABINDING
AS
-- @mj-rls-rule-hash: bebf31b627d00ce9fb13635fbaff12537949a6c1e30a13cda1055302ed0bb4d9
-- Entity: MJ: Meeting Participants | Operation: Update | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows]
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
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meeting Participants - Host Writable Rows */
                    (CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0)
                    AND (@MeetingID IN (SELECT [m].[ID] FROM [${flyway:defaultSchema}].[Meeting] [m] WHERE (IS_MEMBER(N'mj_rls_bypass') = 0 AND NOT (CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0) AND ((CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0))) AND ([m].[HostUserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')))))
                )
            )
        )
    )
);
GO
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_rls_MeetingParticipant_delete](@BannedAt datetimeoffset, @MeetingID uniqueidentifier, @UserID uniqueidentifier)
RETURNS TABLE
WITH SCHEMABINDING
AS
-- @mj-rls-rule-hash: bebf31b627d00ce9fb13635fbaff12537949a6c1e30a13cda1055302ed0bb4d9
-- Entity: MJ: Meeting Participants | Operation: Delete | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows]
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
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meeting Participants - Host Writable Rows */
                    (CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0)
                    AND (@MeetingID IN (SELECT [m].[ID] FROM [${flyway:defaultSchema}].[Meeting] [m] WHERE (IS_MEMBER(N'mj_rls_bypass') = 0 AND NOT (CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0) AND ((CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0))) AND ([m].[HostUserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')))))
                )
            )
        )
    )
);
GO
CREATE SECURITY POLICY [${flyway:defaultSchema}].[sp_rls_MeetingParticipant]
    ADD FILTER PREDICATE [${flyway:defaultSchema}].[fn_rls_MeetingParticipant_read]([BannedAt], [MeetingID], [UserID]) ON [${flyway:defaultSchema}].[MeetingParticipant],
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_MeetingParticipant_create]([BannedAt], [MeetingID], [UserID]) ON [${flyway:defaultSchema}].[MeetingParticipant] AFTER INSERT,
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_MeetingParticipant_update]([BannedAt], [MeetingID], [UserID]) ON [${flyway:defaultSchema}].[MeetingParticipant] BEFORE UPDATE,
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_MeetingParticipant_update]([BannedAt], [MeetingID], [UserID]) ON [${flyway:defaultSchema}].[MeetingParticipant] AFTER UPDATE,
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_MeetingParticipant_delete]([BannedAt], [MeetingID], [UserID]) ON [${flyway:defaultSchema}].[MeetingParticipant] BEFORE DELETE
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
              AND (
                  o.name IN (N'fn_rls_MeetingParticipant_read', N'fn_rls_MeetingParticipant_create', N'fn_rls_MeetingParticipant_update', N'fn_rls_MeetingParticipant_delete')
                  OR (
                      LEFT(o.name, LEN(N'fn_rls_h_MeetingParticipant_')) = N'fn_rls_h_MeetingParticipant_'
                      AND (
                          SUBSTRING(o.name, LEN(N'fn_rls_h_MeetingParticipant_') + 1, 5) = N'read_'
                          OR SUBSTRING(o.name, LEN(N'fn_rls_h_MeetingParticipant_') + 1, 7) IN (N'create_', N'update_', N'delete_')
                      )
                  )
              )
        ), N'')
    FROM sys.security_policies sp
    INNER JOIN sys.schemas sch ON sch.schema_id = sp.schema_id
    WHERE sch.name = N'${flyway:defaultSchema}' AND sp.name = N'sp_rls_MeetingParticipant'
);
DECLARE @mj_rls_digest NVARCHAR(64) = LOWER(CONVERT(VARCHAR(64), HASHBYTES('SHA2_256', ISNULL(@mj_rls_payload, N'')), 2));
IF EXISTS (
    SELECT 1 FROM sys.extended_properties ep
    INNER JOIN sys.tables tbl ON tbl.object_id = ep.major_id
    INNER JOIN sys.schemas sch ON sch.schema_id = tbl.schema_id
    WHERE ep.class = 1 AND ep.minor_id = 0 AND ep.name = N'MJ_RLS_IntegrityDigest'
      AND sch.name = N'${flyway:defaultSchema}' AND tbl.name = N'MeetingParticipant'
)
    EXEC sys.sp_updateextendedproperty @name = N'MJ_RLS_IntegrityDigest', @value = @mj_rls_digest, @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'MeetingParticipant';
ELSE
    EXEC sys.sp_addextendedproperty @name = N'MJ_RLS_IntegrityDigest', @value = @mj_rls_digest, @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'MeetingParticipant';
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IDX_RLS_Meeting_HostUserID' AND object_id = OBJECT_ID(N'${flyway:defaultSchema}.Meeting'))
    CREATE NONCLUSTERED INDEX [IDX_RLS_Meeting_HostUserID] ON [${flyway:defaultSchema}].[Meeting] ([HostUserID]);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IDX_RLS_MeetingParticipant_UserID_MeetingID_BannedAt' AND object_id = OBJECT_ID(N'${flyway:defaultSchema}.MeetingParticipant'))
    CREATE NONCLUSTERED INDEX [IDX_RLS_MeetingParticipant_UserID_MeetingID_BannedAt] ON [${flyway:defaultSchema}].[MeetingParticipant] ([UserID], [MeetingID], [BannedAt]);
GO
-- Native SQL Server RLS enforcement for MJ: Meetings (${flyway:defaultSchema}.Meeting) [ops: Read, Create, Update, Delete]
-- @mj-rls-rule-hash: b3b61b60e2fa7c4368de86ffd5267cd5c7c12d1b958c7dbf2ca0ac6838f34461
GO
DROP SECURITY POLICY IF EXISTS [${flyway:defaultSchema}].[sp_rls_Meeting];
GO
DROP FUNCTION IF EXISTS [${flyway:defaultSchema}].[fn_rls_Meeting_read];
GO
DROP FUNCTION IF EXISTS [${flyway:defaultSchema}].[fn_rls_Meeting_create];
GO
DROP FUNCTION IF EXISTS [${flyway:defaultSchema}].[fn_rls_Meeting_update];
GO
DROP FUNCTION IF EXISTS [${flyway:defaultSchema}].[fn_rls_Meeting_delete];
GO
DECLARE @__mj_drop_rls_h_pass INT = 0;
WHILE @__mj_drop_rls_h_pass < 10
BEGIN
    DECLARE @__mj_drop_rls_h_sql NVARCHAR(MAX) = (
        SELECT STRING_AGG(CAST(N'DROP FUNCTION ' + QUOTENAME(s.name) + N'.' + QUOTENAME(o.name) + N';' AS NVARCHAR(MAX)), CHAR(10))
               WITHIN GROUP (ORDER BY LEN(o.name) ASC, o.name ASC)
        FROM sys.objects o
        INNER JOIN sys.schemas s ON s.schema_id = o.schema_id
        WHERE s.name = N'${flyway:defaultSchema}'
          AND o.type IN ('FN', 'IF', 'TF')
          AND LEFT(o.name, LEN(N'fn_rls_h_Meeting_')) = N'fn_rls_h_Meeting_'
          AND (SUBSTRING(o.name, LEN(N'fn_rls_h_Meeting_') + 1, 5) = N'read_' OR SUBSTRING(o.name, LEN(N'fn_rls_h_Meeting_') + 1, 7) = N'create_' OR SUBSTRING(o.name, LEN(N'fn_rls_h_Meeting_') + 1, 7) = N'update_' OR SUBSTRING(o.name, LEN(N'fn_rls_h_Meeting_') + 1, 7) = N'delete_')
          AND NOT EXISTS (
              SELECT 1
              FROM sys.sql_expression_dependencies d
              WHERE d.referenced_id = o.object_id
                AND d.referencing_id <> o.object_id
                AND d.is_schema_bound_reference = 1
          )
    );
    IF @__mj_drop_rls_h_sql IS NULL OR LEN(@__mj_drop_rls_h_sql) = 0
        BREAK;
    EXEC sys.sp_executesql @__mj_drop_rls_h_sql;
    SET @__mj_drop_rls_h_pass += 1;
END;
GO
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_rls_Meeting_read](@HostUserID uniqueidentifier, @ID uniqueidentifier)
RETURNS TABLE
WITH SCHEMABINDING
AS
-- @mj-rls-rule-hash: b3b61b60e2fa7c4368de86ffd5267cd5c7c12d1b958c7dbf2ca0ac6838f34461
-- Entity: MJ: Meetings | Operation: Read | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Readable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Readable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Readable Rows]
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
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meetings - Readable Rows */
                    (CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0)
                    AND ((@HostUserID = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) OR @ID IN (SELECT [mp].[MeetingID] FROM [${flyway:defaultSchema}].[MeetingParticipant] [mp] WHERE (IS_MEMBER(N'mj_rls_bypass') = 0 AND NOT (CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0) AND ((CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0))) AND ([mp].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) AND [mp].[BannedAt] IS NULL))))
                )
            )
        )
    )
);
GO
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_rls_Meeting_create](@HostUserID uniqueidentifier, @ID uniqueidentifier)
RETURNS TABLE
WITH SCHEMABINDING
AS
-- @mj-rls-rule-hash: b3b61b60e2fa7c4368de86ffd5267cd5c7c12d1b958c7dbf2ca0ac6838f34461
-- Entity: MJ: Meetings | Operation: Create | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Creatable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Creatable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Creatable Rows]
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
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meetings - Creatable Rows */
                    (CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0)
                    AND (@HostUserID = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')))
                )
            )
        )
    )
);
GO
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_rls_Meeting_update](@HostUserID uniqueidentifier, @ID uniqueidentifier)
RETURNS TABLE
WITH SCHEMABINDING
AS
-- @mj-rls-rule-hash: b3b61b60e2fa7c4368de86ffd5267cd5c7c12d1b958c7dbf2ca0ac6838f34461
-- Entity: MJ: Meetings | Operation: Update | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Updatable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Updatable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Updatable Rows]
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
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meetings - Updatable Rows */
                    (CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0)
                    AND (@HostUserID = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')))
                )
            )
        )
    )
);
GO
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_rls_Meeting_delete](@HostUserID uniqueidentifier, @ID uniqueidentifier)
RETURNS TABLE
WITH SCHEMABINDING
AS
-- @mj-rls-rule-hash: b3b61b60e2fa7c4368de86ffd5267cd5c7c12d1b958c7dbf2ca0ac6838f34461
-- Entity: MJ: Meetings | Operation: Delete | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Host Deletable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Host Deletable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Host Deletable Rows]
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
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meetings - Host Deletable Rows */
                    (CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0)
                    AND (@HostUserID = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')))
                )
            )
        )
    )
);
GO
CREATE SECURITY POLICY [${flyway:defaultSchema}].[sp_rls_Meeting]
    ADD FILTER PREDICATE [${flyway:defaultSchema}].[fn_rls_Meeting_read]([HostUserID], [ID]) ON [${flyway:defaultSchema}].[Meeting],
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_Meeting_create]([HostUserID], [ID]) ON [${flyway:defaultSchema}].[Meeting] AFTER INSERT,
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_Meeting_update]([HostUserID], [ID]) ON [${flyway:defaultSchema}].[Meeting] BEFORE UPDATE,
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_Meeting_update]([HostUserID], [ID]) ON [${flyway:defaultSchema}].[Meeting] AFTER UPDATE,
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_Meeting_delete]([HostUserID], [ID]) ON [${flyway:defaultSchema}].[Meeting] BEFORE DELETE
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
              AND (
                  o.name IN (N'fn_rls_Meeting_read', N'fn_rls_Meeting_create', N'fn_rls_Meeting_update', N'fn_rls_Meeting_delete')
                  OR (
                      LEFT(o.name, LEN(N'fn_rls_h_Meeting_')) = N'fn_rls_h_Meeting_'
                      AND (
                          SUBSTRING(o.name, LEN(N'fn_rls_h_Meeting_') + 1, 5) = N'read_'
                          OR SUBSTRING(o.name, LEN(N'fn_rls_h_Meeting_') + 1, 7) IN (N'create_', N'update_', N'delete_')
                      )
                  )
              )
        ), N'')
    FROM sys.security_policies sp
    INNER JOIN sys.schemas sch ON sch.schema_id = sp.schema_id
    WHERE sch.name = N'${flyway:defaultSchema}' AND sp.name = N'sp_rls_Meeting'
);
DECLARE @mj_rls_digest NVARCHAR(64) = LOWER(CONVERT(VARCHAR(64), HASHBYTES('SHA2_256', ISNULL(@mj_rls_payload, N'')), 2));
IF EXISTS (
    SELECT 1 FROM sys.extended_properties ep
    INNER JOIN sys.tables tbl ON tbl.object_id = ep.major_id
    INNER JOIN sys.schemas sch ON sch.schema_id = tbl.schema_id
    WHERE ep.class = 1 AND ep.minor_id = 0 AND ep.name = N'MJ_RLS_IntegrityDigest'
      AND sch.name = N'${flyway:defaultSchema}' AND tbl.name = N'Meeting'
)
    EXEC sys.sp_updateextendedproperty @name = N'MJ_RLS_IntegrityDigest', @value = @mj_rls_digest, @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'Meeting';
ELSE
    EXEC sys.sp_addextendedproperty @name = N'MJ_RLS_IntegrityDigest', @value = @mj_rls_digest, @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'Meeting';
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IDX_RLS_Meeting_HostUserID' AND object_id = OBJECT_ID(N'${flyway:defaultSchema}.Meeting'))
    CREATE NONCLUSTERED INDEX [IDX_RLS_Meeting_HostUserID] ON [${flyway:defaultSchema}].[Meeting] ([HostUserID]);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IDX_RLS_MeetingParticipant_MeetingID_UserID_BannedAt_Role' AND object_id = OBJECT_ID(N'${flyway:defaultSchema}.MeetingParticipant'))
    CREATE NONCLUSTERED INDEX [IDX_RLS_MeetingParticipant_MeetingID_UserID_BannedAt_Role] ON [${flyway:defaultSchema}].[MeetingParticipant] ([MeetingID], [UserID], [BannedAt], [Role]);
GO
-- Native SQL Server RLS enforcement for MJ: Meeting Waiting Room Entries (${flyway:defaultSchema}.MeetingWaitingRoomEntry) [ops: Read, Create, Update, Delete]
-- @mj-rls-rule-hash: e0e32f75f2c61d0b127b9ac0db31ad6faf0266965887fb3132369fee562d06e0
GO
DROP SECURITY POLICY IF EXISTS [${flyway:defaultSchema}].[sp_rls_MeetingWaitingRoomEntry];
GO
DROP FUNCTION IF EXISTS [${flyway:defaultSchema}].[fn_rls_MeetingWaitingRoomEntry_read];
GO
DROP FUNCTION IF EXISTS [${flyway:defaultSchema}].[fn_rls_MeetingWaitingRoomEntry_create];
GO
DROP FUNCTION IF EXISTS [${flyway:defaultSchema}].[fn_rls_MeetingWaitingRoomEntry_update];
GO
DROP FUNCTION IF EXISTS [${flyway:defaultSchema}].[fn_rls_MeetingWaitingRoomEntry_delete];
GO
DECLARE @__mj_drop_rls_h_pass INT = 0;
WHILE @__mj_drop_rls_h_pass < 10
BEGIN
    DECLARE @__mj_drop_rls_h_sql NVARCHAR(MAX) = (
        SELECT STRING_AGG(CAST(N'DROP FUNCTION ' + QUOTENAME(s.name) + N'.' + QUOTENAME(o.name) + N';' AS NVARCHAR(MAX)), CHAR(10))
               WITHIN GROUP (ORDER BY LEN(o.name) ASC, o.name ASC)
        FROM sys.objects o
        INNER JOIN sys.schemas s ON s.schema_id = o.schema_id
        WHERE s.name = N'${flyway:defaultSchema}'
          AND o.type IN ('FN', 'IF', 'TF')
          AND LEFT(o.name, LEN(N'fn_rls_h_MeetingWaitingRoomEntry_')) = N'fn_rls_h_MeetingWaitingRoomEntry_'
          AND (SUBSTRING(o.name, LEN(N'fn_rls_h_MeetingWaitingRoomEntry_') + 1, 5) = N'read_' OR SUBSTRING(o.name, LEN(N'fn_rls_h_MeetingWaitingRoomEntry_') + 1, 7) = N'create_' OR SUBSTRING(o.name, LEN(N'fn_rls_h_MeetingWaitingRoomEntry_') + 1, 7) = N'update_' OR SUBSTRING(o.name, LEN(N'fn_rls_h_MeetingWaitingRoomEntry_') + 1, 7) = N'delete_')
          AND NOT EXISTS (
              SELECT 1
              FROM sys.sql_expression_dependencies d
              WHERE d.referenced_id = o.object_id
                AND d.referencing_id <> o.object_id
                AND d.is_schema_bound_reference = 1
          )
    );
    IF @__mj_drop_rls_h_sql IS NULL OR LEN(@__mj_drop_rls_h_sql) = 0
        BREAK;
    EXEC sys.sp_executesql @__mj_drop_rls_h_sql;
    SET @__mj_drop_rls_h_pass += 1;
END;
GO
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_rls_MeetingWaitingRoomEntry_read](@MeetingID uniqueidentifier, @MeetingParticipantID uniqueidentifier)
RETURNS TABLE
WITH SCHEMABINDING
AS
-- @mj-rls-rule-hash: e0e32f75f2c61d0b127b9ac0db31ad6faf0266965887fb3132369fee562d06e0
-- Entity: MJ: Meeting Waiting Room Entries | Operation: Read | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Readable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Readable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Readable Rows]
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
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meeting Waiting Room Entries - Readable Rows */
                    (CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0)
                    AND ((@MeetingID IN (SELECT [m].[ID] FROM [${flyway:defaultSchema}].[Meeting] [m] WHERE (IS_MEMBER(N'mj_rls_bypass') = 0 AND NOT (CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0) AND ((CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0))) AND ([m].[HostUserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')))) OR @MeetingID IN (SELECT [mp].[MeetingID] FROM [${flyway:defaultSchema}].[MeetingParticipant] [mp] WHERE (IS_MEMBER(N'mj_rls_bypass') = 0 AND NOT (CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0) AND ((CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0))) AND ([mp].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) AND [mp].[Role] IN (N'Host', N'CoHost') AND [mp].[BannedAt] IS NULL)) OR @MeetingParticipantID IN (SELECT [mp2].[ID] FROM [${flyway:defaultSchema}].[MeetingParticipant] [mp2] WHERE (IS_MEMBER(N'mj_rls_bypass') = 0 AND NOT (CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0) AND ((CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0))) AND ([mp2].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) AND [mp2].[BannedAt] IS NULL))))
                )
            )
        )
    )
);
GO
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_rls_MeetingWaitingRoomEntry_create](@MeetingID uniqueidentifier, @MeetingParticipantID uniqueidentifier)
RETURNS TABLE
WITH SCHEMABINDING
AS
-- @mj-rls-rule-hash: e0e32f75f2c61d0b127b9ac0db31ad6faf0266965887fb3132369fee562d06e0
-- Entity: MJ: Meeting Waiting Room Entries | Operation: Create | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Creatable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Creatable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Creatable Rows]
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
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meeting Waiting Room Entries - Creatable Rows */
                    (CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0)
                    AND ((@MeetingID IN (SELECT [m].[ID] FROM [${flyway:defaultSchema}].[Meeting] [m] WHERE (IS_MEMBER(N'mj_rls_bypass') = 0 AND NOT (CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0) AND ((CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0))) AND ([m].[HostUserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')))) OR @MeetingID IN (SELECT [mp].[MeetingID] FROM [${flyway:defaultSchema}].[MeetingParticipant] [mp] WHERE (IS_MEMBER(N'mj_rls_bypass') = 0 AND NOT (CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0) AND ((CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0))) AND ([mp].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) AND [mp].[Role] IN (N'Host', N'CoHost') AND [mp].[BannedAt] IS NULL))))
                )
            )
        )
    )
);
GO
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_rls_MeetingWaitingRoomEntry_update](@MeetingID uniqueidentifier, @MeetingParticipantID uniqueidentifier)
RETURNS TABLE
WITH SCHEMABINDING
AS
-- @mj-rls-rule-hash: e0e32f75f2c61d0b127b9ac0db31ad6faf0266965887fb3132369fee562d06e0
-- Entity: MJ: Meeting Waiting Room Entries | Operation: Update | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Host Writable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Host Writable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Host Writable Rows]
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
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meeting Waiting Room Entries - Host Writable Rows */
                    (CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0)
                    AND ((@MeetingID IN (SELECT [m].[ID] FROM [${flyway:defaultSchema}].[Meeting] [m] WHERE (IS_MEMBER(N'mj_rls_bypass') = 0 AND NOT (CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0) AND ((CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0))) AND ([m].[HostUserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')))) OR @MeetingID IN (SELECT [mp].[MeetingID] FROM [${flyway:defaultSchema}].[MeetingParticipant] [mp] WHERE (IS_MEMBER(N'mj_rls_bypass') = 0 AND NOT (CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0) AND ((CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0))) AND ([mp].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) AND [mp].[Role] IN (N'Host', N'CoHost') AND [mp].[BannedAt] IS NULL))))
                )
            )
        )
    )
);
GO
CREATE OR ALTER FUNCTION [${flyway:defaultSchema}].[fn_rls_MeetingWaitingRoomEntry_delete](@MeetingID uniqueidentifier, @MeetingParticipantID uniqueidentifier)
RETURNS TABLE
WITH SCHEMABINDING
AS
-- @mj-rls-rule-hash: e0e32f75f2c61d0b127b9ac0db31ad6faf0266965887fb3132369fee562d06e0
-- Entity: MJ: Meeting Waiting Room Entries | Operation: Delete | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Host Writable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Host Writable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Host Writable Rows]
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
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meeting Waiting Room Entries - Host Writable Rows */
                    (CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0)
                    AND ((@MeetingID IN (SELECT [m].[ID] FROM [${flyway:defaultSchema}].[Meeting] [m] WHERE (IS_MEMBER(N'mj_rls_bypass') = 0 AND NOT (CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0) AND ((CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0))) AND ([m].[HostUserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')))) OR @MeetingID IN (SELECT [mp].[MeetingID] FROM [${flyway:defaultSchema}].[MeetingParticipant] [mp] WHERE (IS_MEMBER(N'mj_rls_bypass') = 0 AND NOT (CHARINDEX(N',d372ee5d-e56d-472c-b2e7-3d26b81548c1,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0) AND ((CHARINDEX(N',deafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',dfafccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0 OR CHARINDEX(N',e0afccec-6a37-ef11-86d4-000d3a4e707e,', N',' + REPLACE(LOWER(COALESCE(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')), N' ', N'') + N',') > 0))) AND ([mp].[UserID] = TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'mj.user_id')) AND [mp].[Role] IN (N'Host', N'CoHost') AND [mp].[BannedAt] IS NULL))))
                )
            )
        )
    )
);
GO
CREATE SECURITY POLICY [${flyway:defaultSchema}].[sp_rls_MeetingWaitingRoomEntry]
    ADD FILTER PREDICATE [${flyway:defaultSchema}].[fn_rls_MeetingWaitingRoomEntry_read]([MeetingID], [MeetingParticipantID]) ON [${flyway:defaultSchema}].[MeetingWaitingRoomEntry],
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_MeetingWaitingRoomEntry_create]([MeetingID], [MeetingParticipantID]) ON [${flyway:defaultSchema}].[MeetingWaitingRoomEntry] AFTER INSERT,
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_MeetingWaitingRoomEntry_update]([MeetingID], [MeetingParticipantID]) ON [${flyway:defaultSchema}].[MeetingWaitingRoomEntry] BEFORE UPDATE,
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_MeetingWaitingRoomEntry_update]([MeetingID], [MeetingParticipantID]) ON [${flyway:defaultSchema}].[MeetingWaitingRoomEntry] AFTER UPDATE,
    ADD BLOCK PREDICATE [${flyway:defaultSchema}].[fn_rls_MeetingWaitingRoomEntry_delete]([MeetingID], [MeetingParticipantID]) ON [${flyway:defaultSchema}].[MeetingWaitingRoomEntry] BEFORE DELETE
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
              AND (
                  o.name IN (N'fn_rls_MeetingWaitingRoomEntry_read', N'fn_rls_MeetingWaitingRoomEntry_create', N'fn_rls_MeetingWaitingRoomEntry_update', N'fn_rls_MeetingWaitingRoomEntry_delete')
                  OR (
                      LEFT(o.name, LEN(N'fn_rls_h_MeetingWaitingRoomEntry_')) = N'fn_rls_h_MeetingWaitingRoomEntry_'
                      AND (
                          SUBSTRING(o.name, LEN(N'fn_rls_h_MeetingWaitingRoomEntry_') + 1, 5) = N'read_'
                          OR SUBSTRING(o.name, LEN(N'fn_rls_h_MeetingWaitingRoomEntry_') + 1, 7) IN (N'create_', N'update_', N'delete_')
                      )
                  )
              )
        ), N'')
    FROM sys.security_policies sp
    INNER JOIN sys.schemas sch ON sch.schema_id = sp.schema_id
    WHERE sch.name = N'${flyway:defaultSchema}' AND sp.name = N'sp_rls_MeetingWaitingRoomEntry'
);
DECLARE @mj_rls_digest NVARCHAR(64) = LOWER(CONVERT(VARCHAR(64), HASHBYTES('SHA2_256', ISNULL(@mj_rls_payload, N'')), 2));
IF EXISTS (
    SELECT 1 FROM sys.extended_properties ep
    INNER JOIN sys.tables tbl ON tbl.object_id = ep.major_id
    INNER JOIN sys.schemas sch ON sch.schema_id = tbl.schema_id
    WHERE ep.class = 1 AND ep.minor_id = 0 AND ep.name = N'MJ_RLS_IntegrityDigest'
      AND sch.name = N'${flyway:defaultSchema}' AND tbl.name = N'MeetingWaitingRoomEntry'
)
    EXEC sys.sp_updateextendedproperty @name = N'MJ_RLS_IntegrityDigest', @value = @mj_rls_digest, @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'MeetingWaitingRoomEntry';
ELSE
    EXEC sys.sp_addextendedproperty @name = N'MJ_RLS_IntegrityDigest', @value = @mj_rls_digest, @level0type = N'SCHEMA', @level0name = N'${flyway:defaultSchema}', @level1type = N'TABLE', @level1name = N'MeetingWaitingRoomEntry';
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IDX_RLS_Meeting_HostUserID' AND object_id = OBJECT_ID(N'${flyway:defaultSchema}.Meeting'))
    CREATE NONCLUSTERED INDEX [IDX_RLS_Meeting_HostUserID] ON [${flyway:defaultSchema}].[Meeting] ([HostUserID]);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IDX_RLS_MeetingParticipant_MeetingID_UserID_BannedAt_Role' AND object_id = OBJECT_ID(N'${flyway:defaultSchema}.MeetingParticipant'))
    CREATE NONCLUSTERED INDEX [IDX_RLS_MeetingParticipant_MeetingID_UserID_BannedAt_Role] ON [${flyway:defaultSchema}].[MeetingParticipant] ([MeetingID], [UserID], [BannedAt], [Role]);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IDX_RLS_MeetingWaitingRoomEntry_MeetingID_MeetingParticipantID' AND object_id = OBJECT_ID(N'${flyway:defaultSchema}.MeetingWaitingRoomEntry'))
    CREATE NONCLUSTERED INDEX [IDX_RLS_MeetingWaitingRoomEntry_MeetingID_MeetingParticipantID] ON [${flyway:defaultSchema}].[MeetingWaitingRoomEntry] ([MeetingID], [MeetingParticipantID]);
GO

-- =============================================================================
-- spDeleteEntityWithCoreDependencies (Meeting.SourceEntityID polymorphic FK)
-- =============================================================================
CREATE OR ALTER PROC [${flyway:defaultSchema}].[spDeleteEntityWithCoreDependencies]
  @EntityID uniqueidentifier
AS
BEGIN
SET NOCOUNT ON;
SET XACT_ABORT ON;

-- Own the transaction only when the caller has none (CodeGen calls in autocommit; a migration
-- runner may already hold one, and its rollback then covers this proc too).
DECLARE @OwnsTransaction bit = 0;
IF @@TRANCOUNT = 0
BEGIN
    BEGIN TRANSACTION;
    SET @OwnsTransaction = 1;
END

BEGIN TRY

    -- ── Precondition: refuse to start if something not covered by the policy points at this entity ──
    -- @Handled is the policy's delete and null references. A reference marked block
    -- (Entity.ParentID), a core table added after this migration, or an FK from an app schema is
    -- reported here, before anything is deleted.
    DECLARE @blockers nvarchar(max) = N'', @probe nvarchar(max) = N'';

    DECLARE @Handled TABLE (Pair nvarchar(400) PRIMARY KEY);
    INSERT INTO @Handled (Pair) VALUES
      (N'AccessControlRule.EntityID'), (N'ActionExecutionLog.TargetEntityID'),
      (N'AIAgentContextItem.ItemEntityID'),
      (N'AIAgentExample.PrimaryScopeEntityID'),
      (N'AIAgentLearningCycleProposal.AppliedEntityID'),
      (N'AIAgentLearningCycleProposal.PrimaryScopeEntityID'),
      (N'AIAgentLearningCycleProposalSource.SourceEntityID'),
      (N'AIAgentNote.PrimaryScopeEntityID'),
      (N'AIAgentRun.PrimaryScopeEntityID'), (N'AIAgentSession.LinkedEntityID'),
      (N'ApplicationEntity.EntityID'), (N'ArchiveConfigurationEntity.EntityID'),
      (N'ArchiveRunDetail.EntityID'), (N'Artifact.DelegateEntityID'), (N'AuditLog.EntityID'),
      (N'CalendarEventLink.EntityID'),
      (N'ClusterAnalysis.EntityID'), (N'CompanyIntegrationEntityMap.EntityID'),
      (N'CompanyIntegrationRecordMap.EntityID'), (N'CompanyIntegrationRunDetail.EntityID'),
      (N'ContentSource.EntityID'), (N'Conversation.LinkedEntityID'), (N'ConversationDetail.SourceEntityID'), (N'DataContextItem.EntityID'),
      (N'DatasetItem.EntityID'), (N'DuplicateRun.EntityID'), (N'EntityAction.EntityID'),
      (N'EntityAction.ScopeEntityID'), (N'EntityAIAction.EntityID'), (N'EntityAIAction.OutputEntityID'),
      (N'EntityAlternateBaseView.EntityID'), (N'EntityCommunicationMessageType.EntityID'),
      (N'EntityDocument.EntityID'), (N'EntityField.EntityID'), (N'EntityField.RelatedEntityID'),
      (N'EntityFormContribution.EntityID'), (N'EntityFormContribution.RelatedEntityID'),
      (N'EntityAccessPolicy.EntityID'), (N'EntityAccessPolicy.SourceEntityID'),
      (N'EntityFormOverride.EntityID'), (N'EntityIndex.EntityID'), (N'EntityOrganicKey.EntityID'),
      (N'EntityOrganicKeyRelatedEntity.RelatedEntityID'), (N'EntityPermission.EntityID'),
      (N'EntityRecordDocument.EntityID'), (N'EntityRelationship.EntityID'),
      (N'EntityRelationship.RelatedEntityID'), (N'EntitySetting.EntityID'),
      (N'EntityUniqueKey.EntityID'), (N'FeatureValue.EntityID'), (N'FieldSuggestion.EvidenceEntityID'),
      (N'FileEntityRecordLink.EntityID'), (N'FormChromeRule.EntityID'),
      (N'FormChromeRule.RelatedEntityID'), (N'GeneratedCode.LinkedEntityID'),
      (N'GraphEdge.SourceEntityID'), (N'GraphEdge.TargetEntityID'), (N'GraphEdgeTypeEndpoint.EntityID'),
      (N'GraphLink.EntityID'),
      (N'IdentityClaim.EntityID'), (N'IntegrationURLFormat.EntityID'), (N'InteractionLink.EntityID'),
      (N'List.EntityID'), (N'MaterializedResult.GeneratedEntityID'),
      (N'MaterializedResult.SourceEntityID'), (N'Meeting.SourceEntityID'), (N'MetadataOverride.EntityID'), (N'MLModelScoringBinding.TargetEntityID'),
      (N'MLScoringRun.ScopeEntityID'), (N'MLTrainingPipeline.TargetEntityID'),
      (N'NotetakerSession.HostEntityID'), (N'NotetakerSessionParticipant.ParticipantEntityID'), (N'NotetakerType.TargetEntityID'), (N'PrincipalGroupMember.PrincipalHierarchyEntityID'), (N'PrincipalGroupMember.SourceEntityID'), (N'ProcessRunDetail.EntityID'), (N'ProcessRun.EntityID'),
      (N'QueryEntity.EntityID'), (N'QueryField.SourceEntityID'),
      (N'RecommendationItem.DestinationEntityID'), (N'Recommendation.SourceEntityID'),
      (N'RecordAccessGrant.EntityID'), (N'RecordAccessGrant.SourceEntityID'),
      (N'RecordArtifact.EntityID'),
      (N'RecordHierarchyClosure.EntityID'),
      (N'Brand.EntityID'), (N'CommunicationEndpoint.OwnerPrincipalEntityID'),
      (N'EngagementEvent.PrincipalEntityID'), (N'EngagementEvent.SourceEntityID'),
      (N'Graph.ScopeEntityID'), (N'PublicEndpoint.ResourceEntityID'),
      (N'SplitTest.OwnerEntityID'), (N'SplitTestAssignment.EntityID'),
      (N'Visitor.PrincipalEntityID'), (N'WorkflowEnrollment.SubjectEntityID'),
      (N'RecordChange.EntityID'), (N'RecordCloneLogItem.EntityID'), (N'RecordCloneLog.RootEntityID'),
      (N'RecordGeoCode.EntityID'), (N'RecordLink.SourceEntityID'), (N'RecordLink.TargetEntityID'),
      (N'RecordMergeLog.EntityID'), (N'RecordProcess.EntityID'), (N'RecordProcessWatermark.EntityID'),
      (N'ResourceType.CategoryEntityID'), (N'ResourceType.EntityID'),
      (N'RubricEvaluation.ContextEntityID'), (N'RubricEvaluation.SubjectEntityID'),
      (N'ScopedNotificationConfig.PrimaryScopeEntityID'), (N'ScopedPromptConfig.PrimaryScopeEntityID'),
      (N'ScopedPromptPart.PrimaryScopeEntityID'), (N'SearchScopeEntity.EntityID'),
      (N'SignatureRequest.EntityID'), (N'SystemEvent.EntityID'), (N'TaggedItem.EntityID'),
      (N'TagScope.ScopeEntityID'), (N'TemplateParam.EntityID'), (N'TestRun.TargetLogEntityID'),
      (N'Transcript.HostEntityID'), (N'TranscriptSegment.SpeakerEntityID'),
      (N'UserApplicationEntity.EntityID'), (N'UserConnectedAccountBinding.TargetEntityID'), (N'UserFavorite.EntityID'), (N'User.LinkedEntityID'),
      (N'UserRecordLog.EntityID'), (N'UserViewCategory.EntityID'), (N'UserView.EntityID'),
      (N'VersionLabel.EntityID'), (N'VersionLabelItem.EntityID'), (N'WorkActivity.SourceEntityID'),
      (N'CommunicationEndpointPrincipal.EntityID'), (N'CommunicationLog.EntityID'),
      (N'CommunicationPrincipal.EntityID'), (N'CommunicationPrincipalPreference.EntityID'),
      (N'CommunicationSenderType.EntityID'), (N'CommunicationSuppression.EntityID');

    -- FOR XML PATH concatenation is deterministic (the += accumulator idiom is not). Only enabled
    -- NO_ACTION FKs can block the final DELETE; CASCADE / SET NULL / SET DEFAULT and disabled FKs
    -- are cleared or ignored by SQL Server itself.
    SELECT @probe = (
        SELECT DISTINCT
             N' UNION ALL SELECT ''' + REPLACE(SCHEMA_NAME(pt.schema_id) + '.' + pt.name + '.' + pc.name, '''', '''''')
           + N''' WHERE EXISTS (SELECT 1 FROM ' + QUOTENAME(SCHEMA_NAME(pt.schema_id)) + N'.' + QUOTENAME(pt.name)
           + N' WHERE ' + QUOTENAME(pc.name) + N' = @EntityID)'
        FROM sys.foreign_keys fk
        JOIN sys.tables rt ON rt.object_id = fk.referenced_object_id
             AND rt.name = 'Entity' AND SCHEMA_NAME(rt.schema_id) = '${flyway:defaultSchema}'
        JOIN sys.tables pt ON pt.object_id = fk.parent_object_id
        JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
        JOIN sys.columns pc ON pc.object_id = pt.object_id AND pc.column_id = fkc.parent_column_id
        WHERE fk.delete_referential_action = 0
          AND fk.is_disabled = 0
          AND NOT (SCHEMA_NAME(pt.schema_id) = '${flyway:defaultSchema}'
                   AND pt.name + '.' + pc.name IN (SELECT Pair FROM @Handled))
        FOR XML PATH(''), TYPE
    ).value('.', 'nvarchar(max)');

    IF LEN(ISNULL(@probe, N'')) > 0
    BEGIN
        DECLARE @found TABLE (Ref nvarchar(400));
        SET @probe = N'SELECT Ref FROM (SELECT CAST(NULL AS nvarchar(400)) Ref WHERE 1=0' + @probe + N') q;';
        INSERT INTO @found (Ref) EXEC sp_executesql @probe, N'@EntityID uniqueidentifier', @EntityID = @EntityID;

        SELECT @blockers = STUFF((SELECT N', ' + Ref FROM @found ORDER BY Ref FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, N'');

        IF @blockers IS NOT NULL AND @blockers <> N''
        BEGIN
            DECLARE @msg nvarchar(2048) = N'Cannot delete entity ' + CAST(@EntityID AS nvarchar(50))
                + N': rows still reference it through foreign keys this procedure does not clear ('
                + LEFT(@blockers, 1600) + N'). Clear them first. Nothing has been deleted.';
            THROW 50000, @msg, 1;
        END
    END

    -- ── Rows this proc deletes that other rows can reference: capture their IDs up front ──
    -- (Taken before any delete, so every child statement below sees the full parent set.)
    DECLARE @EntityFieldIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityFieldIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = @EntityID;

    DECLARE @EntityIndexIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityIndexIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityIndex] WHERE [EntityID] = @EntityID;

    DECLARE @UserViewIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @UserViewIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[UserView] WHERE [EntityID] = @EntityID;

    DECLARE @UserViewCategoryIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @UserViewCategoryIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[UserViewCategory] WHERE [EntityID] = @EntityID;

    DECLARE @UserViewRunIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @UserViewRunIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[UserViewRun] WHERE [UserViewID] IN (SELECT ID FROM @UserViewIDs);

    DECLARE @ListIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ListIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[List] WHERE [EntityID] = @EntityID;

    DECLARE @CommunicationSuppressionListIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @CommunicationSuppressionListIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CommunicationSuppressionList] WHERE [ListID] IN (SELECT ID FROM @ListIDs);

    DECLARE @EntityDocumentIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityDocumentIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityDocument] WHERE [EntityID] = @EntityID;

    DECLARE @EntityRecordDocumentIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityRecordDocumentIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityRecordDocument]
        WHERE [EntityID] = @EntityID OR [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);

    DECLARE @DuplicateRunIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @DuplicateRunIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[DuplicateRun]
        WHERE [EntityID] = @EntityID OR [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);

    DECLARE @DuplicateRunDetailIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @DuplicateRunDetailIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[DuplicateRunDetail]
        WHERE [DuplicateRunID] IN (SELECT ID FROM @DuplicateRunIDs);

    DECLARE @EntityActionIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @EntityActionIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityAction]
        WHERE [EntityID] = @EntityID OR [ScopeEntityID] = @EntityID;

    DECLARE @AlternateBaseViewIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @AlternateBaseViewIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityAlternateBaseView] WHERE [EntityID] = @EntityID;

    DECLARE @MessageTypeIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @MessageTypeIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityCommunicationMessageType] WHERE [EntityID] = @EntityID;

    -- Communications V2: rows keyed to a record of this entity
    DECLARE @CommsPrincipalIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @CommsPrincipalIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CommunicationPrincipal] WHERE [EntityID] = @EntityID;

    DECLARE @CommsPreferenceIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @CommsPreferenceIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CommunicationPrincipalPreference] WHERE [EntityID] = @EntityID;

    DECLARE @CommsSuppressionIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    -- Only principal-only suppressions go with the entity. A suppression that also names an endpoint
    -- (a hard bounce or spam complaint recorded against a principal) keeps blocking that address.
    INSERT INTO @CommsSuppressionIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CommunicationSuppression]
        WHERE [EntityID] = @EntityID AND [CommunicationEndpointID] IS NULL;

    DECLARE @OrganicKeyIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @OrganicKeyIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[EntityOrganicKey] WHERE [EntityID] = @EntityID;

    DECLARE @IntegrationEntityMapIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @IntegrationEntityMapIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CompanyIntegrationEntityMap] WHERE [EntityID] = @EntityID;

    DECLARE @IntegrationRunDetailIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @IntegrationRunDetailIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[CompanyIntegrationRunDetail] WHERE [EntityID] = @EntityID;

    DECLARE @PipelineIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @PipelineIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingPipeline] WHERE [TargetEntityID] = @EntityID;

    DECLARE @MLModelIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @MLModelIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[MLModel] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs);

    DECLARE @ProcessRunDetailIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ProcessRunDetailIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[ProcessRunDetail] WHERE [EntityID] = @EntityID;

    DECLARE @RecommendationIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RecommendationIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[Recommendation] WHERE [SourceEntityID] = @EntityID;

    DECLARE @RecordCloneLogIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RecordCloneLogIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[RecordCloneLog] WHERE [RootEntityID] = @EntityID;

    DECLARE @RecordMergeLogIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RecordMergeLogIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[RecordMergeLog] WHERE [EntityID] = @EntityID;

    DECLARE @RecordProcessIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RecordProcessIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[RecordProcess] WHERE [EntityID] = @EntityID;

    DECLARE @RubricEvaluationIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @RubricEvaluationIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[RubricEvaluation] WHERE [SubjectEntityID] = @EntityID;

    DECLARE @ResourceTypeIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ResourceTypeIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[ResourceType] WHERE [EntityID] = @EntityID;

    DECLARE @AgentNoteIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @AgentNoteIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[AIAgentNote] WHERE [PrimaryScopeEntityID] = @EntityID;

    DECLARE @AgentExampleIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @AgentExampleIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[AIAgentExample] WHERE [PrimaryScopeEntityID] = @EntityID;

    DECLARE @ScopedPromptPartIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ScopedPromptPartIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[ScopedPromptPart] WHERE [PrimaryScopeEntityID] = @EntityID;

    DECLARE @GraphEdgeIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @GraphEdgeIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[GraphEdge]
        WHERE [SourceEntityID] = @EntityID OR [TargetEntityID] = @EntityID;

    DECLARE @ProposalIDs TABLE (ID uniqueidentifier PRIMARY KEY);
    INSERT INTO @ProposalIDs (ID) SELECT ID FROM [${flyway:defaultSchema}].[AIAgentLearningCycleProposal]
        WHERE [PrimaryScopeEntityID] = @EntityID;

    -- RecordChange can be large, so its doomed set stays a subquery instead of a table variable.

    -- ── Record Access Framework: provenance grants, memberships, closures, and policies (DELETE SourceEntityID before NULL PrincipalHierarchyEntityID) ──
    DELETE FROM [${flyway:defaultSchema}].[RecordAccessGrant] WHERE [EntityID] = @EntityID OR [SourceEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordHierarchyClosure] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[PrincipalGroupMember] WHERE [SourceEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityAccessPolicy] WHERE [EntityID] = @EntityID OR [SourceEntityID] = @EntityID;

    -- ── Nullable references to this entity: cleared, the rows survive ──
    UPDATE [${flyway:defaultSchema}].[PrincipalGroupMember] SET [PrincipalHierarchyEntityID] = NULL WHERE [PrincipalHierarchyEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[ActionExecutionLog] SET [TargetEntityID] = NULL WHERE [TargetEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] SET [AppliedEntityID] = NULL, [AppliedRecordID] = NULL WHERE [AppliedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[AIAgentRun] SET [PrimaryScopeEntityID] = NULL WHERE [PrimaryScopeEntityID] = @EntityID;
    -- CK_AIAgentSession_LinkBinding / CK_Conversation_LinkBinding / CK_Artifact_DelegateBinding: both columns or neither
    UPDATE [${flyway:defaultSchema}].[AIAgentSession] SET [LinkedEntityID] = NULL, [LinkedRecordID] = NULL WHERE [LinkedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[Artifact] SET [DelegateEntityID] = NULL, [DelegateRecordID] = NULL WHERE [DelegateEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[AuditLog] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[ClusterAnalysis] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- CK_CommunicationLog_PrincipalPair: EntityID and RecordID are set together or not at all
    UPDATE [${flyway:defaultSchema}].[CommunicationLog] SET [EntityID] = NULL, [RecordID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[CommunicationSenderType] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[ContentSource] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- CK_Conversation_LinkBinding / CK_Conversation_AnchorLinkBinding: clear LinkedRecordID and anchor columns with LinkedEntityID
    UPDATE [${flyway:defaultSchema}].[Conversation] SET [LinkedEntityID] = NULL, [LinkedRecordID] = NULL, [AnchorType] = NULL, [AnchorKey] = NULL, [AnchorMetadata] = NULL WHERE [LinkedEntityID] = @EntityID;
    -- CK_ConversationDetail_SourcePair: both SourceEntityID and SourceRecordID or neither
    UPDATE [${flyway:defaultSchema}].[ConversationDetail] SET [SourceEntityID] = NULL, [SourceRecordID] = NULL WHERE [SourceEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[DataContextItem] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- Other entities' fields that point AT this entity (#3561)
    UPDATE [${flyway:defaultSchema}].[EntityField] SET [RelatedEntityID] = NULL WHERE [RelatedEntityID] = @EntityID;
    -- CK_FieldSuggestion_EvidencePair: clear EvidenceRecordID and EvidencePassageRef with EvidenceEntityID
    UPDATE [${flyway:defaultSchema}].[FieldSuggestion] SET [EvidenceEntityID] = NULL, [EvidenceRecordID] = NULL, [EvidencePassageRef] = NULL WHERE [EvidenceEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[NotetakerSession] SET [HostEntityID] = NULL, [HostRecordID] = NULL WHERE [HostEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[NotetakerSessionParticipant] SET [ParticipantEntityID] = NULL, [ParticipantRecordID] = NULL WHERE [ParticipantEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[NotetakerType] SET [TargetEntityID] = NULL WHERE [TargetEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[Transcript] SET [HostEntityID] = NULL, [HostRecordID] = NULL WHERE [HostEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[TranscriptSegment] SET [SpeakerEntityID] = NULL, [SpeakerRecordID] = NULL WHERE [SpeakerEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[GeneratedCode] SET [LinkedEntityID] = NULL WHERE [LinkedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[IdentityClaim] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[MaterializedResult] SET [GeneratedEntityID] = NULL WHERE [GeneratedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[MaterializedResult] SET [SourceEntityID] = NULL WHERE [SourceEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[Meeting] SET [SourceEntityID] = NULL, [SourceRecordID] = NULL WHERE [SourceEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[MetadataOverride] SET [EntityID] = NULL, [Status] = N'Orphaned', [ValidationErrorMessage] = N'Target entity was retired.', [LastCoreChangeDetectedAt] = GETUTCDATE() WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[MLModelScoringBinding] SET [TargetEntityID] = NULL WHERE [TargetEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[ProcessRun] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[QueryField] SET [SourceEntityID] = NULL WHERE [SourceEntityID] = @EntityID;
    -- ResourceType references Entity twice; EntityID is a delete (below), CategoryEntityID is cleared (#4483)
    UPDATE [${flyway:defaultSchema}].[ResourceType] SET [CategoryEntityID] = NULL WHERE [CategoryEntityID] = @EntityID;
    -- CK_RubricEvaluation_ContextPair: both columns or neither
    UPDATE [${flyway:defaultSchema}].[RubricEvaluation] SET [ContextEntityID] = NULL, [ContextRecordID] = NULL WHERE [ContextEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[SignatureRequest] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- SystemEvent has a physical FK but no entity, so generated metadata does not list it
    UPDATE [${flyway:defaultSchema}].[SystemEvent] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[TemplateParam] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[TestRun] SET [TargetLogEntityID] = NULL WHERE [TargetLogEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[User] SET [LinkedEntityID] = NULL WHERE [LinkedEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[VersionLabel] SET [EntityID] = NULL WHERE [EntityID] = @EntityID;
    -- CK_WorkActivity_SourcePair: both SourceEntityID and SourceRecordID or neither
    UPDATE [${flyway:defaultSchema}].[WorkActivity] SET [SourceEntityID] = NULL, [SourceRecordID] = NULL WHERE [SourceEntityID] = @EntityID;

    -- ── Nullable references to rows deleted below: cleared first ──
    UPDATE [${flyway:defaultSchema}].[AIAgentNote] SET [ConsolidatedIntoNoteID] = NULL WHERE [ConsolidatedIntoNoteID] IN (SELECT ID FROM @AgentNoteIDs);
    UPDATE [${flyway:defaultSchema}].[AIAgentNote] SET [OriginProposalID] = NULL WHERE [OriginProposalID] IN (SELECT ID FROM @ProposalIDs);
    UPDATE [${flyway:defaultSchema}].[AISkill] SET [OriginProposalID] = NULL WHERE [OriginProposalID] IN (SELECT ID FROM @ProposalIDs);
    UPDATE [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] SET [SupersedesProposalID] = NULL WHERE [SupersedesProposalID] IN (SELECT ID FROM @ProposalIDs);
    UPDATE [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] SET [AppliedNoteID] = NULL WHERE [AppliedNoteID] IN (SELECT ID FROM @AgentNoteIDs);
    UPDATE [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] SET [AppliedGraphEdgeID] = NULL WHERE [AppliedGraphEdgeID] IN (SELECT ID FROM @GraphEdgeIDs);
    UPDATE [${flyway:defaultSchema}].[ErrorLog] SET [CompanyIntegrationRunDetailID] = NULL WHERE [CompanyIntegrationRunDetailID] IN (SELECT ID FROM @IntegrationRunDetailIDs);
    UPDATE [${flyway:defaultSchema}].[ActionExecutionLog] SET [EntityActionID] = NULL WHERE [EntityActionID] IN (SELECT ID FROM @EntityActionIDs);
    UPDATE [${flyway:defaultSchema}].[EntityCommunicationMessageType] SET [CommunicationPrincipalID] = NULL WHERE [CommunicationPrincipalID] IN (SELECT ID FROM @CommsPrincipalIDs);
    UPDATE [${flyway:defaultSchema}].[EntityAlternateBaseView] SET [ParentID] = NULL WHERE [ParentID] IN (SELECT ID FROM @AlternateBaseViewIDs);
    UPDATE [${flyway:defaultSchema}].[QueryEntity] SET [AlternateBaseViewID] = NULL WHERE [AlternateBaseViewID] IN (SELECT ID FROM @AlternateBaseViewIDs);
    UPDATE [${flyway:defaultSchema}].[ContentSource] SET [EntityDocumentID] = NULL WHERE [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);
    UPDATE [${flyway:defaultSchema}].[ContentItem] SET [EntityRecordDocumentID] = NULL WHERE [EntityRecordDocumentID] IN (SELECT ID FROM @EntityRecordDocumentIDs);
    UPDATE [${flyway:defaultSchema}].[DuplicateRun] SET [SourceListID] = NULL WHERE [SourceListID] IN (SELECT ID FROM @ListIDs);
    UPDATE [${flyway:defaultSchema}].[RecordProcess] SET [ScopeListID] = NULL WHERE [ScopeListID] IN (SELECT ID FROM @ListIDs);
    UPDATE [${flyway:defaultSchema}].[CommunicationSuppression] SET [CommunicationSuppressionListID] = NULL WHERE [CommunicationSuppressionListID] IN (SELECT ID FROM @CommunicationSuppressionListIDs);
    UPDATE [${flyway:defaultSchema}].[SplitTest] SET [HoldoutListID] = NULL WHERE [HoldoutListID] IN (SELECT ID FROM @ListIDs);
    UPDATE [${flyway:defaultSchema}].[SplitTestVariant] SET [TargetListID] = NULL WHERE [TargetListID] IN (SELECT ID FROM @ListIDs);
    UPDATE [${flyway:defaultSchema}].[WorkflowEnrollment] SET [SourceListID] = NULL WHERE [SourceListID] IN (SELECT ID FROM @ListIDs);
    UPDATE [${flyway:defaultSchema}].[MLTrainingRun] SET [ResultingModelID] = NULL WHERE [ResultingModelID] IN (SELECT ID FROM @MLModelIDs);
    UPDATE [${flyway:defaultSchema}].[FeatureValue] SET [ProcessRunDetailID] = NULL WHERE [ProcessRunDetailID] IN (SELECT ID FROM @ProcessRunDetailIDs);
    UPDATE [${flyway:defaultSchema}].[RecordChange] SET [RestoredFromID] = NULL
        WHERE [RestoredFromID] IN (SELECT ID FROM [${flyway:defaultSchema}].[RecordChange] WHERE [EntityID] = @EntityID);
    UPDATE [${flyway:defaultSchema}].[DuplicateRunDetailMatch] SET [RecordMergeLogID] = NULL WHERE [RecordMergeLogID] IN (SELECT ID FROM @RecordMergeLogIDs);
    UPDATE [${flyway:defaultSchema}].[FeatureValueCache] SET [RecordProcessID] = NULL WHERE [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    UPDATE [${flyway:defaultSchema}].[MLModelScoringBinding] SET [RecordProcessID] = NULL WHERE [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    UPDATE [${flyway:defaultSchema}].[ProcessRun] SET [RecordProcessID] = NULL WHERE [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    UPDATE [${flyway:defaultSchema}].[MagicLinkInvite] SET [ResourceTypeID] = NULL WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    UPDATE [${flyway:defaultSchema}].[UserNotification] SET [ResourceTypeID] = NULL WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    UPDATE [${flyway:defaultSchema}].[RubricEvaluation] SET [SupersedesEvaluationID] = NULL WHERE [SupersedesEvaluationID] IN (SELECT ID FROM @RubricEvaluationIDs);
    UPDATE [${flyway:defaultSchema}].[UserView] SET [CategoryID] = NULL WHERE [CategoryID] IN (SELECT ID FROM @UserViewCategoryIDs);
    UPDATE [${flyway:defaultSchema}].[UserViewCategory] SET [ParentID] = NULL WHERE [ParentID] IN (SELECT ID FROM @UserViewCategoryIDs);
    UPDATE [${flyway:defaultSchema}].[DataContextItem] SET [ViewID] = NULL WHERE [ViewID] IN (SELECT ID FROM @UserViewIDs);
    UPDATE [${flyway:defaultSchema}].[EntityRelationship] SET [DisplayUserViewID] = NULL WHERE [DisplayUserViewID] IN (SELECT ID FROM @UserViewIDs);
    UPDATE [${flyway:defaultSchema}].[List] SET [SourceViewID] = NULL WHERE [SourceViewID] IN (SELECT ID FROM @UserViewIDs);
    UPDATE [${flyway:defaultSchema}].[RecordProcess] SET [ScopeViewID] = NULL WHERE [ScopeViewID] IN (SELECT ID FROM @UserViewIDs);

    -- ── Deletes, children before parents ──

    -- Entity fields and indexes: values, permissions, and index fields first; EntityField rows go last, just before Entity
    DELETE FROM [${flyway:defaultSchema}].[EntityFieldValue] WHERE [EntityFieldID] IN (SELECT ID FROM @EntityFieldIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityFieldPermission] WHERE [EntityFieldID] IN (SELECT ID FROM @EntityFieldIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityIndexField]
        WHERE [EntityFieldID] IN (SELECT ID FROM @EntityFieldIDs)
           OR [EntityIndexID] IN (SELECT ID FROM @EntityIndexIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityIndex] WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[QueryField] SET [SourceEntityFieldID] = NULL WHERE [SourceEntityFieldID] IN (SELECT ID FROM @EntityFieldIDs);

    -- Saved-view run history
    DELETE FROM [${flyway:defaultSchema}].[UserViewRunDetail] WHERE [UserViewRunID] IN (SELECT ID FROM @UserViewRunIDs);
    DELETE FROM [${flyway:defaultSchema}].[UserViewRun] WHERE [UserViewID] IN (SELECT ID FROM @UserViewIDs);

    -- Lists
    DELETE FROM [${flyway:defaultSchema}].[ListDetail] WHERE [ListID] IN (SELECT ID FROM @ListIDs);
    DELETE FROM [${flyway:defaultSchema}].[ListInvitation] WHERE [ListID] IN (SELECT ID FROM @ListIDs);
    DELETE FROM [${flyway:defaultSchema}].[ListShare] WHERE [ListID] IN (SELECT ID FROM @ListIDs);
    DELETE FROM [${flyway:defaultSchema}].[CommunicationSuppressionList] WHERE [ListID] IN (SELECT ID FROM @ListIDs);
    DELETE FROM [${flyway:defaultSchema}].[List] WHERE [EntityID] = @EntityID;

    -- Duplicate detection (a run is tied to the entity directly or through its entity document)
    DELETE FROM [${flyway:defaultSchema}].[DuplicateRunDetailMatch] WHERE [DuplicateRunDetailID] IN (SELECT ID FROM @DuplicateRunDetailIDs);
    DELETE FROM [${flyway:defaultSchema}].[DuplicateRunDetail] WHERE [DuplicateRunID] IN (SELECT ID FROM @DuplicateRunIDs);
    DELETE FROM [${flyway:defaultSchema}].[DuplicateRun] WHERE [EntityID] = @EntityID OR [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);

    -- Entity documents
    DELETE FROM [${flyway:defaultSchema}].[EntityDocumentRun] WHERE [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityDocumentSetting] WHERE [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityRecordDocument] WHERE [EntityID] = @EntityID OR [EntityDocumentID] IN (SELECT ID FROM @EntityDocumentIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityDocument] WHERE [EntityID] = @EntityID;

    -- Entity actions (on this entity, or scoped to one of its records)
    DELETE FROM [${flyway:defaultSchema}].[EntityActionFilter] WHERE [EntityActionID] IN (SELECT ID FROM @EntityActionIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityActionInvocation] WHERE [EntityActionID] IN (SELECT ID FROM @EntityActionIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityActionParam] WHERE [EntityActionID] IN (SELECT ID FROM @EntityActionIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityAction] WHERE [EntityID] = @EntityID OR [ScopeEntityID] = @EntityID;

    -- Communication message types
    DELETE FROM [${flyway:defaultSchema}].[EntityCommunicationField] WHERE [EntityCommunicationMessageTypeID] IN (SELECT ID FROM @MessageTypeIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityCommunicationMessageType] WHERE [EntityID] = @EntityID;

    -- Communications V2. Preferences and principal-only suppressions record a choice made by a
    -- record of this entity, so they go with it, and so do the consent audit rows that point at
    -- them (an audit row must reference exactly one of the two: CK_CommunicationConsentAuditLog_OneSubject).
    -- A suppression that also names an endpoint is kept, with its principal link cleared, so the
    -- address stays blocked; its consent audit rows are kept with it.
    -- trgCommunicationConsentAuditLog_AppendOnly refuses audit deletes unless this session key is set.
    EXEC sp_set_session_context @key = N'MJ.CommsAuditErase', @value = 1;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationConsentAuditLog]
        WHERE [CommunicationPrincipalPreferenceID] IN (SELECT ID FROM @CommsPreferenceIDs)
           OR [CommunicationSuppressionID] IN (SELECT ID FROM @CommsSuppressionIDs);
    EXEC sp_set_session_context @key = N'MJ.CommsAuditErase', @value = NULL;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationPrincipalPreference] WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[CommunicationSuppression] SET [EntityID] = NULL, [RecordID] = NULL
        WHERE [EntityID] = @EntityID AND [CommunicationEndpointID] IS NOT NULL;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationSuppression] WHERE [EntityID] = @EntityID AND [CommunicationEndpointID] IS NULL;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationEndpointPrincipal] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[CommunicationPrincipal] WHERE [EntityID] = @EntityID;

    -- Organic keys
    DELETE FROM [${flyway:defaultSchema}].[EntityOrganicKeyRelatedEntity] WHERE [RelatedEntityID] = @EntityID OR [EntityOrganicKeyID] IN (SELECT ID FROM @OrganicKeyIDs);
    DELETE FROM [${flyway:defaultSchema}].[EntityOrganicKey] WHERE [EntityID] = @EntityID;

    -- Company integrations
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationFieldMap] WHERE [EntityMapID] IN (SELECT ID FROM @IntegrationEntityMapIDs);
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationSyncWatermark] WHERE [EntityMapID] IN (SELECT ID FROM @IntegrationEntityMapIDs);
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationEntityMap] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationRecordMap] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[CompanyIntegrationRunDetail] WHERE [EntityID] = @EntityID;

    -- ML pipelines targeting this entity, their models, runs and scoring bindings
    UPDATE [${flyway:defaultSchema}].[MLModelPublishRecord] SET [SignOffID] = NULL WHERE [SignOffID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLModelPublishRecord] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs) OR ([ModelID] IS NULL AND [TrainingRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs))));
    UPDATE [${flyway:defaultSchema}].[MLModelPublishRecord] SET [ReplacesModelID] = NULL WHERE [ReplacesModelID] IN (SELECT ID FROM @MLModelIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLModelPublishRecord] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs) OR ([ModelID] IS NULL AND [TrainingRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs)));
    UPDATE [${flyway:defaultSchema}].[MLModelPublishRecord] SET [TrainingRunID] = NULL WHERE [TrainingRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    UPDATE [${flyway:defaultSchema}].[MLModel] SET [TrainingRunID] = NULL WHERE [TrainingRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    UPDATE [${flyway:defaultSchema}].[MLModel] SET [TrainingSnapshotID] = NULL WHERE [TrainingSnapshotID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingSnapshot] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [Source] = N'Model' AND [MLModelID] IN (SELECT ID FROM @MLModelIDs);
    UPDATE [${flyway:defaultSchema}].[FeatureValue] SET [MLModelID] = NULL WHERE [MLModelID] IN (SELECT ID FROM @MLModelIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLOutputBinding] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs);
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [MLScoringRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLScoringRun] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs));
    DELETE FROM [${flyway:defaultSchema}].[MLScoringRun] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs);
    UPDATE [${flyway:defaultSchema}].[MLScoringRun] SET [MLModelScoringBindingID] = NULL WHERE [MLModelScoringBindingID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLModelScoringBinding] WHERE [MLTrainingPipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[MLMonitoringResult] WHERE [ModelID] IN (SELECT ID FROM @MLModelIDs);
    UPDATE [${flyway:defaultSchema}].[MLMonitoringResult] SET [ChallengerRunID] = NULL WHERE [ChallengerRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [MLModelScoringBindingID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLModelScoringBinding] WHERE [MLTrainingPipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[MLModelScoringBinding] WHERE [MLTrainingPipelineID] IN (SELECT ID FROM @PipelineIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLTrainingRun] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLModel] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs);
    UPDATE [${flyway:defaultSchema}].[MLTrainingRun] SET [TrainingSnapshotID] = NULL WHERE [TrainingSnapshotID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLTrainingSnapshot] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs));
    DELETE FROM [${flyway:defaultSchema}].[MLTrainingSnapshot] WHERE [PipelineID] IN (SELECT ID FROM @PipelineIDs);
    DELETE FROM [${flyway:defaultSchema}].[MLTrainingPipeline] WHERE [TargetEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [MLScoringRunID] IN (SELECT ID FROM [${flyway:defaultSchema}].[MLScoringRun] WHERE [ScopeEntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[MLScoringRun] WHERE [ScopeEntityID] = @EntityID;

    -- Record processes and feature values
    DELETE FROM [${flyway:defaultSchema}].[FeatureValue] WHERE [EntityID] = @EntityID OR [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    DELETE FROM [${flyway:defaultSchema}].[FeaturePipelineVersion] WHERE [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    DELETE FROM [${flyway:defaultSchema}].[RecordProcessWatermark] WHERE [EntityID] = @EntityID OR [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
    DELETE FROM [${flyway:defaultSchema}].[RecordProcess] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ProcessRunDetail] WHERE [EntityID] = @EntityID;

    -- Recommendations
    DELETE FROM [${flyway:defaultSchema}].[RecommendationItem] WHERE [DestinationEntityID] = @EntityID OR [RecommendationID] IN (SELECT ID FROM @RecommendationIDs);
    DELETE FROM [${flyway:defaultSchema}].[Recommendation] WHERE [SourceEntityID] = @EntityID;

    -- Record history: version labels, changes, clone and merge logs
    DELETE FROM [${flyway:defaultSchema}].[VersionLabelItem] WHERE [EntityID] = @EntityID
        OR [RecordChangeID] IN (SELECT ID FROM [${flyway:defaultSchema}].[RecordChange] WHERE [EntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[RecordChange] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordCloneLogItem] WHERE [EntityID] = @EntityID OR [RecordCloneLogID] IN (SELECT ID FROM @RecordCloneLogIDs);
    DELETE FROM [${flyway:defaultSchema}].[RecordCloneLog] WHERE [RootEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordMergeDeletionLog] WHERE [RecordMergeLogID] IN (SELECT ID FROM @RecordMergeLogIDs);
    DELETE FROM [${flyway:defaultSchema}].[RecordMergeLog] WHERE [EntityID] = @EntityID;

    -- Rubric evaluations of this entity's records
    DELETE FROM [${flyway:defaultSchema}].[RubricEvaluationScore] WHERE [EvaluationID] IN (SELECT ID FROM @RubricEvaluationIDs);
    DELETE FROM [${flyway:defaultSchema}].[RubricEvaluation] WHERE [SubjectEntityID] = @EntityID;

    -- Resource types for this entity, with their links, permissions and workspace items
    DELETE FROM [${flyway:defaultSchema}].[ResourceLink] WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    DELETE FROM [${flyway:defaultSchema}].[ResourcePermission] WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    DELETE FROM [${flyway:defaultSchema}].[WorkspaceItem] WHERE [ResourceTypeID] IN (SELECT ID FROM @ResourceTypeIDs);
    DELETE FROM [${flyway:defaultSchema}].[ResourceType] WHERE [EntityID] = @EntityID;

    -- AI memory context items, proposal sources, note sources, and scoped learning proposals
    DELETE FROM [${flyway:defaultSchema}].[AIAgentContextItem]
        WHERE [ItemEntityID] = @EntityID
           OR [AgentNoteID] IN (SELECT ID FROM @AgentNoteIDs)
           OR [AgentExampleID] IN (SELECT ID FROM @AgentExampleIDs)
           OR [ScopedPromptPartID] IN (SELECT ID FROM @ScopedPromptPartIDs);
    DELETE FROM [${flyway:defaultSchema}].[AIAgentLearningCycleProposalSource]
        WHERE [SourceEntityID] = @EntityID
           OR [ProposalID] IN (SELECT ID FROM @ProposalIDs)
           OR [SourceNoteID] IN (SELECT ID FROM @AgentNoteIDs)
           OR [SourceGraphEdgeID] IN (SELECT ID FROM @GraphEdgeIDs);
    DELETE FROM [${flyway:defaultSchema}].[AIAgentNoteSource]
        WHERE [NoteID] IN (SELECT ID FROM @AgentNoteIDs)
           OR [SourceNoteID] IN (SELECT ID FROM @AgentNoteIDs);
    DELETE FROM [${flyway:defaultSchema}].[AIAgentProposalBlindReview]
        WHERE [ProposalID] IN (SELECT ID FROM @ProposalIDs);
    DELETE FROM [${flyway:defaultSchema}].[AIAgentLearningCycleProposal] WHERE [PrimaryScopeEntityID] = @EntityID;

    -- Scope columns whose NULL means "global": delete rather than widen the scope
    DELETE FROM [${flyway:defaultSchema}].[AIAgentNote] WHERE [PrimaryScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[AIAgentExample] WHERE [PrimaryScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ScopedNotificationConfig] WHERE [PrimaryScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ScopedPromptConfig] WHERE [PrimaryScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ScopedPromptPart] WHERE [PrimaryScopeEntityID] = @EntityID;

    -- Datasets: bump the parent so cached datasets refresh, then drop the item
    UPDATE [${flyway:defaultSchema}].[Dataset] SET [__mj_UpdatedAt] = GETUTCDATE()
        WHERE [ID] IN (SELECT [DatasetID] FROM [${flyway:defaultSchema}].[DatasetItem] WHERE [EntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[DatasetItem] WHERE [EntityID] = @EntityID;

    -- Saved views, then their categories (UserView.CategoryID was cleared above)
    DELETE FROM [${flyway:defaultSchema}].[UserView] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserViewCategory] WHERE [EntityID] = @EntityID;

    -- Rows with no dependents of their own
    DELETE FROM [${flyway:defaultSchema}].[AccessControlRule] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ArchiveConfigurationEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[ArchiveRunDetail] WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[NotetakerSession] SET [CalendarEventLinkID] = NULL WHERE [CalendarEventLinkID] IN (SELECT [ID] FROM [${flyway:defaultSchema}].[CalendarEventLink] WHERE [EntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[CalendarEventLink] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityAIAction] WHERE [EntityID] = @EntityID OR [OutputEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityAlternateBaseView] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityFormContribution] WHERE [EntityID] = @EntityID OR [RelatedEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityFormOverride] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityPermission] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [EntityID] = @EntityID OR [RelatedEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntitySetting] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[EntityUniqueKey] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[FileEntityRecordLink] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[FormChromeRule] WHERE [EntityID] = @EntityID OR [RelatedEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[GraphEdge] WHERE [SourceEntityID] = @EntityID OR [TargetEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[GraphEdgeTypeEndpoint] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[GraphLink] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[IntegrationURLFormat] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[InteractionLink] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[QueryEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordArtifact] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordGeoCode] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[RecordLink] WHERE [SourceEntityID] = @EntityID OR [TargetEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[SearchScopeEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[TaggedItem] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[TagScope] WHERE [ScopeEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserApplicationEntity] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserConnectedAccountBinding] WHERE [TargetEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserFavorite] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[UserRecordLog] WHERE [EntityID] = @EntityID;

    -- Marketing Core Primitives & MJ Pages
    UPDATE [${flyway:defaultSchema}].[Brand] SET [EntityID] = NULL, [RecordID] = NULL WHERE [EntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[CommunicationEndpoint] SET [OwnerPrincipalEntityID] = NULL, [OwnerPrincipalRecordID] = NULL WHERE [OwnerPrincipalEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[EngagementEvent] SET [PrincipalEntityID] = NULL, [PrincipalRecordID] = NULL WHERE [PrincipalEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[EngagementEvent] SET [SourceEntityID] = NULL, [SourceRecordID] = NULL WHERE [SourceEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[Graph] SET [ScopeEntityID] = NULL, [ScopeRecordID] = NULL WHERE [ScopeEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[SplitTest] SET [OwnerEntityID] = NULL, [OwnerRecordID] = NULL WHERE [OwnerEntityID] = @EntityID;
    UPDATE [${flyway:defaultSchema}].[Visitor] SET [PrincipalEntityID] = NULL, [PrincipalRecordID] = NULL WHERE [PrincipalEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[PublicEndpoint] WHERE [ResourceEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[SplitTestAssignment] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[WorkflowEnrollment] WHERE [SubjectEntityID] = @EntityID;

    -- The entity's own fields, then the entity
    DELETE FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[Entity] WHERE [ID] = @EntityID;

    IF @OwnsTransaction = 1 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
    -- Never leave the audit-erase key set on a pooled connection.
    EXEC sp_set_session_context @key = N'MJ.CommsAuditErase', @value = NULL;
    IF @OwnsTransaction = 1 AND @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH
END
GO
