-- =============================================================================
-- MemberJunction Unified Multi-Account Availability, Governed AI Agent
-- Scheduling & MJ Pages Public/Team Booking Links (/book/{profile}/{event})
--
-- Target file: migrations/v6/V202612300205__v6.3.x__Unified_Scheduling_And_Booking.sql
-- Paired PG:   migrations-pg/v6/V202612300205__v6.3.x__Unified_Scheduling_And_Booking.pg.sql
--              (generated deterministically via `mj migrate convert --split --bake-codegen`)
--
-- Scope (Lean 7-Table Core Scheduling & Booking Schema):
--   1. CalendarAvailabilityAccount      (MJ: Calendar Availability Accounts)
--   2. CalendarAvailabilityProjection   (MJ: Calendar Availability Projections — zero-title stored busy projection)
--   3. AvailabilitySchedule             (MJ: Availability Schedules)
--   4. SchedulingHostPool               (MJ: Scheduling Host Pools)
--   5. SchedulingHostPoolMember         (MJ: Scheduling Host Pool Members — explicit per-host consent + policy revision)
--   6. SchedulingEventType              (MJ: Scheduling Event Types — /book/{profile}/{event})
--   7. SchedulingBooking                (MJ: Scheduling Bookings — atomic holds, DST anchors, risk verification, rev-bound tokens)
--   8. PublicEndpoint.ResourceType      CHECK extended to include 'Booking'
--
-- Conventions (migrations/CLAUDE.md):
--   * Plain DDL + sp_addextendedproperty only (no existence guards).
--   * Every NVARCHAR column declares COLLATE SQL_Latin1_General_CP1_CI_AS.
--   * __mj_CreatedAt / __mj_UpdatedAt and single-column FK indexes are owned by CodeGen.
-- =============================================================================

-- 1. CalendarAvailabilityAccount (MJ: Calendar Availability Accounts)
CREATE TABLE [${flyway:defaultSchema}].[CalendarAvailabilityAccount] (
    [ID]                      UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_CalendarAvailabilityAccount_ID] DEFAULT (NEWSEQUENTIALID()),
    [OwnerUserID]             UNIQUEIDENTIFIER NOT NULL,
    [UserConnectedAccountID]  UNIQUEIDENTIFIER NULL,
    [InboxAccountID]          UNIQUEIDENTIFIER NULL,
    [ProviderKey]             NVARCHAR(64) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_CalendarAvailabilityAccount_ProviderKey] DEFAULT (N'LocalJson'),
    [AccountIdentifier]       NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [CalendarID]              NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_CalendarAvailabilityAccount_CalendarID] DEFAULT (N'primary'),
    [DisplayName]             NVARCHAR(200) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [IncludeInFreeBusy]       BIT NOT NULL
        CONSTRAINT [DF_CalendarAvailabilityAccount_IncludeInFreeBusy] DEFAULT (1),
    [AvailabilityScope]       NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_CalendarAvailabilityAccount_AvailabilityScope] DEFAULT (N'Both'),
    [ConflictCheckOnly]       BIT NOT NULL
        CONSTRAINT [DF_CalendarAvailabilityAccount_ConflictCheckOnly] DEFAULT (0),
    [IsDefaultWriteTarget]    BIT NOT NULL
        CONSTRAINT [DF_CalendarAvailabilityAccount_IsDefaultWriteTarget] DEFAULT (0),
    [BlockTentative]          BIT NOT NULL
        CONSTRAINT [DF_CalendarAvailabilityAccount_BlockTentative] DEFAULT (1),
    [BlockWorkingElsewhere]   BIT NOT NULL
        CONSTRAINT [DF_CalendarAvailabilityAccount_BlockWorkingElsewhere] DEFAULT (0),
    [ShadowSyncConfigJSON]    NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [HealthStatus]            NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_CalendarAvailabilityAccount_HealthStatus] DEFAULT (N'Healthy'),
    [LastSyncedAt]            DATETIMEOFFSET NULL,
    [Status]                  NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_CalendarAvailabilityAccount_Status] DEFAULT (N'Active'),
    CONSTRAINT [PK_CalendarAvailabilityAccount] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_CalendarAvailabilityAccount_Owner_Acct_Cal]
        UNIQUE ([OwnerUserID], [ProviderKey], [AccountIdentifier], [CalendarID]),
    CONSTRAINT [FK_CalendarAvailabilityAccount_OwnerUser]
        FOREIGN KEY ([OwnerUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [FK_CalendarAvailabilityAccount_UserConnectedAccount]
        FOREIGN KEY ([UserConnectedAccountID]) REFERENCES [${flyway:defaultSchema}].[UserConnectedAccount]([ID]),
    CONSTRAINT [FK_CalendarAvailabilityAccount_InboxAccount]
        FOREIGN KEY ([InboxAccountID]) REFERENCES [${flyway:defaultSchema}].[InboxAccount]([ID]),
    CONSTRAINT [CK_CalendarAvailabilityAccount_ProviderKey]
        CHECK ([ProviderKey] IN (N'MSGraph', N'Google', N'CalDAV', N'LocalJson')),
    CONSTRAINT [CK_CalendarAvailabilityAccount_AvailabilityScope]
        CHECK ([AvailabilityScope] IN (N'Both', N'PublicOnly', N'OwnerOnly')),
    CONSTRAINT [CK_CalendarAvailabilityAccount_HealthStatus]
        CHECK ([HealthStatus] IN (N'Healthy', N'Stale', N'TokenExpired', N'Error')),
    CONSTRAINT [CK_CalendarAvailabilityAccount_Status]
        CHECK ([Status] IN (N'Active', N'Paused', N'Disconnected')),
    CONSTRAINT [CK_CalendarAvailabilityAccount_ConflictOnlyWrite]
        CHECK ([ConflictCheckOnly] = 0 OR [IsDefaultWriteTarget] = 0)
);
GO

-- 2. CalendarAvailabilityProjection (MJ: Calendar Availability Projections)
CREATE TABLE [${flyway:defaultSchema}].[CalendarAvailabilityProjection] (
    [ID]                     UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_CalendarAvailabilityProjection_ID] DEFAULT (NEWSEQUENTIALID()),
    [OwnerUserID]            UNIQUEIDENTIFIER NOT NULL,
    [AvailabilityAccountID]  UNIQUEIDENTIFIER NOT NULL,
    [StartAt]                DATETIMEOFFSET NOT NULL,
    [EndAt]                  DATETIMEOFFSET NOT NULL,
    [BusyStatus]             NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_CalendarAvailabilityProjection_BusyStatus] DEFAULT (N'Busy'),
    [AvailabilityScope]      NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_CalendarAvailabilityProjection_AvailabilityScope] DEFAULT (N'Both'),
    [SourceHash]             NVARCHAR(64) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [ProjectedAt]            DATETIMEOFFSET NOT NULL
        CONSTRAINT [DF_CalendarAvailabilityProjection_ProjectedAt] DEFAULT (GETUTCDATE()),
    CONSTRAINT [PK_CalendarAvailabilityProjection] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_CalendarAvailabilityProjection_Acct_Source]
        UNIQUE ([AvailabilityAccountID], [SourceHash]),
    CONSTRAINT [FK_CalendarAvailabilityProjection_OwnerUser]
        FOREIGN KEY ([OwnerUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [FK_CalendarAvailabilityProjection_AvailabilityAccount]
        FOREIGN KEY ([AvailabilityAccountID]) REFERENCES [${flyway:defaultSchema}].[CalendarAvailabilityAccount]([ID]) ON DELETE CASCADE,
    CONSTRAINT [CK_CalendarAvailabilityProjection_BusyStatus]
        CHECK ([BusyStatus] IN (N'Busy', N'Tentative', N'OOO', N'Unverified')),
    CONSTRAINT [CK_CalendarAvailabilityProjection_AvailabilityScope]
        CHECK ([AvailabilityScope] IN (N'Both', N'PublicOnly', N'OwnerOnly')),
    CONSTRAINT [CK_CalendarAvailabilityProjection_Window]
        CHECK ([EndAt] > [StartAt])
);
GO

CREATE NONCLUSTERED INDEX [IX_CalendarAvailabilityProjection_Owner_Window]
    ON [${flyway:defaultSchema}].[CalendarAvailabilityProjection] ([OwnerUserID], [StartAt], [EndAt]);
GO

-- 3. AvailabilitySchedule (MJ: Availability Schedules)
CREATE TABLE [${flyway:defaultSchema}].[AvailabilitySchedule] (
    [ID]                  UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_AvailabilitySchedule_ID] DEFAULT (NEWSEQUENTIALID()),
    [OwnerUserID]         UNIQUEIDENTIFIER NOT NULL,
    [Name]                NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [TimeZone]            NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_AvailabilitySchedule_TimeZone] DEFAULT (N'America/Chicago'),
    [WeekStartsOn]        TINYINT NOT NULL
        CONSTRAINT [DF_AvailabilitySchedule_WeekStartsOn] DEFAULT (0),
    [IsDefault]           BIT NOT NULL
        CONSTRAINT [DF_AvailabilitySchedule_IsDefault] DEFAULT (0),
    [MaxBookingsPerDay]   INT NULL,
    [MaxBookingsPerWeek]  INT NULL,
    [WeeklyWindowsJSON]   NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [DateOverridesJSON]   NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Status]              NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_AvailabilitySchedule_Status] DEFAULT (N'Active'),
    CONSTRAINT [PK_AvailabilitySchedule] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_AvailabilitySchedule_Owner_Name]
        UNIQUE ([OwnerUserID], [Name]),
    CONSTRAINT [FK_AvailabilitySchedule_OwnerUser]
        FOREIGN KEY ([OwnerUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [CK_AvailabilitySchedule_WeekStartsOn]
        CHECK ([WeekStartsOn] >= 0 AND [WeekStartsOn] <= 6),
    CONSTRAINT [CK_AvailabilitySchedule_MaxBookingsPerDay]
        CHECK ([MaxBookingsPerDay] > 0),
    CONSTRAINT [CK_AvailabilitySchedule_MaxBookingsPerWeek]
        CHECK ([MaxBookingsPerWeek] > 0),
    CONSTRAINT [CK_AvailabilitySchedule_Status]
        CHECK ([Status] IN (N'Active', N'Archived'))
);
GO

-- 4. SchedulingHostPool (MJ: Scheduling Host Pools)
CREATE TABLE [${flyway:defaultSchema}].[SchedulingHostPool] (
    [ID]                  UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_SchedulingHostPool_ID] DEFAULT (NEWSEQUENTIALID()),
    [OwnerUserID]         UNIQUEIDENTIFIER NOT NULL,
    [Name]                NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Description]         NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [HostMode]            NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_SchedulingHostPool_HostMode] DEFAULT (N'OneOnOne'),
    [DistributionPolicy]  NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_SchedulingHostPool_DistributionPolicy] DEFAULT (N'Balanced'),
    [FairnessWindowDays]  INT NOT NULL
        CONSTRAINT [DF_SchedulingHostPool_FairnessWindowDays] DEFAULT (30),
    [PolicyRevision]      INT NOT NULL
        CONSTRAINT [DF_SchedulingHostPool_PolicyRevision] DEFAULT (1),
    [Status]              NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_SchedulingHostPool_Status] DEFAULT (N'Active'),
    CONSTRAINT [PK_SchedulingHostPool] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [FK_SchedulingHostPool_OwnerUser]
        FOREIGN KEY ([OwnerUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [CK_SchedulingHostPool_HostMode]
        CHECK ([HostMode] IN (N'OneOnOne', N'Collective', N'RoundRobin')),
    CONSTRAINT [CK_SchedulingHostPool_DistributionPolicy]
        CHECK ([DistributionPolicy] IN (N'Balanced', N'Weighted', N'Priority')),
    CONSTRAINT [CK_SchedulingHostPool_FairnessWindowDays]
        CHECK ([FairnessWindowDays] >= 1 AND [FairnessWindowDays] <= 365),
    CONSTRAINT [CK_SchedulingHostPool_PolicyRevision]
        CHECK ([PolicyRevision] >= 1),
    CONSTRAINT [CK_SchedulingHostPool_Status]
        CHECK ([Status] IN (N'Active', N'Paused', N'Archived'))
);
GO

-- 5. SchedulingHostPoolMember (MJ: Scheduling Host Pool Members)
CREATE TABLE [${flyway:defaultSchema}].[SchedulingHostPoolMember] (
    [ID]                         UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_SchedulingHostPoolMember_ID] DEFAULT (NEWSEQUENTIALID()),
    [HostPoolID]                 UNIQUEIDENTIFIER NOT NULL,
    [UserID]                     UNIQUEIDENTIFIER NOT NULL,
    [HostRole]                   NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_SchedulingHostPoolMember_HostRole] DEFAULT (N'PoolMember'),
    [WriteAvailabilityAccountID] UNIQUEIDENTIFIER NULL,
    [AvailabilityScheduleID]     UNIQUEIDENTIFIER NULL,
    [Weight]                     INT NOT NULL
        CONSTRAINT [DF_SchedulingHostPoolMember_Weight] DEFAULT (1),
    [Priority]                   INT NOT NULL
        CONSTRAINT [DF_SchedulingHostPoolMember_Priority] DEFAULT (100),
    [ConsentStatus]              NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_SchedulingHostPoolMember_ConsentStatus] DEFAULT (N'Pending'),
    [ConsentedPolicyRevision]    INT NULL,
    [ConsentedAt]                DATETIMEOFFSET NULL,
    [LastAssignedAt]             DATETIMEOFFSET NULL,
    [ColdStartBaselineCount]     INT NOT NULL
        CONSTRAINT [DF_SchedulingHostPoolMember_ColdStartBaselineCount] DEFAULT (0),
    [Status]                     NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_SchedulingHostPoolMember_Status] DEFAULT (N'Active'),
    CONSTRAINT [PK_SchedulingHostPoolMember] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_SchedulingHostPoolMember_Pool_User]
        UNIQUE ([HostPoolID], [UserID]),
    CONSTRAINT [FK_SchedulingHostPoolMember_HostPool]
        FOREIGN KEY ([HostPoolID]) REFERENCES [${flyway:defaultSchema}].[SchedulingHostPool]([ID]) ON DELETE CASCADE,
    CONSTRAINT [FK_SchedulingHostPoolMember_User]
        FOREIGN KEY ([UserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [FK_SchedulingHostPoolMember_WriteAccount]
        FOREIGN KEY ([WriteAvailabilityAccountID]) REFERENCES [${flyway:defaultSchema}].[CalendarAvailabilityAccount]([ID]),
    CONSTRAINT [FK_SchedulingHostPoolMember_Schedule]
        FOREIGN KEY ([AvailabilityScheduleID]) REFERENCES [${flyway:defaultSchema}].[AvailabilitySchedule]([ID]),
    CONSTRAINT [CK_SchedulingHostPoolMember_HostRole]
        CHECK ([HostRole] IN (N'Organizer', N'RequiredHost', N'PoolMember')),
    CONSTRAINT [CK_SchedulingHostPoolMember_Weight]
        CHECK ([Weight] >= 1 AND [Weight] <= 100),
    CONSTRAINT [CK_SchedulingHostPoolMember_Priority]
        CHECK ([Priority] >= 1 AND [Priority] <= 1000),
    CONSTRAINT [CK_SchedulingHostPoolMember_ConsentStatus]
        CHECK ([ConsentStatus] IN (N'Pending', N'Accepted', N'Revoked')),
    CONSTRAINT [CK_SchedulingHostPoolMember_ConsentedPolicyRevision]
        CHECK ([ConsentedPolicyRevision] >= 1),
    CONSTRAINT [CK_SchedulingHostPoolMember_ColdStartBaselineCount]
        CHECK ([ColdStartBaselineCount] >= 0),
    CONSTRAINT [CK_SchedulingHostPoolMember_Status]
        CHECK ([Status] IN (N'Active', N'Paused', N'Removed'))
);
GO

-- 6. SchedulingEventType (MJ: Scheduling Event Types)
CREATE TABLE [${flyway:defaultSchema}].[SchedulingEventType] (
    [ID]                      UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_SchedulingEventType_ID] DEFAULT (NEWSEQUENTIALID()),
    [OwnerUserID]             UNIQUEIDENTIFIER NOT NULL,
    [HostPoolID]              UNIQUEIDENTIFIER NOT NULL,
    [DefaultScheduleID]       UNIQUEIDENTIFIER NULL,
    [PublicEndpointID]        UNIQUEIDENTIFIER NULL,
    [ProfileSlug]             NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [EventSlug]               NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Name]                    NVARCHAR(200) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Description]             NVARCHAR(1000) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [HostMode]                NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_SchedulingEventType_HostMode] DEFAULT (N'OneOnOne'),
    [DefaultDurationMinutes]  INT NOT NULL
        CONSTRAINT [DF_SchedulingEventType_DefaultDurationMinutes] DEFAULT (30),
    [AllowedDurationsJSON]    NVARCHAR(200) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_SchedulingEventType_AllowedDurationsJSON] DEFAULT (N'[30]'),
    [StartIncrementMinutes]   INT NOT NULL
        CONSTRAINT [DF_SchedulingEventType_StartIncrementMinutes] DEFAULT (15),
    [BufferBeforeMinutes]     INT NOT NULL
        CONSTRAINT [DF_SchedulingEventType_BufferBeforeMinutes] DEFAULT (0),
    [BufferAfterMinutes]      INT NOT NULL
        CONSTRAINT [DF_SchedulingEventType_BufferAfterMinutes] DEFAULT (0),
    [MinimumNoticeMinutes]    INT NOT NULL
        CONSTRAINT [DF_SchedulingEventType_MinimumNoticeMinutes] DEFAULT (60),
    [RollingHorizonDays]      INT NOT NULL
        CONSTRAINT [DF_SchedulingEventType_RollingHorizonDays] DEFAULT (30),
    [MaxBookingsPerDay]       INT NULL,
    [MaxBookingsPerWeek]      INT NULL,
    [LocationMode]            NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_SchedulingEventType_LocationMode] DEFAULT (N'AutoConference'),
    [LocationDetails]         NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [VerificationPolicy]      NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_SchedulingEventType_VerificationPolicy] DEFAULT (N'RiskBased'),
    [AllowGuests]             BIT NOT NULL
        CONSTRAINT [DF_SchedulingEventType_AllowGuests] DEFAULT (0),
    [MaxAdditionalGuests]     INT NOT NULL
        CONSTRAINT [DF_SchedulingEventType_MaxAdditionalGuests] DEFAULT (0),
    [AllowReschedule]         BIT NOT NULL
        CONSTRAINT [DF_SchedulingEventType_AllowReschedule] DEFAULT (1),
    [AllowCancel]             BIT NOT NULL
        CONSTRAINT [DF_SchedulingEventType_AllowCancel] DEFAULT (1),
    [ChangeNoticeMinutes]     INT NOT NULL
        CONSTRAINT [DF_SchedulingEventType_ChangeNoticeMinutes] DEFAULT (60),
    [InlineQuestionsJSON]     NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [LinkedFormID]            UNIQUEIDENTIFIER NULL,
    [PolicyRevision]          INT NOT NULL
        CONSTRAINT [DF_SchedulingEventType_PolicyRevision] DEFAULT (1),
    [Status]                  NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_SchedulingEventType_Status] DEFAULT (N'Published'),
    CONSTRAINT [PK_SchedulingEventType] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_SchedulingEventType_Profile_Event]
        UNIQUE ([ProfileSlug], [EventSlug]),
    CONSTRAINT [FK_SchedulingEventType_OwnerUser]
        FOREIGN KEY ([OwnerUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [FK_SchedulingEventType_HostPool]
        FOREIGN KEY ([HostPoolID]) REFERENCES [${flyway:defaultSchema}].[SchedulingHostPool]([ID]),
    CONSTRAINT [FK_SchedulingEventType_DefaultSchedule]
        FOREIGN KEY ([DefaultScheduleID]) REFERENCES [${flyway:defaultSchema}].[AvailabilitySchedule]([ID]),
    CONSTRAINT [FK_SchedulingEventType_PublicEndpoint]
        FOREIGN KEY ([PublicEndpointID]) REFERENCES [${flyway:defaultSchema}].[PublicEndpoint]([ID]),
    CONSTRAINT [CK_SchedulingEventType_HostMode]
        CHECK ([HostMode] IN (N'OneOnOne', N'Collective', N'RoundRobin')),
    CONSTRAINT [CK_SchedulingEventType_DefaultDurationMinutes]
        CHECK ([DefaultDurationMinutes] >= 5 AND [DefaultDurationMinutes] <= 480),
    CONSTRAINT [CK_SchedulingEventType_StartIncrementMinutes]
        CHECK ([StartIncrementMinutes] >= 5 AND [StartIncrementMinutes] <= 120),
    CONSTRAINT [CK_SchedulingEventType_BufferBeforeMinutes]
        CHECK ([BufferBeforeMinutes] >= 0 AND [BufferBeforeMinutes] <= 180),
    CONSTRAINT [CK_SchedulingEventType_BufferAfterMinutes]
        CHECK ([BufferAfterMinutes] >= 0 AND [BufferAfterMinutes] <= 180),
    CONSTRAINT [CK_SchedulingEventType_MinimumNoticeMinutes]
        CHECK ([MinimumNoticeMinutes] >= 0),
    CONSTRAINT [CK_SchedulingEventType_RollingHorizonDays]
        CHECK ([RollingHorizonDays] >= 1 AND [RollingHorizonDays] <= 365),
    CONSTRAINT [CK_SchedulingEventType_MaxBookingsPerDay]
        CHECK ([MaxBookingsPerDay] > 0),
    CONSTRAINT [CK_SchedulingEventType_MaxBookingsPerWeek]
        CHECK ([MaxBookingsPerWeek] > 0),
    CONSTRAINT [CK_SchedulingEventType_LocationMode]
        CHECK ([LocationMode] IN (N'AutoConference', N'Teams', N'GoogleMeet', N'MJMeet', N'InPerson', N'Phone', N'Custom')),
    CONSTRAINT [CK_SchedulingEventType_VerificationPolicy]
        CHECK ([VerificationPolicy] IN (N'RiskBased', N'AlwaysVerify', N'RequestOnly')),
    CONSTRAINT [CK_SchedulingEventType_MaxAdditionalGuests]
        CHECK ([MaxAdditionalGuests] >= 0 AND [MaxAdditionalGuests] <= 10),
    CONSTRAINT [CK_SchedulingEventType_ChangeNoticeMinutes]
        CHECK ([ChangeNoticeMinutes] >= 0),
    CONSTRAINT [CK_SchedulingEventType_PolicyRevision]
        CHECK ([PolicyRevision] >= 1),
    CONSTRAINT [CK_SchedulingEventType_Status]
        CHECK ([Status] IN (N'Draft', N'Published', N'Paused', N'Archived'))
);
GO

-- 7. SchedulingBooking (MJ: Scheduling Bookings)
CREATE TABLE [${flyway:defaultSchema}].[SchedulingBooking] (
    [ID]                         UNIQUEIDENTIFIER NOT NULL
        CONSTRAINT [DF_SchedulingBooking_ID] DEFAULT (NEWSEQUENTIALID()),
    [EventTypeID]                UNIQUEIDENTIFIER NULL,
    [HostPoolID]                 UNIQUEIDENTIFIER NULL,
    [OrganizerUserID]            UNIQUEIDENTIFIER NOT NULL,
    [AssignedHostUserIDsJSON]    NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [WriteAvailabilityAccountID] UNIQUEIDENTIFIER NULL,
    [Title]                      NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [StartAt]                    DATETIMEOFFSET NOT NULL,
    [EndAt]                      DATETIMEOFFSET NOT NULL,
    [ProtectedStartAt]           DATETIMEOFFSET NOT NULL,
    [ProtectedEndAt]             DATETIMEOFFSET NOT NULL,
    [AnchorTimeZone]             NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [LocalStart]                 NVARCHAR(32) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [BookingOffsetMinutes]       INT NOT NULL,
    [HostLocalDate]              NVARCHAR(10) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [InviteeName]                NVARCHAR(200) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [InviteeEmail]               NVARCHAR(255) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [InviteeTimeZone]            NVARCHAR(100) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_SchedulingBooking_InviteeTimeZone] DEFAULT (N'UTC'),
    [AdditionalGuestsJSON]       NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [IntakeAnswersJSON]          NVARCHAR(MAX) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [DurationMinutes]            INT NOT NULL,
    [Origin]                     NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_SchedulingBooking_Origin] DEFAULT (N'PublicBooking'),
    [OperationKey]               NVARCHAR(128) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    [Status]                     NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_SchedulingBooking_Status] DEFAULT (N'Held'),
    [RiskLevel]                  NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_SchedulingBooking_RiskLevel] DEFAULT (N'Low'),
    [VerificationStatus]         NVARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_SchedulingBooking_VerificationStatus] DEFAULT (N'NotRequired'),
    [VerificationCodeHash]       NVARCHAR(128) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [HoldExpiresAt]              DATETIMEOFFSET NULL,
    [ExternalEventID]            NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ICalUID]                    NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ConferenceURL]              NVARCHAR(1000) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [ConferenceStatus]           NVARCHAR(30) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
        CONSTRAINT [DF_SchedulingBooking_ConferenceStatus] DEFAULT (N'NotApplicable'),
    [CancellationReason]         NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    [Revision]                   INT NOT NULL
        CONSTRAINT [DF_SchedulingBooking_Revision] DEFAULT (1),
    CONSTRAINT [PK_SchedulingBooking] PRIMARY KEY CLUSTERED ([ID]),
    CONSTRAINT [UQ_SchedulingBooking_OperationKey]
        UNIQUE ([OperationKey]),
    CONSTRAINT [FK_SchedulingBooking_EventType]
        FOREIGN KEY ([EventTypeID]) REFERENCES [${flyway:defaultSchema}].[SchedulingEventType]([ID]),
    CONSTRAINT [FK_SchedulingBooking_HostPool]
        FOREIGN KEY ([HostPoolID]) REFERENCES [${flyway:defaultSchema}].[SchedulingHostPool]([ID]),
    CONSTRAINT [FK_SchedulingBooking_OrganizerUser]
        FOREIGN KEY ([OrganizerUserID]) REFERENCES [${flyway:defaultSchema}].[User]([ID]),
    CONSTRAINT [FK_SchedulingBooking_WriteAccount]
        FOREIGN KEY ([WriteAvailabilityAccountID]) REFERENCES [${flyway:defaultSchema}].[CalendarAvailabilityAccount]([ID]),
    CONSTRAINT [CK_SchedulingBooking_Window]
        CHECK ([EndAt] > [StartAt] AND [ProtectedEndAt] >= [EndAt] AND [ProtectedStartAt] <= [StartAt]),
    CONSTRAINT [CK_SchedulingBooking_DurationMinutes]
        CHECK ([DurationMinutes] >= 5 AND [DurationMinutes] <= 480),
    CONSTRAINT [CK_SchedulingBooking_Origin]
        CHECK ([Origin] IN (N'PublicBooking', N'InboxScheduler', N'AgentAction', N'TimePoll')),
    CONSTRAINT [CK_SchedulingBooking_Status]
        CHECK ([Status] IN (N'Held', N'PendingVerification', N'Confirming', N'Confirmed', N'Rescheduled', N'Cancelled', N'Expired', N'Failed')),
    CONSTRAINT [CK_SchedulingBooking_RiskLevel]
        CHECK ([RiskLevel] IN (N'Low', N'Elevated', N'High')),
    CONSTRAINT [CK_SchedulingBooking_VerificationStatus]
        CHECK ([VerificationStatus] IN (N'NotRequired', N'Pending', N'Verified', N'Failed')),
    CONSTRAINT [CK_SchedulingBooking_ConferenceStatus]
        CHECK ([ConferenceStatus] IN (N'NotApplicable', N'Provisioned', N'PendingRetry', N'Failed')),
    CONSTRAINT [CK_SchedulingBooking_Revision]
        CHECK ([Revision] >= 1)
);
GO

CREATE NONCLUSTERED INDEX [IX_SchedulingBooking_Organizer_Window]
    ON [${flyway:defaultSchema}].[SchedulingBooking] ([OrganizerUserID], [Status], [ProtectedStartAt], [ProtectedEndAt]);
GO

CREATE NONCLUSTERED INDEX [IX_SchedulingBooking_Event_HostDate]
    ON [${flyway:defaultSchema}].[SchedulingBooking] ([EventTypeID], [HostLocalDate], [Status]);
GO

-- 8. Extend PublicEndpoint.ResourceType CHECK constraint to support 'Booking'
ALTER TABLE [${flyway:defaultSchema}].[PublicEndpoint]
    DROP CONSTRAINT [CK_PublicEndpoint_ResourceType];
GO

ALTER TABLE [${flyway:defaultSchema}].[PublicEndpoint]
    ADD CONSTRAINT [CK_PublicEndpoint_ResourceType]
        CHECK ([ResourceType] IN (N'Form', N'Checkout', N'Page', N'Widget', N'Interview', N'Booking', N'Other'));
GO

-- =============================================================================
-- DESCRIPTIONS (MS_Description extended properties)
-- =============================================================================

EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Per-user connected calendar availability rules controlling unified multi-account free/busy inclusion, colleague vs. public scope, booking write eligibility, and optional shadow sync configuration.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityAccount';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Calendar provider key: MSGraph, Google, CalDAV, or LocalJson.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityAccount', @level2type=N'COLUMN', @level2name=N'ProviderKey';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Provider mailbox or account identifier used for calendar operations.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityAccount', @level2type=N'COLUMN', @level2name=N'AccountIdentifier';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Calendar identifier within the provider account (default primary).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityAccount', @level2type=N'COLUMN', @level2name=N'CalendarID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Human-friendly label for this calendar account (visible only to the owner).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityAccount', @level2type=N'COLUMN', @level2name=N'DisplayName';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Whether this calendar contributes privacy-stripped busy blocks to unified free/busy calculations.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityAccount', @level2type=N'COLUMN', @level2name=N'IncludeInFreeBusy';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Controls who may include this account in free/busy checks: Both (colleagues and public links), PublicOnly (hides cadence from internal colleagues), or OwnerOnly.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityAccount', @level2type=N'COLUMN', @level2name=N'AvailabilityScope';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'When true, calendar is used strictly for busy conflict checks and never accepts booking writes.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityAccount', @level2type=N'COLUMN', @level2name=N'ConflictCheckOnly';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Marks this calendar as the owner default write target for newly scheduled events.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityAccount', @level2type=N'COLUMN', @level2name=N'IsDefaultWriteTarget';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'When true, Tentative events are projected as busy blocks.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityAccount', @level2type=N'COLUMN', @level2name=N'BlockTentative';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'When true, Working Elsewhere events are projected as busy blocks.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityAccount', @level2type=N'COLUMN', @level2name=N'BlockWorkingElsewhere';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional JSON configuration for opt-in Phase 5 busy-block shadow sync targeting another calendar account.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityAccount', @level2type=N'COLUMN', @level2name=N'ShadowSyncConfigJSON';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Current synchronization health of the calendar source: Healthy, Stale, TokenExpired, or Error.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityAccount', @level2type=N'COLUMN', @level2name=N'HealthStatus';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'UTC timestamp when this account last refreshed its stored busy projection.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityAccount', @level2type=N'COLUMN', @level2name=N'LastSyncedAt';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Lifecycle status of this availability account: Active, Paused, or Disconnected.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityAccount', @level2type=N'COLUMN', @level2name=N'Status';

EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Privacy-stripped stored busy projection windows (StartAt, EndAt, BusyStatus) refreshed on sync so public booking endpoints never call external calendar APIs live and never expose event titles or attendees.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityProjection';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'UTC start instant of the projected busy window.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityProjection', @level2type=N'COLUMN', @level2name=N'StartAt';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'UTC end instant of the projected busy window.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityProjection', @level2type=N'COLUMN', @level2name=N'EndAt';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Normalized free/busy status: Busy, Tentative, OOO, or Unverified.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityProjection', @level2type=N'COLUMN', @level2name=N'BusyStatus';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Inherited scope from the source CalendarAvailabilityAccount (Both, PublicOnly, or OwnerOnly).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityProjection', @level2type=N'COLUMN', @level2name=N'AvailabilityScope';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Opaque SHA-256 hash identifying the source occurrence for idempotent upsert without storing external event IDs or titles.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityProjection', @level2type=N'COLUMN', @level2name=N'SourceHash';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'UTC timestamp when this projection row was last written.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'CalendarAvailabilityProjection', @level2type=N'COLUMN', @level2name=N'ProjectedAt';

EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Reusable per-user working-hours schedules with IANA timezone, weekly availability windows, date overrides, and daily/weekly booking caps.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'AvailabilitySchedule';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Display name of this availability schedule.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'AvailabilitySchedule', @level2type=N'COLUMN', @level2name=N'Name';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Authoritative IANA timezone identifier for evaluating working windows and date caps.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'AvailabilitySchedule', @level2type=N'COLUMN', @level2name=N'TimeZone';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'First day of week (0 = Sunday through 6 = Saturday).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'AvailabilitySchedule', @level2type=N'COLUMN', @level2name=N'WeekStartsOn';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Whether this schedule is the owner default.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'AvailabilitySchedule', @level2type=N'COLUMN', @level2name=N'IsDefault';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional maximum confirmed bookings allowed per host local day.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'AvailabilitySchedule', @level2type=N'COLUMN', @level2name=N'MaxBookingsPerDay';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional maximum confirmed bookings allowed per host local week.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'AvailabilitySchedule', @level2type=N'COLUMN', @level2name=N'MaxBookingsPerWeek';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Typed JSON array of weekly working-hour intervals in local wall-clock time.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'AvailabilitySchedule', @level2type=N'COLUMN', @level2name=N'WeeklyWindowsJSON';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional typed JSON array of date-specific closed or replacement working windows.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'AvailabilitySchedule', @level2type=N'COLUMN', @level2name=N'DateOverridesJSON';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Lifecycle status: Active or Archived.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'AvailabilitySchedule', @level2type=N'COLUMN', @level2name=N'Status';

EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Host pool grouping one or more consenting MJ users for OneOnOne, Collective, or RoundRobin scheduling.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingHostPool';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Human-friendly name of the scheduling host pool.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingHostPool', @level2type=N'COLUMN', @level2name=N'Name';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional description of this host pool purpose.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingHostPool', @level2type=N'COLUMN', @level2name=N'Description';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Allocation mode: OneOnOne, Collective (all hosts free), or RoundRobin (union of available hosts).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingHostPool', @level2type=N'COLUMN', @level2name=N'HostMode';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'RoundRobin assignment strategy: Balanced, Weighted, or Priority.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingHostPool', @level2type=N'COLUMN', @level2name=N'DistributionPolicy';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Rolling lookback window in days used to compute RoundRobin fairness load.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingHostPool', @level2type=N'COLUMN', @level2name=N'FairnessWindowDays';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Monotonic policy revision; incrementing this invalidates member consents until hosts re-accept.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingHostPool', @level2type=N'COLUMN', @level2name=N'PolicyRevision';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Lifecycle status: Active, Paused, or Archived.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingHostPool', @level2type=N'COLUMN', @level2name=N'Status';

EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Membership row linking an MJ user to a SchedulingHostPool with explicit per-host consent status and consented policy revision.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingHostPoolMember';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Role in the pool: Organizer, RequiredHost, or PoolMember.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingHostPoolMember', @level2type=N'COLUMN', @level2name=N'HostRole';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Relative assignment weight for Weighted RoundRobin distribution.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingHostPoolMember', @level2type=N'COLUMN', @level2name=N'Weight';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Priority rank for Priority distribution and deterministic tie-breaking (lower value = higher priority).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingHostPoolMember', @level2type=N'COLUMN', @level2name=N'Priority';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Explicit per-host consent status: Pending, Accepted, or Revoked. Unconsented hosts are never exposed in availability or booking.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingHostPoolMember', @level2type=N'COLUMN', @level2name=N'ConsentStatus';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Host pool policy revision that this member explicitly consented to; must match HostPool.PolicyRevision to be eligible.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingHostPoolMember', @level2type=N'COLUMN', @level2name=N'ConsentedPolicyRevision';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'UTC timestamp when the member accepted consent for the current policy revision.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingHostPoolMember', @level2type=N'COLUMN', @level2name=N'ConsentedAt';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'UTC timestamp of the most recent confirmed RoundRobin assignment for this host.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingHostPoolMember', @level2type=N'COLUMN', @level2name=N'LastAssignedAt';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Cold-start baseline load seeded at pool average when a host joins or returns from OOO to avoid Day-1 lead flooding.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingHostPoolMember', @level2type=N'COLUMN', @level2name=N'ColdStartBaselineCount';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Membership status: Active, Paused, or Removed.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingHostPoolMember', @level2type=N'COLUMN', @level2name=N'Status';

EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Publishable booking event type served at /book/{profile}/{event} and embeddable via MJ Pages islands with durations, buffers, caps, risk-based verification, and optional MJ Forms intake.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'URL profile segment in /book/{profile}/{event}.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'ProfileSlug';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'URL event segment in /book/{profile}/{event}.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'EventSlug';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Public display title of the booking event type.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'Name';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Public description shown to booking visitors.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'Description';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Booking host mode: OneOnOne, Collective, or RoundRobin.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'HostMode';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Default meeting duration in minutes.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'DefaultDurationMinutes';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'JSON array of allowed selectable durations in minutes (for example [15, 30, 45]).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'AllowedDurationsJSON';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Start-time slot grid increment in minutes.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'StartIncrementMinutes';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Conflict-only buffer minutes required before an adjacent busy event or booking (never clips working-hours start).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'BufferBeforeMinutes';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Conflict-only buffer minutes required after an adjacent busy event or booking.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'BufferAfterMinutes';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Minimum lead time in minutes required before a slot can be booked.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'MinimumNoticeMinutes';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Rolling forward booking horizon in calendar days.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'RollingHorizonDays';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional daily cap on confirmed bookings for this event type.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'MaxBookingsPerDay';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional weekly cap on confirmed bookings for this event type.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'MaxBookingsPerWeek';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Meeting location/conferencing strategy: AutoConference, Teams, GoogleMeet, MJMeet, InPerson, Phone, or Custom.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'LocationMode';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional physical address, phone number, or custom meeting location instructions.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'LocationDetails';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Public visitor verification policy: RiskBased, AlwaysVerify, or RequestOnly.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'VerificationPolicy';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Whether public invitees may add additional guest email addresses.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'AllowGuests';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Maximum number of additional guest emails allowed when AllowGuests is enabled.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'MaxAdditionalGuests';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Whether invitees can reschedule confirmed bookings using signed revision-bound links.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'AllowReschedule';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Whether invitees can cancel confirmed bookings using signed revision-bound links.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'AllowCancel';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Minimum notice in minutes required before start time for self-service reschedule or cancellation.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'ChangeNoticeMinutes';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional typed JSON definition of lightweight inline intake questions.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'InlineQuestionsJSON';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional soft reference ID to an MJ Forms definition (bizapps-forms) for rich intake and routing.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'LinkedFormID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Monotonic policy revision incremented on material booking policy edits.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'PolicyRevision';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Publication lifecycle status: Draft, Published, Paused, or Archived.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingEventType', @level2type=N'COLUMN', @level2name=N'Status';

EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Authoritative scheduling booking and reservation hold ledger with DST-safe anchor timestamps, protected buffer windows, risk-based verification state, provider correlation IDs, and revision-bound capability tracking.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'JSON array of assigned internal host UserIDs locked for this booking.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'AssignedHostUserIDsJSON';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Meeting title recorded on the booking and host calendar event.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'Title';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'UTC start instant of the booked meeting.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'StartAt';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'UTC end instant of the booked meeting.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'EndAt';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'UTC start instant including pre-buffer protection.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'ProtectedStartAt';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'UTC end instant including post-buffer protection.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'ProtectedEndAt';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Authoritative IANA timezone anchored at booking creation for DST drift detection.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'AnchorTimeZone';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Local wall-clock start timestamp (YYYY-MM-DDTHH:mm:ss) in AnchorTimeZone.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'LocalStart';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'UTC offset in minutes observed for AnchorTimeZone at booking time to detect tzdata DST law changes.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'BookingOffsetMinutes';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Host local calendar date (YYYY-MM-DD) for fast daily booking cap queries.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'HostLocalDate';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Primary invitee display name.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'InviteeName';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Primary invitee email address.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'InviteeEmail';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'IANA timezone chosen by the invitee.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'InviteeTimeZone';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional JSON array of additional verified guest emails.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'AdditionalGuestsJSON';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional JSON object of submitted inline or linked intake form answers.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'IntakeAnswersJSON';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Booked meeting duration in minutes.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'DurationMinutes';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Originating surface: PublicBooking, InboxScheduler, AgentAction, or TimePoll.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'Origin';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Deterministic idempotency key preventing duplicate bookings and duplicate external calendar events.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'OperationKey';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Booking lifecycle status: Held, PendingVerification, Confirming, Confirmed, Rescheduled, Cancelled, Expired, or Failed.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'Status';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Evaluated abuse-risk tier: Low, Elevated, or High.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'RiskLevel';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Email verification state: NotRequired, Pending, Verified, or Failed.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'VerificationStatus';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'HMAC-SHA256 digest of the active 6-digit OTP verification code (never stored in plaintext).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'VerificationCodeHash';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'UTC expiry timestamp for temporary reservation holds.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'HoldExpiresAt';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Provider-assigned external calendar event ID used for idempotent updates and reschedule self-conflict exclusion.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'ExternalEventID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'iCalendar UID shared across attendees for cross-calendar correlation and self-conflict exclusion.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'ICalUID';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Provisioned video conference join URL (Teams, Google Meet, or MJ Meet).', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'ConferenceURL';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Asynchronous conferencing provisioning state: NotApplicable, Provisioned, PendingRetry, or Failed.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'ConferenceStatus';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Optional reason recorded when a booking is cancelled.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'CancellationReason';
EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'Monotonic booking revision incremented on every reschedule or cancel, automatically invalidating prior signed capability links.', @level0type=N'SCHEMA', @level0name=N'${flyway:defaultSchema}', @level1type=N'TABLE', @level1name=N'SchedulingBooking', @level2type=N'COLUMN', @level2name=N'Revision';

GO

-- Update spDeleteEntityWithCoreDependencies for SchedulingEventType.PublicEndpointID -> PublicEndpoint (rebased on V202612291835)
-- Update spDeleteEntityWithCoreDependencies for ProcessScheduleState & RecordDigestDocument FKs
-- =============================================================================
-- MemberJunction Unified Inbox v3: spDeleteEntityWithCoreDependencies FK Coverage
-- Adds InboxEntityLink.TargetEntityID (NOT NULL -> delete) to the entity-delete
-- policy stored procedure/function.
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
      (N'IdentityClaim.EntityID'), (N'IntegrationURLFormat.EntityID'), (N'InboxEntityLink.TargetEntityID'), (N'InteractionLink.EntityID'),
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
      (N'ScopedNotificationConfig.PrimaryScopeEntityID'), (N'ScopedNotificationTarget.PrimaryScopeEntityID'), (N'ScopedPromptConfig.PrimaryScopeEntityID'),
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
    DELETE FROM [${flyway:defaultSchema}].[ProcessScheduleState] WHERE [RecordProcessID] IN (SELECT ID FROM @RecordProcessIDs);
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
    UPDATE [${flyway:defaultSchema}].[SplitTestRunScore] SET [RubricEvaluationID] = NULL WHERE [RubricEvaluationID] IN (SELECT ID FROM @RubricEvaluationIDs);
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
    DELETE FROM [${flyway:defaultSchema}].[ScopedNotificationTarget] WHERE [PrimaryScopeEntityID] = @EntityID;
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
    UPDATE [${flyway:defaultSchema}].[RecordDigestDocument] SET [RecordArtifactID] = NULL WHERE [RecordArtifactID] IN (SELECT ID FROM [${flyway:defaultSchema}].[RecordArtifact] WHERE [EntityID] = @EntityID);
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
    UPDATE [${flyway:defaultSchema}].[SchedulingEventType] SET [PublicEndpointID] = NULL WHERE [PublicEndpointID] IN (SELECT ID FROM [${flyway:defaultSchema}].[PublicEndpoint] WHERE [ResourceEntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[PublicEndpoint] WHERE [ResourceEntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[SplitTestRunScore] WHERE [ObservationID] IN (SELECT ID FROM [${flyway:defaultSchema}].[SplitTestRunObservation] WHERE [SplitTestAssignmentID] IN (SELECT ID FROM [${flyway:defaultSchema}].[SplitTestAssignment] WHERE [EntityID] = @EntityID));
    DELETE FROM [${flyway:defaultSchema}].[SplitTestRunObservation] WHERE [SplitTestAssignmentID] IN (SELECT ID FROM [${flyway:defaultSchema}].[SplitTestAssignment] WHERE [EntityID] = @EntityID);
    DELETE FROM [${flyway:defaultSchema}].[SplitTestAssignment] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[WorkflowEnrollment] WHERE [SubjectEntityID] = @EntityID;

    -- The entity's own fields, then the entity
    DELETE FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = @EntityID;
    DELETE FROM [${flyway:defaultSchema}].[InboxEntityLink] WHERE [TargetEntityID] = @EntityID;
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
GO























































/* =====================================================================================
 * GENERATED CODE — DO NOT EDIT BELOW THIS LINE
 * =====================================================================================
 * Everything below was emitted by MemberJunction CodeGen for the schema changes above
 * (7 new scheduling/booking entities + PublicEndpoint.ResourceType 'Booking' CHECK sync):
 *   - Entity, ApplicationEntity, and default EntityPermission inserts
 *   - Special __mj_CreatedAt / __mj_UpdatedAt column DDL
 *   - EntityField inserts (apply-time MAX(Sequence)+1)
 *   - EntityUniqueKey, EntityIndex, EntityIndexField, EntityRelationship, and
 *     EntityFieldValue sync
 *   - Auto-FK indexes, vw* base views, spCreate / spUpdate / spDelete CRUD stored
 *     procedures, trgUpdate* triggers, and role grants
 *
 * Do NOT edit below by hand. If the hand-written DDL above changes, re-run CodeGen
 * and replace this entire generated section.
 * ===================================================================================== */

/* SQL generated to create new entity MJ: Scheduling Event Types */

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
         '846b31fb-7f11-45ca-aed8-694f84ac6da9',
         'MJ: Scheduling Event Types',
         'Scheduling Event Types',
         'Publishable booking event type served at /book/{profile}/{event} and embeddable via MJ Pages islands with durations, buffers, caps, risk-based verification, and optional MJ Forms intake.',
         NULL,
         'SchedulingEventType',
         'vwSchedulingEventTypes',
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

/* SQL generated to add entity MJ: Scheduling Event Types to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '846b31fb-7f11-45ca-aed8-694f84ac6da9', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Scheduling Event Types for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('846b31fb-7f11-45ca-aed8-694f84ac6da9' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('846b31fb-7f11-45ca-aed8-694f84ac6da9' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Scheduling Event Types for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('846b31fb-7f11-45ca-aed8-694f84ac6da9' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('846b31fb-7f11-45ca-aed8-694f84ac6da9' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Scheduling Event Types for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('846b31fb-7f11-45ca-aed8-694f84ac6da9' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('846b31fb-7f11-45ca-aed8-694f84ac6da9' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Scheduling Bookings */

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
         'b2e4fa7d-3cfa-4ffe-892b-4524a6e0f809',
         'MJ: Scheduling Bookings',
         'Scheduling Bookings',
         'Authoritative scheduling booking and reservation hold ledger with DST-safe anchor timestamps, protected buffer windows, risk-based verification state, provider correlation IDs, and revision-bound capability tracking.',
         NULL,
         'SchedulingBooking',
         'vwSchedulingBookings',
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

/* SQL generated to add entity MJ: Scheduling Bookings to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'b2e4fa7d-3cfa-4ffe-892b-4524a6e0f809', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Scheduling Bookings for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('b2e4fa7d-3cfa-4ffe-892b-4524a6e0f809' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('b2e4fa7d-3cfa-4ffe-892b-4524a6e0f809' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Scheduling Bookings for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('b2e4fa7d-3cfa-4ffe-892b-4524a6e0f809' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('b2e4fa7d-3cfa-4ffe-892b-4524a6e0f809' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Scheduling Bookings for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('b2e4fa7d-3cfa-4ffe-892b-4524a6e0f809' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('b2e4fa7d-3cfa-4ffe-892b-4524a6e0f809' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Calendar Availability Accounts */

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
         'e6c7224a-1867-4afd-8942-c1213372e60d',
         'MJ: Calendar Availability Accounts',
         'Calendar Availability Accounts',
         'Per-user connected calendar availability rules controlling unified multi-account free/busy inclusion, colleague vs. public scope, booking write eligibility, and optional shadow sync configuration.',
         NULL,
         'CalendarAvailabilityAccount',
         'vwCalendarAvailabilityAccounts',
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

/* SQL generated to add entity MJ: Calendar Availability Accounts to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'e6c7224a-1867-4afd-8942-c1213372e60d', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Calendar Availability Accounts for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('e6c7224a-1867-4afd-8942-c1213372e60d' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('e6c7224a-1867-4afd-8942-c1213372e60d' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Calendar Availability Accounts for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('e6c7224a-1867-4afd-8942-c1213372e60d' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('e6c7224a-1867-4afd-8942-c1213372e60d' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Calendar Availability Accounts for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('e6c7224a-1867-4afd-8942-c1213372e60d' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('e6c7224a-1867-4afd-8942-c1213372e60d' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Calendar Availability Projections */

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
         '40148653-124c-4c8b-84d5-3d5603987b4e',
         'MJ: Calendar Availability Projections',
         'Calendar Availability Projections',
         'Privacy-stripped stored busy projection windows (StartAt, EndAt, BusyStatus) refreshed on sync so public booking endpoints never call external calendar APIs live and never expose event titles or attendees.',
         NULL,
         'CalendarAvailabilityProjection',
         'vwCalendarAvailabilityProjections',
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

/* SQL generated to add entity MJ: Calendar Availability Projections to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '40148653-124c-4c8b-84d5-3d5603987b4e', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Calendar Availability Projections for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('40148653-124c-4c8b-84d5-3d5603987b4e' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('40148653-124c-4c8b-84d5-3d5603987b4e' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Calendar Availability Projections for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('40148653-124c-4c8b-84d5-3d5603987b4e' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('40148653-124c-4c8b-84d5-3d5603987b4e' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Calendar Availability Projections for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('40148653-124c-4c8b-84d5-3d5603987b4e' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('40148653-124c-4c8b-84d5-3d5603987b4e' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Availability Schedules */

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
         '1ca46694-2076-474f-bf3a-b74acac82808',
         'MJ: Availability Schedules',
         'Availability Schedules',
         'Reusable per-user working-hours schedules with IANA timezone, weekly availability windows, date overrides, and daily/weekly booking caps.',
         NULL,
         'AvailabilitySchedule',
         'vwAvailabilitySchedules',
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

/* SQL generated to add entity MJ: Availability Schedules to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '1ca46694-2076-474f-bf3a-b74acac82808', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Availability Schedules for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('1ca46694-2076-474f-bf3a-b74acac82808' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('1ca46694-2076-474f-bf3a-b74acac82808' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Availability Schedules for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('1ca46694-2076-474f-bf3a-b74acac82808' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('1ca46694-2076-474f-bf3a-b74acac82808' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Availability Schedules for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('1ca46694-2076-474f-bf3a-b74acac82808' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('1ca46694-2076-474f-bf3a-b74acac82808' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Scheduling Host Pools */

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
         'fac5924a-43da-42e6-903b-135c3d04edea',
         'MJ: Scheduling Host Pools',
         'Scheduling Host Pools',
         'Host pool grouping one or more consenting MJ users for OneOnOne, Collective, or RoundRobin scheduling.',
         NULL,
         'SchedulingHostPool',
         'vwSchedulingHostPools',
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

/* SQL generated to add entity MJ: Scheduling Host Pools to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', 'fac5924a-43da-42e6-903b-135c3d04edea', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Scheduling Host Pools for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('fac5924a-43da-42e6-903b-135c3d04edea' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('fac5924a-43da-42e6-903b-135c3d04edea' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Scheduling Host Pools for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('fac5924a-43da-42e6-903b-135c3d04edea' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('fac5924a-43da-42e6-903b-135c3d04edea' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Scheduling Host Pools for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('fac5924a-43da-42e6-903b-135c3d04edea' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('fac5924a-43da-42e6-903b-135c3d04edea' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to create new entity MJ: Scheduling Host Pool Members */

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
         '9e7a8052-38c8-4fda-b818-73f4cc5b43d7',
         'MJ: Scheduling Host Pool Members',
         'Scheduling Host Pool Members',
         'Membership row linking an MJ user to a SchedulingHostPool with explicit per-host consent status and consented policy revision.',
         NULL,
         'SchedulingHostPoolMember',
         'vwSchedulingHostPoolMembers',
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

/* SQL generated to add entity MJ: Scheduling Host Pool Members to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO [${flyway:defaultSchema}].[ApplicationEntity]
                                    ([ApplicationID], [EntityID], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt]) VALUES
                                    ('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E', '9e7a8052-38c8-4fda-b818-73f4cc5b43d7', (SELECT COALESCE(MAX([Sequence]),0)+1 FROM [${flyway:defaultSchema}].[ApplicationEntity] WHERE [ApplicationID] = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'), GETUTCDATE(), GETUTCDATE());

/* SQL generated to add permission for entity MJ: Scheduling Host Pool Members for role UI */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('9e7a8052-38c8-4fda-b818-73f4cc5b43d7' AS uniqueidentifier), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 0, 0, 0, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('9e7a8052-38c8-4fda-b818-73f4cc5b43d7' AS uniqueidentifier) AND [RoleID] = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Scheduling Host Pool Members for role Developer */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('9e7a8052-38c8-4fda-b818-73f4cc5b43d7' AS uniqueidentifier), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('9e7a8052-38c8-4fda-b818-73f4cc5b43d7' AS uniqueidentifier) AND [RoleID] = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL generated to add permission for entity MJ: Scheduling Host Pool Members for role Integration */
INSERT INTO [${flyway:defaultSchema}].[EntityPermission]
                ([EntityID], [RoleID], [Type], [CanRead], [CanCreate], [CanUpdate], [CanDelete], [__mj_CreatedAt], [__mj_UpdatedAt])
              SELECT CAST('9e7a8052-38c8-4fda-b818-73f4cc5b43d7' AS uniqueidentifier), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier), 'Allow', 1, 1, 1, 1, GETUTCDATE(), GETUTCDATE()
              WHERE NOT EXISTS (
                SELECT 1 FROM [${flyway:defaultSchema}].[EntityPermission]
                WHERE [EntityID] = CAST('9e7a8052-38c8-4fda-b818-73f4cc5b43d7' AS uniqueidentifier) AND [RoleID] = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS uniqueidentifier) AND [Type] = 'Allow'
              );

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingHostPool */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingHostPool] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingHostPool */
UPDATE [${flyway:defaultSchema}].[SchedulingHostPool] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingHostPool */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingHostPool] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingHostPool */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingHostPool] ADD CONSTRAINT [DF___mj_SchedulingHostPool___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingHostPool */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingHostPool] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingHostPool */
UPDATE [${flyway:defaultSchema}].[SchedulingHostPool] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingHostPool */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingHostPool] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingHostPool */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingHostPool] ADD CONSTRAINT [DF___mj_SchedulingHostPool___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityProjection */
ALTER TABLE [${flyway:defaultSchema}].[CalendarAvailabilityProjection] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityProjection */
UPDATE [${flyway:defaultSchema}].[CalendarAvailabilityProjection] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityProjection */
ALTER TABLE [${flyway:defaultSchema}].[CalendarAvailabilityProjection] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityProjection */
ALTER TABLE [${flyway:defaultSchema}].[CalendarAvailabilityProjection] ADD CONSTRAINT [DF___mj_CalendarAvailabilityProjection___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityProjection */
ALTER TABLE [${flyway:defaultSchema}].[CalendarAvailabilityProjection] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityProjection */
UPDATE [${flyway:defaultSchema}].[CalendarAvailabilityProjection] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityProjection */
ALTER TABLE [${flyway:defaultSchema}].[CalendarAvailabilityProjection] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityProjection */
ALTER TABLE [${flyway:defaultSchema}].[CalendarAvailabilityProjection] ADD CONSTRAINT [DF___mj_CalendarAvailabilityProjection___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingBooking */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingBooking] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingBooking */
UPDATE [${flyway:defaultSchema}].[SchedulingBooking] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingBooking */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingBooking] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingBooking */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingBooking] ADD CONSTRAINT [DF___mj_SchedulingBooking___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingBooking */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingBooking] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingBooking */
UPDATE [${flyway:defaultSchema}].[SchedulingBooking] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingBooking */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingBooking] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingBooking */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingBooking] ADD CONSTRAINT [DF___mj_SchedulingBooking___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingEventType */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingEventType] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingEventType */
UPDATE [${flyway:defaultSchema}].[SchedulingEventType] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingEventType */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingEventType] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingEventType */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingEventType] ADD CONSTRAINT [DF___mj_SchedulingEventType___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingEventType */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingEventType] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingEventType */
UPDATE [${flyway:defaultSchema}].[SchedulingEventType] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingEventType */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingEventType] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingEventType */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingEventType] ADD CONSTRAINT [DF___mj_SchedulingEventType___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingHostPoolMember */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingHostPoolMember] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingHostPoolMember */
UPDATE [${flyway:defaultSchema}].[SchedulingHostPoolMember] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingHostPoolMember */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingHostPoolMember] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingHostPoolMember */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingHostPoolMember] ADD CONSTRAINT [DF___mj_SchedulingHostPoolMember___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingHostPoolMember */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingHostPoolMember] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingHostPoolMember */
UPDATE [${flyway:defaultSchema}].[SchedulingHostPoolMember] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingHostPoolMember */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingHostPoolMember] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingHostPoolMember */
ALTER TABLE [${flyway:defaultSchema}].[SchedulingHostPoolMember] ADD CONSTRAINT [DF___mj_SchedulingHostPoolMember___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AvailabilitySchedule */
ALTER TABLE [${flyway:defaultSchema}].[AvailabilitySchedule] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AvailabilitySchedule */
UPDATE [${flyway:defaultSchema}].[AvailabilitySchedule] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AvailabilitySchedule */
ALTER TABLE [${flyway:defaultSchema}].[AvailabilitySchedule] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AvailabilitySchedule */
ALTER TABLE [${flyway:defaultSchema}].[AvailabilitySchedule] ADD CONSTRAINT [DF___mj_AvailabilitySchedule___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AvailabilitySchedule */
ALTER TABLE [${flyway:defaultSchema}].[AvailabilitySchedule] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AvailabilitySchedule */
UPDATE [${flyway:defaultSchema}].[AvailabilitySchedule] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AvailabilitySchedule */
ALTER TABLE [${flyway:defaultSchema}].[AvailabilitySchedule] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AvailabilitySchedule */
ALTER TABLE [${flyway:defaultSchema}].[AvailabilitySchedule] ADD CONSTRAINT [DF___mj_AvailabilitySchedule___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityAccount */
ALTER TABLE [${flyway:defaultSchema}].[CalendarAvailabilityAccount] ADD [__mj_CreatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityAccount */
UPDATE [${flyway:defaultSchema}].[CalendarAvailabilityAccount] SET [__mj_CreatedAt] = GETUTCDATE() WHERE [__mj_CreatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityAccount */
ALTER TABLE [${flyway:defaultSchema}].[CalendarAvailabilityAccount] ALTER COLUMN [__mj_CreatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityAccount */
ALTER TABLE [${flyway:defaultSchema}].[CalendarAvailabilityAccount] ADD CONSTRAINT [DF___mj_CalendarAvailabilityAccount___mj_CreatedAt] DEFAULT GETUTCDATE() FOR [__mj_CreatedAt];
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityAccount */
ALTER TABLE [${flyway:defaultSchema}].[CalendarAvailabilityAccount] ADD [__mj_UpdatedAt] DATETIMEOFFSET NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityAccount */
UPDATE [${flyway:defaultSchema}].[CalendarAvailabilityAccount] SET [__mj_UpdatedAt] = GETUTCDATE() WHERE [__mj_UpdatedAt] IS NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityAccount */
ALTER TABLE [${flyway:defaultSchema}].[CalendarAvailabilityAccount] ALTER COLUMN [__mj_UpdatedAt] DATETIMEOFFSET NOT NULL;
GO

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityAccount */
ALTER TABLE [${flyway:defaultSchema}].[CalendarAvailabilityAccount] ADD CONSTRAINT [DF___mj_CalendarAvailabilityAccount___mj_UpdatedAt] DEFAULT GETUTCDATE() FOR [__mj_UpdatedAt];
GO

/* SQL text to insert 140 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3202249f-d16c-4aa6-9c2b-96c859600792' OR (EntityID = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND Name = 'ID')) BEGIN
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
            '3202249f-d16c-4aa6-9c2b-96c859600792',
            'FAC5924A-43DA-42E6-903B-135C3D04EDEA', -- Entity: MJ: Scheduling Host Pools
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b435276b-e6a5-4d7d-a5b1-a987d56620d4' OR (EntityID = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND Name = 'OwnerUserID')) BEGIN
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
            'b435276b-e6a5-4d7d-a5b1-a987d56620d4',
            'FAC5924A-43DA-42E6-903B-135C3D04EDEA', -- Entity: MJ: Scheduling Host Pools
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'),
            'OwnerUserID',
            'Owner User ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '42291ae0-3a65-481b-8556-8709a99950e4' OR (EntityID = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND Name = 'Name')) BEGIN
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
            '42291ae0-3a65-481b-8556-8709a99950e4',
            'FAC5924A-43DA-42E6-903B-135C3D04EDEA', -- Entity: MJ: Scheduling Host Pools
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'),
            'Name',
            'Name',
            'Human-friendly name of the scheduling host pool.',
            'nvarchar',
            300,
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
            1,
            1,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4693588c-14df-4b4f-b9b1-03f128add89a' OR (EntityID = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND Name = 'Description')) BEGIN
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
            '4693588c-14df-4b4f-b9b1-03f128add89a',
            'FAC5924A-43DA-42E6-903B-135C3D04EDEA', -- Entity: MJ: Scheduling Host Pools
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'),
            'Description',
            'Description',
            'Optional description of this host pool purpose.',
            'nvarchar',
            1000,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2ca1b09a-998c-4097-81d7-ce2e04c5dfca' OR (EntityID = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND Name = 'HostMode')) BEGIN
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
            '2ca1b09a-998c-4097-81d7-ce2e04c5dfca',
            'FAC5924A-43DA-42E6-903B-135C3D04EDEA', -- Entity: MJ: Scheduling Host Pools
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'),
            'HostMode',
            'Host Mode',
            'Allocation mode: OneOnOne, Collective (all hosts free), or RoundRobin (union of available hosts).',
            'nvarchar',
            40,
            0,
            0,
            0,
            'OneOnOne',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7444cb61-f2f4-4f5e-b0fb-eba7bb73c2ff' OR (EntityID = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND Name = 'DistributionPolicy')) BEGIN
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
            '7444cb61-f2f4-4f5e-b0fb-eba7bb73c2ff',
            'FAC5924A-43DA-42E6-903B-135C3D04EDEA', -- Entity: MJ: Scheduling Host Pools
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'),
            'DistributionPolicy',
            'Distribution Policy',
            'RoundRobin assignment strategy: Balanced, Weighted, or Priority.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Balanced',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3aef4a86-86a5-4672-9b3f-5c6d31e8a669' OR (EntityID = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND Name = 'FairnessWindowDays')) BEGIN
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
            '3aef4a86-86a5-4672-9b3f-5c6d31e8a669',
            'FAC5924A-43DA-42E6-903B-135C3D04EDEA', -- Entity: MJ: Scheduling Host Pools
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'),
            'FairnessWindowDays',
            'Fairness Window Days',
            'Rolling lookback window in days used to compute RoundRobin fairness load.',
            'int',
            4,
            10,
            0,
            0,
            '(30)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5156ad2b-90e4-4251-a52e-59541cf873fa' OR (EntityID = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND Name = 'PolicyRevision')) BEGIN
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
            '5156ad2b-90e4-4251-a52e-59541cf873fa',
            'FAC5924A-43DA-42E6-903B-135C3D04EDEA', -- Entity: MJ: Scheduling Host Pools
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'),
            'PolicyRevision',
            'Policy Revision',
            'Monotonic policy revision; incrementing this invalidates member consents until hosts re-accept.',
            'int',
            4,
            10,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ff922410-006c-4bd0-9477-d6b9a6a5d942' OR (EntityID = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND Name = 'Status')) BEGIN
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
            'ff922410-006c-4bd0-9477-d6b9a6a5d942',
            'FAC5924A-43DA-42E6-903B-135C3D04EDEA', -- Entity: MJ: Scheduling Host Pools
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'),
            'Status',
            'Status',
            'Lifecycle status: Active, Paused, or Archived.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Active',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4e71270c-9d74-445c-955d-0e384976ae1a' OR (EntityID = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND Name = '__mj_CreatedAt')) BEGIN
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
            '4e71270c-9d74-445c-955d-0e384976ae1a',
            'FAC5924A-43DA-42E6-903B-135C3D04EDEA', -- Entity: MJ: Scheduling Host Pools
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '57907a2c-1a37-4e73-9c52-6830241f6825' OR (EntityID = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '57907a2c-1a37-4e73-9c52-6830241f6825',
            'FAC5924A-43DA-42E6-903B-135C3D04EDEA', -- Entity: MJ: Scheduling Host Pools
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1d6bc209-86c6-4abc-bac9-e8e2847db8e7' OR (EntityID = '40148653-124C-4C8B-84D5-3D5603987B4E' AND Name = 'ID')) BEGIN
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
            '1d6bc209-86c6-4abc-bac9-e8e2847db8e7',
            '40148653-124C-4C8B-84D5-3D5603987B4E', -- Entity: MJ: Calendar Availability Projections
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fdf03555-71bc-49d3-9b60-4405644621af' OR (EntityID = '40148653-124C-4C8B-84D5-3D5603987B4E' AND Name = 'OwnerUserID')) BEGIN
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
            'fdf03555-71bc-49d3-9b60-4405644621af',
            '40148653-124C-4C8B-84D5-3D5603987B4E', -- Entity: MJ: Calendar Availability Projections
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E'),
            'OwnerUserID',
            'Owner User ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a8b0b19f-b153-4a40-ada0-aa67e7d833aa' OR (EntityID = '40148653-124C-4C8B-84D5-3D5603987B4E' AND Name = 'AvailabilityAccountID')) BEGIN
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
            'a8b0b19f-b153-4a40-ada0-aa67e7d833aa',
            '40148653-124C-4C8B-84D5-3D5603987B4E', -- Entity: MJ: Calendar Availability Projections
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E'),
            'AvailabilityAccountID',
            'Availability Account ID',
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
            'E6C7224A-1867-4AFD-8942-C1213372E60D',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a0018cde-918b-4b78-86f4-94fd465c146a' OR (EntityID = '40148653-124C-4C8B-84D5-3D5603987B4E' AND Name = 'StartAt')) BEGIN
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
            'a0018cde-918b-4b78-86f4-94fd465c146a',
            '40148653-124C-4C8B-84D5-3D5603987B4E', -- Entity: MJ: Calendar Availability Projections
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E'),
            'StartAt',
            'Start At',
            'UTC start instant of the projected busy window.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b0749aa8-f066-457b-b8a7-b3eb4af967cc' OR (EntityID = '40148653-124C-4C8B-84D5-3D5603987B4E' AND Name = 'EndAt')) BEGIN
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
            'b0749aa8-f066-457b-b8a7-b3eb4af967cc',
            '40148653-124C-4C8B-84D5-3D5603987B4E', -- Entity: MJ: Calendar Availability Projections
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E'),
            'EndAt',
            'End At',
            'UTC end instant of the projected busy window.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '114504a0-2306-4965-a158-bc5b53fdf5c9' OR (EntityID = '40148653-124C-4C8B-84D5-3D5603987B4E' AND Name = 'BusyStatus')) BEGIN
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
            '114504a0-2306-4965-a158-bc5b53fdf5c9',
            '40148653-124C-4C8B-84D5-3D5603987B4E', -- Entity: MJ: Calendar Availability Projections
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E'),
            'BusyStatus',
            'Busy Status',
            'Normalized free/busy status: Busy, Tentative, OOO, or Unverified.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Busy',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'de53f09c-85f6-4717-96e8-401b9197d43f' OR (EntityID = '40148653-124C-4C8B-84D5-3D5603987B4E' AND Name = 'AvailabilityScope')) BEGIN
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
            'de53f09c-85f6-4717-96e8-401b9197d43f',
            '40148653-124C-4C8B-84D5-3D5603987B4E', -- Entity: MJ: Calendar Availability Projections
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E'),
            'AvailabilityScope',
            'Availability Scope',
            'Inherited scope from the source CalendarAvailabilityAccount (Both, PublicOnly, or OwnerOnly).',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Both',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b46935a5-c48a-4a13-a65a-ee8b96ff5e56' OR (EntityID = '40148653-124C-4C8B-84D5-3D5603987B4E' AND Name = 'SourceHash')) BEGIN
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
            'b46935a5-c48a-4a13-a65a-ee8b96ff5e56',
            '40148653-124C-4C8B-84D5-3D5603987B4E', -- Entity: MJ: Calendar Availability Projections
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E'),
            'SourceHash',
            'Source Hash',
            'Opaque SHA-256 hash identifying the source occurrence for idempotent upsert without storing external event IDs or titles.',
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a39d0824-facc-4d11-8757-3d8bdb2f6b68' OR (EntityID = '40148653-124C-4C8B-84D5-3D5603987B4E' AND Name = 'ProjectedAt')) BEGIN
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
            'a39d0824-facc-4d11-8757-3d8bdb2f6b68',
            '40148653-124C-4C8B-84D5-3D5603987B4E', -- Entity: MJ: Calendar Availability Projections
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E'),
            'ProjectedAt',
            'Projected At',
            'UTC timestamp when this projection row was last written.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3e33f1cb-a2c2-402e-80ca-44facc91a72a' OR (EntityID = '40148653-124C-4C8B-84D5-3D5603987B4E' AND Name = '__mj_CreatedAt')) BEGIN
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
            '3e33f1cb-a2c2-402e-80ca-44facc91a72a',
            '40148653-124C-4C8B-84D5-3D5603987B4E', -- Entity: MJ: Calendar Availability Projections
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b521ecc1-4fe6-4cd8-9491-38c2de8361f1' OR (EntityID = '40148653-124C-4C8B-84D5-3D5603987B4E' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'b521ecc1-4fe6-4cd8-9491-38c2de8361f1',
            '40148653-124C-4C8B-84D5-3D5603987B4E', -- Entity: MJ: Calendar Availability Projections
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bb2aa8fc-8790-4d5a-b6d4-c7ddb45603e0' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'ID')) BEGIN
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
            'bb2aa8fc-8790-4d5a-b6d4-c7ddb45603e0',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '791b8131-0356-462b-8cb1-42cf953cea0e' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'EventTypeID')) BEGIN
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
            '791b8131-0356-462b-8cb1-42cf953cea0e',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'EventTypeID',
            'Event Type ID',
            NULL,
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
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fed7a0e8-9677-45b5-9aba-6912f0ed6de7' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'HostPoolID')) BEGIN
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
            'fed7a0e8-9677-45b5-9aba-6912f0ed6de7',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'HostPoolID',
            'Host Pool ID',
            NULL,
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
            'FAC5924A-43DA-42E6-903B-135C3D04EDEA',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2f7e49fb-23d9-4664-9f75-96d313097956' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'OrganizerUserID')) BEGIN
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
            '2f7e49fb-23d9-4664-9f75-96d313097956',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'OrganizerUserID',
            'Organizer User ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ab13ee39-15e2-43d6-9b1a-25b2d54b9680' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'AssignedHostUserIDsJSON')) BEGIN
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
            'ab13ee39-15e2-43d6-9b1a-25b2d54b9680',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'AssignedHostUserIDsJSON',
            'Assigned Host User I Ds JSON',
            'JSON array of assigned internal host UserIDs locked for this booking.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7d729d4f-f03f-4fd5-be72-1ba7aade9be9' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'WriteAvailabilityAccountID')) BEGIN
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
            '7d729d4f-f03f-4fd5-be72-1ba7aade9be9',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'WriteAvailabilityAccountID',
            'Write Availability Account ID',
            NULL,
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
            'E6C7224A-1867-4AFD-8942-C1213372E60D',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '003743b6-f73f-475f-8334-ee0ac2850b24' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'Title')) BEGIN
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
            '003743b6-f73f-475f-8334-ee0ac2850b24',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'Title',
            'Title',
            'Meeting title recorded on the booking and host calendar event.',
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '97423c13-6bdc-4039-a164-4b78e76cacad' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'StartAt')) BEGIN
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
            '97423c13-6bdc-4039-a164-4b78e76cacad',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'StartAt',
            'Start At',
            'UTC start instant of the booked meeting.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2797eb69-5522-4e01-b92a-0fcd07970144' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'EndAt')) BEGIN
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
            '2797eb69-5522-4e01-b92a-0fcd07970144',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'EndAt',
            'End At',
            'UTC end instant of the booked meeting.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8892ce66-b7b7-4f30-a95e-d71abed0ff08' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'ProtectedStartAt')) BEGIN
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
            '8892ce66-b7b7-4f30-a95e-d71abed0ff08',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'ProtectedStartAt',
            'Protected Start At',
            'UTC start instant including pre-buffer protection.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e1260eb9-95c1-4bb0-aa58-447eebfab619' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'ProtectedEndAt')) BEGIN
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
            'e1260eb9-95c1-4bb0-aa58-447eebfab619',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'ProtectedEndAt',
            'Protected End At',
            'UTC end instant including post-buffer protection.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8a16bc22-fd10-4391-9e5d-961d9e9e18bc' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'AnchorTimeZone')) BEGIN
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
            '8a16bc22-fd10-4391-9e5d-961d9e9e18bc',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'AnchorTimeZone',
            'Anchor Time Zone',
            'Authoritative IANA timezone anchored at booking creation for DST drift detection.',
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1b6309ee-e1c5-4451-a691-f2905cdbb1bf' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'LocalStart')) BEGIN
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
            '1b6309ee-e1c5-4451-a691-f2905cdbb1bf',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'LocalStart',
            'Local Start',
            'Local wall-clock start timestamp (YYYY-MM-DDTHH:mm:ss) in AnchorTimeZone.',
            'nvarchar',
            64,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '770864d7-7bb5-48b0-93be-6bbb363c2eed' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'BookingOffsetMinutes')) BEGIN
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
            '770864d7-7bb5-48b0-93be-6bbb363c2eed',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'BookingOffsetMinutes',
            'Booking Offset Minutes',
            'UTC offset in minutes observed for AnchorTimeZone at booking time to detect tzdata DST law changes.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0c7e12c1-a655-4f53-9924-cd5a63c42ef6' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'HostLocalDate')) BEGIN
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
            '0c7e12c1-a655-4f53-9924-cd5a63c42ef6',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'HostLocalDate',
            'Host Local Date',
            'Host local calendar date (YYYY-MM-DD) for fast daily booking cap queries.',
            'nvarchar',
            20,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '101a96be-e79c-4686-94cc-6450712e0c48' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'InviteeName')) BEGIN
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
            '101a96be-e79c-4686-94cc-6450712e0c48',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'InviteeName',
            'Invitee Name',
            'Primary invitee display name.',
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '09bbfd37-a921-4009-901b-f607d66dab31' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'InviteeEmail')) BEGIN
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
            '09bbfd37-a921-4009-901b-f607d66dab31',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'InviteeEmail',
            'Invitee Email',
            'Primary invitee email address.',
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7e8caff5-31f6-453b-9597-0c56e2c08b7b' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'InviteeTimeZone')) BEGIN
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
            '7e8caff5-31f6-453b-9597-0c56e2c08b7b',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'InviteeTimeZone',
            'Invitee Time Zone',
            'IANA timezone chosen by the invitee.',
            'nvarchar',
            200,
            0,
            0,
            0,
            'UTC',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c3f62c1e-25a4-4ad0-9979-874ee940f0fd' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'AdditionalGuestsJSON')) BEGIN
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
            'c3f62c1e-25a4-4ad0-9979-874ee940f0fd',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'AdditionalGuestsJSON',
            'Additional Guests JSON',
            'Optional JSON array of additional verified guest emails.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'cbc8d0c2-138e-4c49-9ce1-b20b157b4132' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'IntakeAnswersJSON')) BEGIN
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
            'cbc8d0c2-138e-4c49-9ce1-b20b157b4132',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'IntakeAnswersJSON',
            'Intake Answers JSON',
            'Optional JSON object of submitted inline or linked intake form answers.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '45d217f1-81f5-4402-982b-1f10ce5073dd' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'DurationMinutes')) BEGIN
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
            '45d217f1-81f5-4402-982b-1f10ce5073dd',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'DurationMinutes',
            'Duration Minutes',
            'Booked meeting duration in minutes.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '37c730c2-8fae-470b-99ec-a13fe80f1a29' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'Origin')) BEGIN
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
            '37c730c2-8fae-470b-99ec-a13fe80f1a29',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'Origin',
            'Origin',
            'Originating surface: PublicBooking, InboxScheduler, AgentAction, or TimePoll.',
            'nvarchar',
            60,
            0,
            0,
            0,
            'PublicBooking',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'dc63cfad-1521-4a5e-b439-a6bc134cec07' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'OperationKey')) BEGIN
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
            'dc63cfad-1521-4a5e-b439-a6bc134cec07',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'OperationKey',
            'Operation Key',
            'Deterministic idempotency key preventing duplicate bookings and duplicate external calendar events.',
            'nvarchar',
            256,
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
            1,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3dc28cbb-182a-4c4e-8e89-1538ed15fad1' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'Status')) BEGIN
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
            '3dc28cbb-182a-4c4e-8e89-1538ed15fad1',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'Status',
            'Status',
            'Booking lifecycle status: Held, PendingVerification, Confirming, Confirmed, Rescheduled, Cancelled, Expired, or Failed.',
            'nvarchar',
            60,
            0,
            0,
            0,
            'Held',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3d038bbe-7cb2-44e0-98e1-992df74ef09a' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'RiskLevel')) BEGIN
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
            '3d038bbe-7cb2-44e0-98e1-992df74ef09a',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'RiskLevel',
            'Risk Level',
            'Evaluated abuse-risk tier: Low, Elevated, or High.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Low',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '979721a5-f74a-4a93-8e03-c839d822f711' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'VerificationStatus')) BEGIN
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
            '979721a5-f74a-4a93-8e03-c839d822f711',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'VerificationStatus',
            'Verification Status',
            'Email verification state: NotRequired, Pending, Verified, or Failed.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'NotRequired',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '68c563a5-cbee-43bb-b92a-ae0a6be2913a' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'VerificationCodeHash')) BEGIN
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
            '68c563a5-cbee-43bb-b92a-ae0a6be2913a',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'VerificationCodeHash',
            'Verification Code Hash',
            'HMAC-SHA256 digest of the active 6-digit OTP verification code (never stored in plaintext).',
            'nvarchar',
            256,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '31306321-f399-4a2d-af46-e26b7220fd50' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'HoldExpiresAt')) BEGIN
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
            '31306321-f399-4a2d-af46-e26b7220fd50',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'HoldExpiresAt',
            'Hold Expires At',
            'UTC expiry timestamp for temporary reservation holds.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4dcbf5d1-915b-4c66-8f29-2335fbb4dc7f' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'ExternalEventID')) BEGIN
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
            '4dcbf5d1-915b-4c66-8f29-2335fbb4dc7f',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'ExternalEventID',
            'External Event ID',
            'Provider-assigned external calendar event ID used for idempotent updates and reschedule self-conflict exclusion.',
            'nvarchar',
            1000,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '63dae065-b0d1-406f-9af3-c47d3dc05094' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'ICalUID')) BEGIN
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
            '63dae065-b0d1-406f-9af3-c47d3dc05094',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'ICalUID',
            'I Cal UID',
            'iCalendar UID shared across attendees for cross-calendar correlation and self-conflict exclusion.',
            'nvarchar',
            1000,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7f5f3f48-c049-49f7-b4ce-4169c180db44' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'ConferenceURL')) BEGIN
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
            '7f5f3f48-c049-49f7-b4ce-4169c180db44',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'ConferenceURL',
            'Conference URL',
            'Provisioned video conference join URL (Teams, Google Meet, or MJ Meet).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b764606a-779f-4586-a150-23afbb3b55c2' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'ConferenceStatus')) BEGIN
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
            'b764606a-779f-4586-a150-23afbb3b55c2',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'ConferenceStatus',
            'Conference Status',
            'Asynchronous conferencing provisioning state: NotApplicable, Provisioned, PendingRetry, or Failed.',
            'nvarchar',
            60,
            0,
            0,
            0,
            'NotApplicable',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '41bffefe-6b5a-4e62-97bd-d94e6605104b' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'CancellationReason')) BEGIN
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
            '41bffefe-6b5a-4e62-97bd-d94e6605104b',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'CancellationReason',
            'Cancellation Reason',
            'Optional reason recorded when a booking is cancelled.',
            'nvarchar',
            1000,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9bc27272-d776-49b9-88c4-a4621cd4d0c4' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'Revision')) BEGIN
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
            '9bc27272-d776-49b9-88c4-a4621cd4d0c4',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'Revision',
            'Revision',
            'Monotonic booking revision incremented on every reschedule or cancel, automatically invalidating prior signed capability links.',
            'int',
            4,
            10,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f0240769-2093-4833-8131-242b92cf2fe4' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = '__mj_CreatedAt')) BEGIN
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
            'f0240769-2093-4833-8131-242b92cf2fe4',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '163abc0f-d4b6-417b-8bf3-4a062172891d' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '163abc0f-d4b6-417b-8bf3-4a062172891d',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '22d89243-f31e-4083-a670-d8bb3e571de7' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'ID')) BEGIN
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
            '22d89243-f31e-4083-a670-d8bb3e571de7',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b57a1d3b-b147-4fc2-b444-b04aeb52b28c' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'OwnerUserID')) BEGIN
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
            'b57a1d3b-b147-4fc2-b444-b04aeb52b28c',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'OwnerUserID',
            'Owner User ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'cfd1f36d-2273-4366-adce-814e07622e51' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'HostPoolID')) BEGIN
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
            'cfd1f36d-2273-4366-adce-814e07622e51',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'HostPoolID',
            'Host Pool ID',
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
            'FAC5924A-43DA-42E6-903B-135C3D04EDEA',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7ef244c7-bcdf-4060-93f1-3de642ecbb0b' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'DefaultScheduleID')) BEGIN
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
            '7ef244c7-bcdf-4060-93f1-3de642ecbb0b',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'DefaultScheduleID',
            'Default Schedule ID',
            NULL,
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
            '1CA46694-2076-474F-BF3A-B74ACAC82808',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ac5381dc-0d6d-4651-831c-c805504fcaec' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'PublicEndpointID')) BEGIN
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
            'ac5381dc-0d6d-4651-831c-c805504fcaec',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'PublicEndpointID',
            'Public Endpoint ID',
            NULL,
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
            '8B00BCF6-C9FC-47A4-8C9C-5EEA0A7CC34A',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '485a1b9f-84a8-4421-a50c-958ebf34b9ac' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'ProfileSlug')) BEGIN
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
            '485a1b9f-84a8-4421-a50c-958ebf34b9ac',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'ProfileSlug',
            'Profile Slug',
            'URL profile segment in /book/{profile}/{event}.',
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'aa6b5a19-045b-4503-a52b-74dc8a61e5a2' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'EventSlug')) BEGIN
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
            'aa6b5a19-045b-4503-a52b-74dc8a61e5a2',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'EventSlug',
            'Event Slug',
            'URL event segment in /book/{profile}/{event}.',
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '61116f44-bd9a-4625-b5bb-6a7094c78e92' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'Name')) BEGIN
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
            '61116f44-bd9a-4625-b5bb-6a7094c78e92',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'Name',
            'Name',
            'Public display title of the booking event type.',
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
            1,
            1,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '629020c6-3eb9-4915-9ea8-106f46bb28b9' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'Description')) BEGIN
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
            '629020c6-3eb9-4915-9ea8-106f46bb28b9',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'Description',
            'Description',
            'Public description shown to booking visitors.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c01fa7ff-6b14-4fe2-89df-5f6fd85d25ca' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'HostMode')) BEGIN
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
            'c01fa7ff-6b14-4fe2-89df-5f6fd85d25ca',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'HostMode',
            'Host Mode',
            'Booking host mode: OneOnOne, Collective, or RoundRobin.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'OneOnOne',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bf70e724-074c-407c-bf2f-e7998cd75063' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'DefaultDurationMinutes')) BEGIN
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
            'bf70e724-074c-407c-bf2f-e7998cd75063',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'DefaultDurationMinutes',
            'Default Duration Minutes',
            'Default meeting duration in minutes.',
            'int',
            4,
            10,
            0,
            0,
            '(30)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b9220783-8698-4217-b8e4-cb4c6bdff12e' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'AllowedDurationsJSON')) BEGIN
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
            'b9220783-8698-4217-b8e4-cb4c6bdff12e',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'AllowedDurationsJSON',
            'Allowed Durations JSON',
            'JSON array of allowed selectable durations in minutes (for example [15, 30, 45]).',
            'nvarchar',
            400,
            0,
            0,
            0,
            '[30]',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e500a9e6-6a3a-44d6-82e7-e17313ab9b31' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'StartIncrementMinutes')) BEGIN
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
            'e500a9e6-6a3a-44d6-82e7-e17313ab9b31',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'StartIncrementMinutes',
            'Start Increment Minutes',
            'Start-time slot grid increment in minutes.',
            'int',
            4,
            10,
            0,
            0,
            '(15)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '75576807-3abf-4a89-8dd7-5e431052b7bf' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'BufferBeforeMinutes')) BEGIN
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
            '75576807-3abf-4a89-8dd7-5e431052b7bf',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'BufferBeforeMinutes',
            'Buffer Before Minutes',
            'Conflict-only buffer minutes required before an adjacent busy event or booking (never clips working-hours start).',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7a6053ed-f851-4697-ba41-c1c50770d4d1' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'BufferAfterMinutes')) BEGIN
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
            '7a6053ed-f851-4697-ba41-c1c50770d4d1',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'BufferAfterMinutes',
            'Buffer After Minutes',
            'Conflict-only buffer minutes required after an adjacent busy event or booking.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0ec9a84f-2b2b-40d5-bcb9-2746b12bb094' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'MinimumNoticeMinutes')) BEGIN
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
            '0ec9a84f-2b2b-40d5-bcb9-2746b12bb094',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'MinimumNoticeMinutes',
            'Minimum Notice Minutes',
            'Minimum lead time in minutes required before a slot can be booked.',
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ee85334d-1f7f-465b-830d-7e2442ca42d8' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'RollingHorizonDays')) BEGIN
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
            'ee85334d-1f7f-465b-830d-7e2442ca42d8',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'RollingHorizonDays',
            'Rolling Horizon Days',
            'Rolling forward booking horizon in calendar days.',
            'int',
            4,
            10,
            0,
            0,
            '(30)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '615f76a6-4468-4649-ac25-5d54c534ff68' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'MaxBookingsPerDay')) BEGIN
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
            '615f76a6-4468-4649-ac25-5d54c534ff68',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'MaxBookingsPerDay',
            'Max Bookings Per Day',
            'Optional daily cap on confirmed bookings for this event type.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7a689a62-27db-429d-a6d7-6a652c1c22f4' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'MaxBookingsPerWeek')) BEGIN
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
            '7a689a62-27db-429d-a6d7-6a652c1c22f4',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'MaxBookingsPerWeek',
            'Max Bookings Per Week',
            'Optional weekly cap on confirmed bookings for this event type.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a5765203-4fc0-4260-bfaf-968c2ef4fdca' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'LocationMode')) BEGIN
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
            'a5765203-4fc0-4260-bfaf-968c2ef4fdca',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'LocationMode',
            'Location Mode',
            'Meeting location/conferencing strategy: AutoConference, Teams, GoogleMeet, MJMeet, InPerson, Phone, or Custom.',
            'nvarchar',
            60,
            0,
            0,
            0,
            'AutoConference',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7c69a38c-785d-4265-a191-8537cfcbe692' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'LocationDetails')) BEGIN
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
            '7c69a38c-785d-4265-a191-8537cfcbe692',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'LocationDetails',
            'Location Details',
            'Optional physical address, phone number, or custom meeting location instructions.',
            'nvarchar',
            1000,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9029ace6-ef5b-462f-8aa9-cf27604eff89' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'VerificationPolicy')) BEGIN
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
            '9029ace6-ef5b-462f-8aa9-cf27604eff89',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'VerificationPolicy',
            'Verification Policy',
            'Public visitor verification policy: RiskBased, AlwaysVerify, or RequestOnly.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'RiskBased',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ad24450f-8e53-4784-b6e5-fcfa4e6527d2' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'AllowGuests')) BEGIN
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
            'ad24450f-8e53-4784-b6e5-fcfa4e6527d2',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'AllowGuests',
            'Allow Guests',
            'Whether public invitees may add additional guest email addresses.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'dac9919f-187e-43e3-8f4b-ebbb2631a916' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'MaxAdditionalGuests')) BEGIN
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
            'dac9919f-187e-43e3-8f4b-ebbb2631a916',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'MaxAdditionalGuests',
            'Max Additional Guests',
            'Maximum number of additional guest emails allowed when AllowGuests is enabled.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7d26757c-0e29-4ae2-b560-97de4d143104' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'AllowReschedule')) BEGIN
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
            '7d26757c-0e29-4ae2-b560-97de4d143104',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'AllowReschedule',
            'Allow Reschedule',
            'Whether invitees can reschedule confirmed bookings using signed revision-bound links.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c330a57a-ec09-40d1-a8a0-b1968bceaacd' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'AllowCancel')) BEGIN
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
            'c330a57a-ec09-40d1-a8a0-b1968bceaacd',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'AllowCancel',
            'Allow Cancel',
            'Whether invitees can cancel confirmed bookings using signed revision-bound links.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4b98d06f-3ffb-4f22-8646-6d2cd8d90d8e' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'ChangeNoticeMinutes')) BEGIN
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
            '4b98d06f-3ffb-4f22-8646-6d2cd8d90d8e',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'ChangeNoticeMinutes',
            'Change Notice Minutes',
            'Minimum notice in minutes required before start time for self-service reschedule or cancellation.',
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5b6f3e91-2a34-41c2-9fb8-95efe066025f' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'InlineQuestionsJSON')) BEGIN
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
            '5b6f3e91-2a34-41c2-9fb8-95efe066025f',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'InlineQuestionsJSON',
            'Inline Questions JSON',
            'Optional typed JSON definition of lightweight inline intake questions.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f6f89e02-c012-438f-b9a0-8532c8353ec8' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'LinkedFormID')) BEGIN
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
            'f6f89e02-c012-438f-b9a0-8532c8353ec8',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'LinkedFormID',
            'Linked Form ID',
            'Optional soft reference ID to an MJ Forms definition (bizapps-forms) for rich intake and routing.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e8a8c2c8-028e-44b2-b8f5-ff4e77d982bd' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'PolicyRevision')) BEGIN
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
            'e8a8c2c8-028e-44b2-b8f5-ff4e77d982bd',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'PolicyRevision',
            'Policy Revision',
            'Monotonic policy revision incremented on material booking policy edits.',
            'int',
            4,
            10,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '55c9ca59-de07-4b39-b755-40dcaf0dccec' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'Status')) BEGIN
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
            '55c9ca59-de07-4b39-b755-40dcaf0dccec',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'Status',
            'Status',
            'Publication lifecycle status: Draft, Published, Paused, or Archived.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Published',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '0240f921-1daf-404c-8eab-1602f1bf91d3' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = '__mj_CreatedAt')) BEGIN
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
            '0240f921-1daf-404c-8eab-1602f1bf91d3',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'e099ff45-58b2-4b83-b61d-f0c21bb85a1c' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = '__mj_UpdatedAt')) BEGIN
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
            'e099ff45-58b2-4b83-b61d-f0c21bb85a1c',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f0dbad14-5ae0-442f-8de4-de06b4fcfb37' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = 'ID')) BEGIN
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
            'f0dbad14-5ae0-442f-8de4-de06b4fcfb37',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '62dd5d14-3253-42d8-b182-29320c384a5c' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = 'HostPoolID')) BEGIN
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
            '62dd5d14-3253-42d8-b182-29320c384a5c',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
            'HostPoolID',
            'Host Pool ID',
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
            'FAC5924A-43DA-42E6-903B-135C3D04EDEA',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b4feff1f-b029-4984-9b8d-4b881bbdc5a1' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = 'UserID')) BEGIN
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
            'b4feff1f-b029-4984-9b8d-4b881bbdc5a1',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '50c1e862-fde8-4e58-a906-01dfd56b9ed6' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = 'HostRole')) BEGIN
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
            '50c1e862-fde8-4e58-a906-01dfd56b9ed6',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
            'HostRole',
            'Host Role',
            'Role in the pool: Organizer, RequiredHost, or PoolMember.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'PoolMember',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '961aadb7-e02b-4bd6-9cab-0b285098a35d' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = 'WriteAvailabilityAccountID')) BEGIN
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
            '961aadb7-e02b-4bd6-9cab-0b285098a35d',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
            'WriteAvailabilityAccountID',
            'Write Availability Account ID',
            NULL,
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
            'E6C7224A-1867-4AFD-8942-C1213372E60D',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a32ef0ce-5c3a-441d-ada2-363c87b2057c' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = 'AvailabilityScheduleID')) BEGIN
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
            'a32ef0ce-5c3a-441d-ada2-363c87b2057c',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
            'AvailabilityScheduleID',
            'Availability Schedule ID',
            NULL,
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
            '1CA46694-2076-474F-BF3A-B74ACAC82808',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8f8ffd39-25af-4b69-af7d-d37cf422a2b1' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = 'Weight')) BEGIN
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
            '8f8ffd39-25af-4b69-af7d-d37cf422a2b1',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
            'Weight',
            'Weight',
            'Relative assignment weight for Weighted RoundRobin distribution.',
            'int',
            4,
            10,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8daa2a02-4c78-47c1-bb2e-7d11d82bf10d' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = 'Priority')) BEGIN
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
            '8daa2a02-4c78-47c1-bb2e-7d11d82bf10d',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
            'Priority',
            'Priority',
            'Priority rank for Priority distribution and deterministic tie-breaking (lower value = higher priority).',
            'int',
            4,
            10,
            0,
            0,
            '(100)',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4799f35a-7c96-4626-9295-1013900e3cb7' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = 'ConsentStatus')) BEGIN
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
            '4799f35a-7c96-4626-9295-1013900e3cb7',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
            'ConsentStatus',
            'Consent Status',
            'Explicit per-host consent status: Pending, Accepted, or Revoked. Unconsented hosts are never exposed in availability or booking.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5729cba9-df40-44fb-9bb8-98a5d623d844' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = 'ConsentedPolicyRevision')) BEGIN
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
            '5729cba9-df40-44fb-9bb8-98a5d623d844',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
            'ConsentedPolicyRevision',
            'Consented Policy Revision',
            'Host pool policy revision that this member explicitly consented to; must match HostPool.PolicyRevision to be eligible.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '18b93d4f-d4b2-46fa-bb95-10fc067b10b7' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = 'ConsentedAt')) BEGIN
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
            '18b93d4f-d4b2-46fa-bb95-10fc067b10b7',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
            'ConsentedAt',
            'Consented At',
            'UTC timestamp when the member accepted consent for the current policy revision.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b34430a9-e514-49bb-b283-9eb1f6497d53' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = 'LastAssignedAt')) BEGIN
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
            'b34430a9-e514-49bb-b283-9eb1f6497d53',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
            'LastAssignedAt',
            'Last Assigned At',
            'UTC timestamp of the most recent confirmed RoundRobin assignment for this host.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'fef1e21f-c546-4eaa-b66a-07e3b859c40b' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = 'ColdStartBaselineCount')) BEGIN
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
            'fef1e21f-c546-4eaa-b66a-07e3b859c40b',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
            'ColdStartBaselineCount',
            'Cold Start Baseline Count',
            'Cold-start baseline load seeded at pool average when a host joins or returns from OOO to avoid Day-1 lead flooding.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '34613122-ad9b-4b78-9104-bbabeb274de2' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = 'Status')) BEGIN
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
            '34613122-ad9b-4b78-9104-bbabeb274de2',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
            'Status',
            'Status',
            'Membership status: Active, Paused, or Removed.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Active',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'bcf1f878-cdf7-4981-81ff-33227e5355ff' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = '__mj_CreatedAt')) BEGIN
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
            'bcf1f878-cdf7-4981-81ff-33227e5355ff',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '15bbab81-4191-428e-acc1-688ccc0e151b' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '15bbab81-4191-428e-acc1-688ccc0e151b',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '15554e8e-5a46-41f8-8add-d9f730356d59' OR (EntityID = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND Name = 'ID')) BEGIN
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
            '15554e8e-5a46-41f8-8add-d9f730356d59',
            '1CA46694-2076-474F-BF3A-B74ACAC82808', -- Entity: MJ: Availability Schedules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'dd16bf28-d3e7-4bd2-a157-668016ed1a3f' OR (EntityID = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND Name = 'OwnerUserID')) BEGIN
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
            'dd16bf28-d3e7-4bd2-a157-668016ed1a3f',
            '1CA46694-2076-474F-BF3A-B74ACAC82808', -- Entity: MJ: Availability Schedules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808'),
            'OwnerUserID',
            'Owner User ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a164523a-56c8-4d31-a94b-be9479b861d2' OR (EntityID = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND Name = 'Name')) BEGIN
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
            'a164523a-56c8-4d31-a94b-be9479b861d2',
            '1CA46694-2076-474F-BF3A-B74ACAC82808', -- Entity: MJ: Availability Schedules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808'),
            'Name',
            'Name',
            'Display name of this availability schedule.',
            'nvarchar',
            300,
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
            1,
            1,
            0,
            1,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '301e2b94-a489-488d-b92e-9a7af22e1971' OR (EntityID = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND Name = 'TimeZone')) BEGIN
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
            '301e2b94-a489-488d-b92e-9a7af22e1971',
            '1CA46694-2076-474F-BF3A-B74ACAC82808', -- Entity: MJ: Availability Schedules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808'),
            'TimeZone',
            'Time Zone',
            'Authoritative IANA timezone identifier for evaluating working windows and date caps.',
            'nvarchar',
            200,
            0,
            0,
            0,
            'America/Chicago',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5c246007-ff26-4058-8429-d67e44bd5c52' OR (EntityID = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND Name = 'WeekStartsOn')) BEGIN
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
            '5c246007-ff26-4058-8429-d67e44bd5c52',
            '1CA46694-2076-474F-BF3A-B74ACAC82808', -- Entity: MJ: Availability Schedules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808'),
            'WeekStartsOn',
            'Week Starts On',
            'First day of week (0 = Sunday through 6 = Saturday).',
            'tinyint',
            1,
            3,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f1cb03af-bc55-4dc3-8544-af36856b4fdb' OR (EntityID = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND Name = 'IsDefault')) BEGIN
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
            'f1cb03af-bc55-4dc3-8544-af36856b4fdb',
            '1CA46694-2076-474F-BF3A-B74ACAC82808', -- Entity: MJ: Availability Schedules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808'),
            'IsDefault',
            'Is Default',
            'Whether this schedule is the owner default.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '660d9edc-f182-485d-93e6-80a7bf2f8355' OR (EntityID = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND Name = 'MaxBookingsPerDay')) BEGIN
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
            '660d9edc-f182-485d-93e6-80a7bf2f8355',
            '1CA46694-2076-474F-BF3A-B74ACAC82808', -- Entity: MJ: Availability Schedules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808'),
            'MaxBookingsPerDay',
            'Max Bookings Per Day',
            'Optional maximum confirmed bookings allowed per host local day.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b4889c18-af9b-4bc8-8658-2dc7588cd6e3' OR (EntityID = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND Name = 'MaxBookingsPerWeek')) BEGIN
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
            'b4889c18-af9b-4bc8-8658-2dc7588cd6e3',
            '1CA46694-2076-474F-BF3A-B74ACAC82808', -- Entity: MJ: Availability Schedules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808'),
            'MaxBookingsPerWeek',
            'Max Bookings Per Week',
            'Optional maximum confirmed bookings allowed per host local week.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f2090a9b-15b1-47f4-aa24-10e37a5e576b' OR (EntityID = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND Name = 'WeeklyWindowsJSON')) BEGIN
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
            'f2090a9b-15b1-47f4-aa24-10e37a5e576b',
            '1CA46694-2076-474F-BF3A-B74ACAC82808', -- Entity: MJ: Availability Schedules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808'),
            'WeeklyWindowsJSON',
            'Weekly Windows JSON',
            'Typed JSON array of weekly working-hour intervals in local wall-clock time.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'f42c6ac6-5f3f-41d2-9317-c4fc32109798' OR (EntityID = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND Name = 'DateOverridesJSON')) BEGIN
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
            'f42c6ac6-5f3f-41d2-9317-c4fc32109798',
            '1CA46694-2076-474F-BF3A-B74ACAC82808', -- Entity: MJ: Availability Schedules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808'),
            'DateOverridesJSON',
            'Date Overrides JSON',
            'Optional typed JSON array of date-specific closed or replacement working windows.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '87c21f22-da17-4597-bfa5-6e1c97f3b272' OR (EntityID = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND Name = 'Status')) BEGIN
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
            '87c21f22-da17-4597-bfa5-6e1c97f3b272',
            '1CA46694-2076-474F-BF3A-B74ACAC82808', -- Entity: MJ: Availability Schedules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808'),
            'Status',
            'Status',
            'Lifecycle status: Active or Archived.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Active',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '8c188bce-3220-438e-8329-f7e96ea3d1f6' OR (EntityID = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND Name = '__mj_CreatedAt')) BEGIN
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
            '8c188bce-3220-438e-8329-f7e96ea3d1f6',
            '1CA46694-2076-474F-BF3A-B74ACAC82808', -- Entity: MJ: Availability Schedules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '19efd146-ae62-4659-9692-1fe6f99406f8' OR (EntityID = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '19efd146-ae62-4659-9692-1fe6f99406f8',
            '1CA46694-2076-474F-BF3A-B74ACAC82808', -- Entity: MJ: Availability Schedules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '711bd511-dfa7-4d31-a44a-949d9c9df87a' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'ID')) BEGIN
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
            '711bd511-dfa7-4d31-a44a-949d9c9df87a',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7442077b-4911-425f-a522-9cabfdc71228' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'OwnerUserID')) BEGIN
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
            '7442077b-4911-425f-a522-9cabfdc71228',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
            'OwnerUserID',
            'Owner User ID',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ff0d8f71-3aac-4970-9702-b7a16297a188' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'UserConnectedAccountID')) BEGIN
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
            'ff0d8f71-3aac-4970-9702-b7a16297a188',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
            'UserConnectedAccountID',
            'User Connected Account ID',
            NULL,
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
            'B37E9516-3933-4B91-899B-9B192F025C71',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ed82d435-0163-4019-a6c3-623b93c9934f' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'InboxAccountID')) BEGIN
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
            'ed82d435-0163-4019-a6c3-623b93c9934f',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
            'InboxAccountID',
            'Inbox Account ID',
            NULL,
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
            '732C52C9-E214-4011-9292-83C0BFBEB87D',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '109f9458-c2f5-46e9-b3bd-c86e53ec3410' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'ProviderKey')) BEGIN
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
            '109f9458-c2f5-46e9-b3bd-c86e53ec3410',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
            'ProviderKey',
            'Provider Key',
            'Calendar provider key: MSGraph, Google, CalDAV, or LocalJson.',
            'nvarchar',
            128,
            0,
            0,
            0,
            'LocalJson',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7ccd38f5-e05e-4b35-8f07-529bac450b92' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'AccountIdentifier')) BEGIN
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
            '7ccd38f5-e05e-4b35-8f07-529bac450b92',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
            'AccountIdentifier',
            'Account Identifier',
            'Provider mailbox or account identifier used for calendar operations.',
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '92798a15-284d-4bac-8710-e21b5be8dad5' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'CalendarID')) BEGIN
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
            '92798a15-284d-4bac-8710-e21b5be8dad5',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
            'CalendarID',
            'Calendar ID',
            'Calendar identifier within the provider account (default primary).',
            'nvarchar',
            510,
            0,
            0,
            0,
            'primary',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'c57a2053-7785-4525-a9e4-ccc52af1c398' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'DisplayName')) BEGIN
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
            'c57a2053-7785-4525-a9e4-ccc52af1c398',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
            'DisplayName',
            'Display Name',
            'Human-friendly label for this calendar account (visible only to the owner).',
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
            0,
            0,
            0,
            'Search',
            GETUTCDATE(),
            GETUTCDATE()
         )
      END;

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '1add7c9b-516d-444b-9d2a-9acdf1de908d' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'IncludeInFreeBusy')) BEGIN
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
            '1add7c9b-516d-444b-9d2a-9acdf1de908d',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
            'IncludeInFreeBusy',
            'Include In Free Busy',
            'Whether this calendar contributes privacy-stripped busy blocks to unified free/busy calculations.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '6e9022a3-5c14-4761-822e-49a59d8ebff1' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'AvailabilityScope')) BEGIN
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
            '6e9022a3-5c14-4761-822e-49a59d8ebff1',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
            'AvailabilityScope',
            'Availability Scope',
            'Controls who may include this account in free/busy checks: Both (colleagues and public links), PublicOnly (hides cadence from internal colleagues), or OwnerOnly.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Both',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '52928a15-129a-47a6-b5f9-bffbf20b354d' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'ConflictCheckOnly')) BEGIN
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
            '52928a15-129a-47a6-b5f9-bffbf20b354d',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
            'ConflictCheckOnly',
            'Conflict Check Only',
            'When true, calendar is used strictly for busy conflict checks and never accepts booking writes.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a0b45403-447c-4aa8-9ab9-604c3287e7bf' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'IsDefaultWriteTarget')) BEGIN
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
            'a0b45403-447c-4aa8-9ab9-604c3287e7bf',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
            'IsDefaultWriteTarget',
            'Is Default Write Target',
            'Marks this calendar as the owner default write target for newly scheduled events.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '4559e39e-0c89-4db2-9d8f-09a29295061e' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'BlockTentative')) BEGIN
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
            '4559e39e-0c89-4db2-9d8f-09a29295061e',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
            'BlockTentative',
            'Block Tentative',
            'When true, Tentative events are projected as busy blocks.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '3240d681-85f4-4b60-b96c-91662df739ed' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'BlockWorkingElsewhere')) BEGIN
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
            '3240d681-85f4-4b60-b96c-91662df739ed',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
            'BlockWorkingElsewhere',
            'Block Working Elsewhere',
            'When true, Working Elsewhere events are projected as busy blocks.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'df63ac0c-a84d-4b55-a8f1-7b3ea3d485bb' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'ShadowSyncConfigJSON')) BEGIN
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
            'df63ac0c-a84d-4b55-a8f1-7b3ea3d485bb',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
            'ShadowSyncConfigJSON',
            'Shadow Sync Config JSON',
            'Optional JSON configuration for opt-in Phase 5 busy-block shadow sync targeting another calendar account.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '68bb4985-978c-4570-add9-97e9566e1231' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'HealthStatus')) BEGIN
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
            '68bb4985-978c-4570-add9-97e9566e1231',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
            'HealthStatus',
            'Health Status',
            'Current synchronization health of the calendar source: Healthy, Stale, TokenExpired, or Error.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Healthy',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '01218295-e642-4bd2-9f13-bf9825bbe7b6' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'LastSyncedAt')) BEGIN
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
            '01218295-e642-4bd2-9f13-bf9825bbe7b6',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
            'LastSyncedAt',
            'Last Synced At',
            'UTC timestamp when this account last refreshed its stored busy projection.',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'de9919b6-de80-48f6-b6a6-adc7bb934a03' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'Status')) BEGIN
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
            'de9919b6-de80-48f6-b6a6-adc7bb934a03',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
            'Status',
            'Status',
            'Lifecycle status of this availability account: Active, Paused, or Disconnected.',
            'nvarchar',
            40,
            0,
            0,
            0,
            'Active',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '94a91d0c-69e2-4b38-a20b-9bbd443246a5' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = '__mj_CreatedAt')) BEGIN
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
            '94a91d0c-69e2-4b38-a20b-9bbd443246a5',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '9681aada-75a8-4e53-b805-a2af07c62ca2' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = '__mj_UpdatedAt')) BEGIN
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
            '9681aada-75a8-4e53-b805-a2af07c62ca2',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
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

/* SQL text to sync entity unique keys (6 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('6380e757-23d8-4b5f-8465-b8ffd9f44c91', '1CA46694-2076-474F-BF3A-B74ACAC82808', 'UQ_AvailabilitySchedule_Owner_Name', 'OwnerUserID,Name', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('2ec976d8-a540-4a3f-bec1-d128381e51aa', '40148653-124C-4C8B-84D5-3D5603987B4E', 'UQ_CalendarAvailabilityProjection_Acct_Source', 'AvailabilityAccountID,SourceHash', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('a1f8e629-de9b-41f2-9ea7-ce6d012f26d4', '846B31FB-7F11-45CA-AED8-694F84AC6DA9', 'UQ_SchedulingEventType_Profile_Event', 'ProfileSlug,EventSlug', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('ee8e619d-5890-4b2b-bc12-0cbc5ddd6750', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', 'UQ_SchedulingHostPoolMember_Pool_User', 'HostPoolID,UserID', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('957eb8f2-a33e-402b-9b75-623227687019', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', 'UQ_SchedulingBooking_OperationKey', 'OperationKey', NULL);
INSERT INTO [${flyway:defaultSchema}].[EntityUniqueKey] ([ID], [EntityID], [Name], [FieldNames], [FilterDefinition]) VALUES ('66c02245-b493-4471-8c3d-6d64e4e700ef', 'E6C7224A-1867-4AFD-8942-C1213372E60D', 'UQ_CalendarAvailabilityAccount_Owner_Acct_Cal', 'OwnerUserID,ProviderKey,AccountIdentifier,CalendarID', NULL);

/* SQL text to sync entity indexes (16 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '9bac9db7-a38b-44ec-9ea9-a369c0c76067', '1CA46694-2076-474F-BF3A-B74ACAC82808', 'PK_AvailabilitySchedule', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND existing.[Name] = 'PK_AvailabilitySchedule');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a4415053-d881-463e-bcae-912091e83576', ei.[ID], '15554E8E-5A46-41F8-8ADD-D9F730356D59', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND ei.[Name] = 'PK_AvailabilitySchedule' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'cc52db8c-3941-47ba-876c-2bbe715e4946', '1CA46694-2076-474F-BF3A-B74ACAC82808', 'UQ_AvailabilitySchedule_Owner_Name', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND existing.[Name] = 'UQ_AvailabilitySchedule_Owner_Name');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7e26f4a9-d35b-469d-ac67-6bbc955f523f', ei.[ID], 'DD16BF28-D3E7-4BD2-A157-668016ED1A3F', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND ei.[Name] = 'UQ_AvailabilitySchedule_Owner_Name' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '3d289a87-6673-4ee5-84cd-e7e58b29ca41', ei.[ID], 'A164523A-56C8-4D31-A94B-BE9479B861D2', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND ei.[Name] = 'UQ_AvailabilitySchedule_Owner_Name' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '5b311414-3edb-4126-9822-9fbe8e9df08c', '40148653-124C-4C8B-84D5-3D5603987B4E', 'IX_CalendarAvailabilityProjection_Owner_Window', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E' AND existing.[Name] = 'IX_CalendarAvailabilityProjection_Owner_Window');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0b10cae6-dcaf-49ef-9417-1a12e7ec8175', ei.[ID], 'FDF03555-71BC-49D3-9B60-4405644621AF', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E' AND ei.[Name] = 'IX_CalendarAvailabilityProjection_Owner_Window' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'a1895a27-bfe3-4bdf-b965-de00196e4bf1', ei.[ID], 'A0018CDE-918B-4B78-86F4-94FD465C146A', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E' AND ei.[Name] = 'IX_CalendarAvailabilityProjection_Owner_Window' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '00198f56-6666-43e7-8c1f-bd7e797cf599', ei.[ID], 'B0749AA8-F066-457B-B8A7-B3EB4AF967CC', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E' AND ei.[Name] = 'IX_CalendarAvailabilityProjection_Owner_Window' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'a25205ec-d8c7-45e9-bc5b-b4bb9a9ff8d7', '40148653-124C-4C8B-84D5-3D5603987B4E', 'PK_CalendarAvailabilityProjection', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E' AND existing.[Name] = 'PK_CalendarAvailabilityProjection');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '19bf861a-3a1a-4443-b754-461a959b83a2', ei.[ID], '1D6BC209-86C6-4ABC-BAC9-E8E2847DB8E7', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E' AND ei.[Name] = 'PK_CalendarAvailabilityProjection' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'c39aa158-fe33-469f-9763-da77af6478f7', '40148653-124C-4C8B-84D5-3D5603987B4E', 'UQ_CalendarAvailabilityProjection_Acct_Source', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E' AND existing.[Name] = 'UQ_CalendarAvailabilityProjection_Acct_Source');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '2ff16ee5-8c16-4948-ae1f-25509623c3e3', ei.[ID], 'A8B0B19F-B153-4A40-ADA0-AA67E7D833AA', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E' AND ei.[Name] = 'UQ_CalendarAvailabilityProjection_Acct_Source' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0cc64d26-cfec-4d97-a98b-9d7ddba841b2', ei.[ID], 'B46935A5-C48A-4A13-A65A-EE8B96FF5E56', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E' AND ei.[Name] = 'UQ_CalendarAvailabilityProjection_Acct_Source' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'e0ed0c19-561e-4cb4-98d2-d597d01c68c9', '846B31FB-7F11-45CA-AED8-694F84AC6DA9', 'PK_SchedulingEventType', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND existing.[Name] = 'PK_SchedulingEventType');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '0f2c9fea-4bd8-4b0f-b854-567b7a16ef89', ei.[ID], '22D89243-F31E-4083-A670-D8BB3E571DE7', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND ei.[Name] = 'PK_SchedulingEventType' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'bf3d665a-dd97-47de-83eb-885249d684a6', '846B31FB-7F11-45CA-AED8-694F84AC6DA9', 'UQ_SchedulingEventType_Profile_Event', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND existing.[Name] = 'UQ_SchedulingEventType_Profile_Event');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '5ccb4cc0-0b7a-498a-8ece-52cc6c97e83b', ei.[ID], '485A1B9F-84A8-4421-A50C-958EBF34B9AC', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND ei.[Name] = 'UQ_SchedulingEventType_Profile_Event' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c10476ad-2db2-49b9-8f59-b83e10aaa1c7', ei.[ID], 'AA6B5A19-045B-4503-A52B-74DC8A61E5A2', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND ei.[Name] = 'UQ_SchedulingEventType_Profile_Event' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '853ba6b1-02d2-4240-b86b-030d43215688', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', 'PK_SchedulingHostPoolMember', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND existing.[Name] = 'PK_SchedulingHostPoolMember');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd05fdf77-aeb2-4232-b100-482f911feb91', ei.[ID], 'F0DBAD14-5AE0-442F-8DE4-DE06B4FCFB37', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND ei.[Name] = 'PK_SchedulingHostPoolMember' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'ebc4e400-e584-498e-a682-90da9243762e', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', 'UQ_SchedulingHostPoolMember_Pool_User', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND existing.[Name] = 'UQ_SchedulingHostPoolMember_Pool_User');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1fdc81fc-0215-4437-942b-17c528c3e947', ei.[ID], '62DD5D14-3253-42D8-B182-29320C384A5C', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND ei.[Name] = 'UQ_SchedulingHostPoolMember_Pool_User' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '972de167-ce61-4eb0-a4d8-62085a37cc53', ei.[ID], 'B4FEFF1F-B029-4984-9B8D-4B881BBDC5A1', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND ei.[Name] = 'UQ_SchedulingHostPoolMember_Pool_User' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'e5aa81a7-97f5-4bdb-941f-30b2b2dcc21a', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', 'IX_SchedulingBooking_Event_HostDate', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND existing.[Name] = 'IX_SchedulingBooking_Event_HostDate');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '21d139ca-6a42-4608-9de5-bc5d8265382b', ei.[ID], '791B8131-0356-462B-8CB1-42CF953CEA0E', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND ei.[Name] = 'IX_SchedulingBooking_Event_HostDate' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '36b31308-b0b3-4c35-96e0-6a5fa83eb47d', ei.[ID], '0C7E12C1-A655-4F53-9924-CD5A63C42EF6', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND ei.[Name] = 'IX_SchedulingBooking_Event_HostDate' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '26dd605a-7bd3-49c5-8e05-d3e83f929665', ei.[ID], '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND ei.[Name] = 'IX_SchedulingBooking_Event_HostDate' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '6d1ef338-3f34-434a-b1e9-b04b3a738373', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', 'IX_SchedulingBooking_Organizer_Window', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND existing.[Name] = 'IX_SchedulingBooking_Organizer_Window');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '78687f0e-bc9e-4cc1-9bc3-6dd84c34f092', ei.[ID], '2F7E49FB-23D9-4664-9F75-96D313097956', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND ei.[Name] = 'IX_SchedulingBooking_Organizer_Window' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd60ecf11-5608-4d6d-bf87-aba85345b5cf', ei.[ID], '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND ei.[Name] = 'IX_SchedulingBooking_Organizer_Window' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '041aea34-0355-4aee-8b8b-b7a3dd92d48c', ei.[ID], '8892CE66-B7B7-4F30-A95E-D71ABED0FF08', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND ei.[Name] = 'IX_SchedulingBooking_Organizer_Window' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '76ba2a18-e29e-47bc-a6f1-904139b71abf', ei.[ID], 'E1260EB9-95C1-4BB0-AA58-447EEBFAB619', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND ei.[Name] = 'IX_SchedulingBooking_Organizer_Window' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '66a06f34-75f3-4bb3-b23d-ed4cd2619b53', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', 'PK_SchedulingBooking', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND existing.[Name] = 'PK_SchedulingBooking');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b67f4bd2-0511-4ad7-9dfc-797dcaf02b41', ei.[ID], 'BB2AA8FC-8790-4D5A-B6D4-C7DDB45603E0', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND ei.[Name] = 'PK_SchedulingBooking' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '7a096c4a-ed2f-4336-8688-6ef43b4f17b9', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', 'UQ_SchedulingBooking_OperationKey', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND existing.[Name] = 'UQ_SchedulingBooking_OperationKey');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '1ada5aad-943e-4829-95ba-351d32b8a489', ei.[ID], 'DC63CFAD-1521-4A5E-B439-A6BC134CEC07', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND ei.[Name] = 'UQ_SchedulingBooking_OperationKey' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '97ff4a91-3dab-4013-b60f-683b0b9d5de6', 'E6C7224A-1867-4AFD-8942-C1213372E60D', 'PK_CalendarAvailabilityAccount', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND existing.[Name] = 'PK_CalendarAvailabilityAccount');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '7b4f3569-8225-44d1-9e70-3fc732ee2f9a', ei.[ID], '711BD511-DFA7-4D31-A44A-949D9C9DF87A', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND ei.[Name] = 'PK_CalendarAvailabilityAccount' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '9507735e-8a49-4d87-a05c-363269f21e8f', 'E6C7224A-1867-4AFD-8942-C1213372E60D', 'UQ_CalendarAvailabilityAccount_Owner_Acct_Cal', 'BTree', 'NONCLUSTERED', 1, 0, 0, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND existing.[Name] = 'UQ_CalendarAvailabilityAccount_Owner_Acct_Cal');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f88e9e88-7a7d-42b0-a779-937de6d48831', ei.[ID], '7442077B-4911-425F-A522-9CABFDC71228', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND ei.[Name] = 'UQ_CalendarAvailabilityAccount_Owner_Acct_Cal' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'd8aa168e-608f-4a0f-a3c6-7666ea984bf0', ei.[ID], '109F9458-C2F5-46E9-B3BD-C86E53EC3410', NULL, 2, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND ei.[Name] = 'UQ_CalendarAvailabilityAccount_Owner_Acct_Cal' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 2);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b4ccfd6c-3f88-420a-abad-030e15646847', ei.[ID], '7CCD38F5-E05E-4B35-8F07-529BAC450B92', NULL, 3, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND ei.[Name] = 'UQ_CalendarAvailabilityAccount_Owner_Acct_Cal' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 3);
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '43107173-72e5-4c59-845d-72acf3c03ab0', ei.[ID], '92798A15-284D-4BAC-8710-E21B5BE8DAD5', NULL, 4, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND ei.[Name] = 'UQ_CalendarAvailabilityAccount_Owner_Acct_Cal' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 4);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'add0ecb4-5565-40bf-833a-79c6ec050e81', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA', 'PK_SchedulingHostPool', 'BTree', 'CLUSTERED', 1, 1, 1, NULL, 0, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND existing.[Name] = 'PK_SchedulingHostPool');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '843eab00-70cd-4896-820d-fb7f9307089a', ei.[ID], '3202249F-D16C-4AA6-9C2B-96C859600792', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND ei.[Name] = 'PK_SchedulingHostPool' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

/* SQL text to sync 3 entity field value row(s) for entity field ID 50C1E862-FDE8-4E58-A906-01DFD56B9ED6 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('aad8d8d3-9294-44ca-8d1d-ab9a33c8181c', '50C1E862-FDE8-4E58-A906-01DFD56B9ED6', 1, 'Organizer', 'Organizer', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('bd10e269-a07d-451d-8977-6bae25b014dd', '50C1E862-FDE8-4E58-A906-01DFD56B9ED6', 2, 'PoolMember', 'PoolMember', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('6ad4fd47-a3f7-4ca7-a412-bebabc7ed3ec', '50C1E862-FDE8-4E58-A906-01DFD56B9ED6', 3, 'RequiredHost', 'RequiredHost', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 50C1E862-FDE8-4E58-A906-01DFD56B9ED6 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='50C1E862-FDE8-4E58-A906-01DFD56B9ED6';

/* SQL text to sync 3 entity field value row(s) for entity field ID 4799F35A-7C96-4626-9295-1013900E3CB7 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('49cde219-6fe7-4ae5-8e43-ae916f641659', '4799F35A-7C96-4626-9295-1013900E3CB7', 1, 'Accepted', 'Accepted', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('3b2964a3-16be-40e2-918b-4714cc3fd15a', '4799F35A-7C96-4626-9295-1013900E3CB7', 2, 'Pending', 'Pending', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e99f7554-36dc-45ac-a810-d92fdd4cd554', '4799F35A-7C96-4626-9295-1013900E3CB7', 3, 'Revoked', 'Revoked', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 4799F35A-7C96-4626-9295-1013900E3CB7 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='4799F35A-7C96-4626-9295-1013900E3CB7';

/* SQL text to sync 3 entity field value row(s) for entity field ID 34613122-AD9B-4B78-9104-BBABEB274DE2 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('834f8a20-10da-45c2-a6b8-1778ee8fcf3f', '34613122-AD9B-4B78-9104-BBABEB274DE2', 1, 'Active', 'Active', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('4572ccf7-4858-4fc5-810e-1f5bb9b35e59', '34613122-AD9B-4B78-9104-BBABEB274DE2', 2, 'Paused', 'Paused', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('17f1003a-7d00-43d4-ba2d-fa4517fb2c06', '34613122-AD9B-4B78-9104-BBABEB274DE2', 3, 'Removed', 'Removed', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 34613122-AD9B-4B78-9104-BBABEB274DE2 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='34613122-AD9B-4B78-9104-BBABEB274DE2';

/* SQL text to sync 3 entity field value row(s) for entity field ID C01FA7FF-6B14-4FE2-89DF-5F6FD85D25CA */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ac882e44-8d7c-4b1d-b20d-dcbea03ac10a', 'C01FA7FF-6B14-4FE2-89DF-5F6FD85D25CA', 1, 'Collective', 'Collective', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('0ad29808-2cb4-459b-b90c-3f01f1f19d1a', 'C01FA7FF-6B14-4FE2-89DF-5F6FD85D25CA', 2, 'OneOnOne', 'OneOnOne', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('171fd783-dd27-4f6a-8dbc-14fc705a615d', 'C01FA7FF-6B14-4FE2-89DF-5F6FD85D25CA', 3, 'RoundRobin', 'RoundRobin', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID C01FA7FF-6B14-4FE2-89DF-5F6FD85D25CA */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='C01FA7FF-6B14-4FE2-89DF-5F6FD85D25CA';

/* SQL text to sync 7 entity field value row(s) for entity field ID A5765203-4FC0-4260-BFAF-968C2EF4FDCA */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('eef2c910-c881-4a51-9cee-a9f9166f35e6', 'A5765203-4FC0-4260-BFAF-968C2EF4FDCA', 1, 'AutoConference', 'AutoConference', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('5d1b4b3e-5566-4934-ba41-8e9b4bfc7e06', 'A5765203-4FC0-4260-BFAF-968C2EF4FDCA', 2, 'Custom', 'Custom', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8f6f26d5-2d04-4c77-8f1d-3ede5c2b9890', 'A5765203-4FC0-4260-BFAF-968C2EF4FDCA', 3, 'GoogleMeet', 'GoogleMeet', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('b51a2191-2065-4222-b9a5-49f383103cf6', 'A5765203-4FC0-4260-BFAF-968C2EF4FDCA', 4, 'InPerson', 'InPerson', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('37398426-4830-4964-884b-1aa9591cf28f', 'A5765203-4FC0-4260-BFAF-968C2EF4FDCA', 5, 'MJMeet', 'MJMeet', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('eb0491ea-f634-4fa6-8463-3dc673470032', 'A5765203-4FC0-4260-BFAF-968C2EF4FDCA', 6, 'Phone', 'Phone', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('571193a4-6046-4164-a535-fe6efd5c747d', 'A5765203-4FC0-4260-BFAF-968C2EF4FDCA', 7, 'Teams', 'Teams', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID A5765203-4FC0-4260-BFAF-968C2EF4FDCA */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='A5765203-4FC0-4260-BFAF-968C2EF4FDCA';

/* SQL text to sync 3 entity field value row(s) for entity field ID 9029ACE6-EF5B-462F-8AA9-CF27604EFF89 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d9c41cef-1c42-41b3-ae19-062feabb5107', '9029ACE6-EF5B-462F-8AA9-CF27604EFF89', 1, 'AlwaysVerify', 'AlwaysVerify', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('366d4545-76e7-4399-8a11-93132f176d34', '9029ACE6-EF5B-462F-8AA9-CF27604EFF89', 2, 'RequestOnly', 'RequestOnly', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('fbc2fdda-f85a-40b8-9c47-c110a1a4498f', '9029ACE6-EF5B-462F-8AA9-CF27604EFF89', 3, 'RiskBased', 'RiskBased', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 9029ACE6-EF5B-462F-8AA9-CF27604EFF89 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='9029ACE6-EF5B-462F-8AA9-CF27604EFF89';

/* SQL text to sync 4 entity field value row(s) for entity field ID 55C9CA59-DE07-4B39-B755-40DCAF0DCCEC */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('42fc52de-5727-43a9-b9a2-48de3762a70d', '55C9CA59-DE07-4B39-B755-40DCAF0DCCEC', 1, 'Archived', 'Archived', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('b525ab19-0113-4fa5-bd35-6fcc6a2aced0', '55C9CA59-DE07-4B39-B755-40DCAF0DCCEC', 2, 'Draft', 'Draft', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e6308784-979e-4462-9101-2eb6b71fdecd', '55C9CA59-DE07-4B39-B755-40DCAF0DCCEC', 3, 'Paused', 'Paused', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('9dd5623d-b30d-40d1-8d5b-be1e73c9e349', '55C9CA59-DE07-4B39-B755-40DCAF0DCCEC', 4, 'Published', 'Published', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 55C9CA59-DE07-4B39-B755-40DCAF0DCCEC */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='55C9CA59-DE07-4B39-B755-40DCAF0DCCEC';

/* SQL text to sync 4 entity field value row(s) for entity field ID 37C730C2-8FAE-470B-99EC-A13FE80F1A29 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d69be76e-fb5a-4e99-aa84-5c5dfd543f91', '37C730C2-8FAE-470B-99EC-A13FE80F1A29', 1, 'AgentAction', 'AgentAction', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('9d525f75-a73c-412f-b356-6db0baf688d8', '37C730C2-8FAE-470B-99EC-A13FE80F1A29', 2, 'InboxScheduler', 'InboxScheduler', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('6c6c937b-3818-4af7-b247-8b58b7724110', '37C730C2-8FAE-470B-99EC-A13FE80F1A29', 3, 'PublicBooking', 'PublicBooking', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('07b0ace9-a627-454f-9e74-9e37069b4b70', '37C730C2-8FAE-470B-99EC-A13FE80F1A29', 4, 'TimePoll', 'TimePoll', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 37C730C2-8FAE-470B-99EC-A13FE80F1A29 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='37C730C2-8FAE-470B-99EC-A13FE80F1A29';

/* SQL text to sync 8 entity field value row(s) for entity field ID 3DC28CBB-182A-4C4E-8E89-1538ED15FAD1 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8866f876-f2de-4aaf-a31b-3414f9902ee7', '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1', 1, 'Cancelled', 'Cancelled', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('69c11a26-c1bd-4702-8834-6f40965cd812', '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1', 2, 'Confirmed', 'Confirmed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('7a67741b-0fc5-49ec-8483-88f9e529acec', '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1', 3, 'Confirming', 'Confirming', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('3578d2b0-1da3-4fd8-a4a5-ab61599e4d83', '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1', 4, 'Expired', 'Expired', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e28ea885-d284-4c29-8ee4-5f771d9cf930', '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1', 5, 'Failed', 'Failed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('aff25bc3-8726-4b6f-8a81-9d82beb9a5d2', '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1', 6, 'Held', 'Held', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('eb6fc31b-2162-4323-9c18-a8168c7cb577', '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1', 7, 'PendingVerification', 'PendingVerification', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('09c06a8b-9418-465f-8e1a-ddd88222dfd2', '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1', 8, 'Rescheduled', 'Rescheduled', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 3DC28CBB-182A-4C4E-8E89-1538ED15FAD1 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='3DC28CBB-182A-4C4E-8E89-1538ED15FAD1';

/* SQL text to sync 3 entity field value row(s) for entity field ID 3D038BBE-7CB2-44E0-98E1-992DF74EF09A */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('25595720-bdd2-4ef6-8683-4839dac9eeaf', '3D038BBE-7CB2-44E0-98E1-992DF74EF09A', 1, 'Elevated', 'Elevated', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('1bb6b404-e6f9-4118-9143-c78564973f91', '3D038BBE-7CB2-44E0-98E1-992DF74EF09A', 2, 'High', 'High', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('ea6431a4-3e84-4a71-8c84-406b67e68a56', '3D038BBE-7CB2-44E0-98E1-992DF74EF09A', 3, 'Low', 'Low', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 3D038BBE-7CB2-44E0-98E1-992DF74EF09A */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='3D038BBE-7CB2-44E0-98E1-992DF74EF09A';

/* SQL text to sync 4 entity field value row(s) for entity field ID 979721A5-F74A-4A93-8E03-C839D822F711 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('974e3a16-b470-4ff1-b4a8-e6114e5a41f8', '979721A5-F74A-4A93-8E03-C839D822F711', 1, 'Failed', 'Failed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d757784e-f6bb-4136-aade-2dc92c44c7b2', '979721A5-F74A-4A93-8E03-C839D822F711', 2, 'NotRequired', 'NotRequired', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('68bd10ff-1dc4-4e82-a499-c31e1f3d458f', '979721A5-F74A-4A93-8E03-C839D822F711', 3, 'Pending', 'Pending', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('feaa955e-62e8-4742-8a13-dec045c9edf0', '979721A5-F74A-4A93-8E03-C839D822F711', 4, 'Verified', 'Verified', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 979721A5-F74A-4A93-8E03-C839D822F711 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='979721A5-F74A-4A93-8E03-C839D822F711';

/* SQL text to sync 4 entity field value row(s) for entity field ID B764606A-779F-4586-A150-23AFBB3B55C2 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('fe4bd6fb-0962-4e86-a1bb-3845f55503cb', 'B764606A-779F-4586-A150-23AFBB3B55C2', 1, 'Failed', 'Failed', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('08c361c9-7f82-431e-9c97-e983b757202d', 'B764606A-779F-4586-A150-23AFBB3B55C2', 2, 'NotApplicable', 'NotApplicable', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('7f0e00c9-884f-49ba-b198-355eb396b33d', 'B764606A-779F-4586-A150-23AFBB3B55C2', 3, 'PendingRetry', 'PendingRetry', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('bf362dcc-a09a-4c1e-b41e-6e07d7332ae1', 'B764606A-779F-4586-A150-23AFBB3B55C2', 4, 'Provisioned', 'Provisioned', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID B764606A-779F-4586-A150-23AFBB3B55C2 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='B764606A-779F-4586-A150-23AFBB3B55C2';

/* SQL text to sync 1 entity field value row(s) for entity field ID 29B5AE62-1358-441F-861E-7404F74D287A */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('72775e37-c4a8-4cee-9d26-a3bf0dac4f33', '29B5AE62-1358-441F-861E-7404F74D287A', 1, 'Booking', 'Booking', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to sync 4 entity field value row(s) for entity field ID 109F9458-C2F5-46E9-B3BD-C86E53EC3410 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('61340d05-20c1-48fd-b648-5c4d0f356807', '109F9458-C2F5-46E9-B3BD-C86E53EC3410', 1, 'CalDAV', 'CalDAV', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('45bd5ace-7129-4f9f-8011-5034600c337a', '109F9458-C2F5-46E9-B3BD-C86E53EC3410', 2, 'Google', 'Google', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('cda1d8cd-b0dc-4ec2-96f2-b113880d5a7f', '109F9458-C2F5-46E9-B3BD-C86E53EC3410', 3, 'LocalJson', 'LocalJson', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('67ae7ef2-a062-47ad-bab6-9dce789fe1fe', '109F9458-C2F5-46E9-B3BD-C86E53EC3410', 4, 'MSGraph', 'MSGraph', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 109F9458-C2F5-46E9-B3BD-C86E53EC3410 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='109F9458-C2F5-46E9-B3BD-C86E53EC3410';

/* SQL text to sync 3 entity field value row(s) for entity field ID 6E9022A3-5C14-4761-822E-49A59D8EBFF1 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c85e7807-b814-4aa6-afa2-ecb3f6bad43b', '6E9022A3-5C14-4761-822E-49A59D8EBFF1', 1, 'Both', 'Both', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('6ac98436-2cdb-4c16-a74b-95ba4a1e6a54', '6E9022A3-5C14-4761-822E-49A59D8EBFF1', 2, 'OwnerOnly', 'OwnerOnly', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('d49f3cd6-82a7-410b-8690-7ff88c8fd095', '6E9022A3-5C14-4761-822E-49A59D8EBFF1', 3, 'PublicOnly', 'PublicOnly', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 6E9022A3-5C14-4761-822E-49A59D8EBFF1 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='6E9022A3-5C14-4761-822E-49A59D8EBFF1';

/* SQL text to sync 4 entity field value row(s) for entity field ID 68BB4985-978C-4570-ADD9-97E9566E1231 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('0cf47b2e-cc08-40ef-84e2-3d700dcd2f4f', '68BB4985-978C-4570-ADD9-97E9566E1231', 1, 'Error', 'Error', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e6326e0c-947a-4c90-b051-204dc0773d26', '68BB4985-978C-4570-ADD9-97E9566E1231', 2, 'Healthy', 'Healthy', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('98e33cb3-1d12-4c68-b69e-3538072043d3', '68BB4985-978C-4570-ADD9-97E9566E1231', 3, 'Stale', 'Stale', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('fd85e2af-556d-4ce4-8b08-d3b8c713c9d6', '68BB4985-978C-4570-ADD9-97E9566E1231', 4, 'TokenExpired', 'TokenExpired', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 68BB4985-978C-4570-ADD9-97E9566E1231 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='68BB4985-978C-4570-ADD9-97E9566E1231';

/* SQL text to sync 3 entity field value row(s) for entity field ID DE9919B6-DE80-48F6-B6A6-ADC7BB934A03 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('54b65e3a-4b8e-47c7-8d11-51a71b8304ab', 'DE9919B6-DE80-48F6-B6A6-ADC7BB934A03', 1, 'Active', 'Active', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e3ce721a-7597-4c98-bd8d-69f8f3566254', 'DE9919B6-DE80-48F6-B6A6-ADC7BB934A03', 2, 'Disconnected', 'Disconnected', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('753ad197-520c-48c2-83eb-88db29b0b018', 'DE9919B6-DE80-48F6-B6A6-ADC7BB934A03', 3, 'Paused', 'Paused', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID DE9919B6-DE80-48F6-B6A6-ADC7BB934A03 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='DE9919B6-DE80-48F6-B6A6-ADC7BB934A03';

/* SQL text to sync 4 entity field value row(s) for entity field ID 114504A0-2306-4965-A158-BC5B53FDF5C9 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('3abe09ca-1811-4df0-89b5-e0e2abc4f6eb', '114504A0-2306-4965-A158-BC5B53FDF5C9', 1, 'Busy', 'Busy', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('7953fd94-d5ad-4c64-9f81-4eb8ac6fcc2d', '114504A0-2306-4965-A158-BC5B53FDF5C9', 2, 'OOO', 'OOO', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8639c9e9-feba-45e0-b257-82bd00ec524d', '114504A0-2306-4965-A158-BC5B53FDF5C9', 3, 'Tentative', 'Tentative', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('e22ab4b9-c2fb-4693-aee7-9419c4abbe48', '114504A0-2306-4965-A158-BC5B53FDF5C9', 4, 'Unverified', 'Unverified', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 114504A0-2306-4965-A158-BC5B53FDF5C9 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='114504A0-2306-4965-A158-BC5B53FDF5C9';

/* SQL text to sync 3 entity field value row(s) for entity field ID DE53F09C-85F6-4717-96E8-401B9197D43F */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('f745ac01-eb94-47bc-a6b3-89ec44aefc79', 'DE53F09C-85F6-4717-96E8-401B9197D43F', 1, 'Both', 'Both', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('57e7d1b2-19b1-4fa3-826c-4a67fc1a7813', 'DE53F09C-85F6-4717-96E8-401B9197D43F', 2, 'OwnerOnly', 'OwnerOnly', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('bb17d718-2284-4264-9cf8-303d1f79c5cc', 'DE53F09C-85F6-4717-96E8-401B9197D43F', 3, 'PublicOnly', 'PublicOnly', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID DE53F09C-85F6-4717-96E8-401B9197D43F */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='DE53F09C-85F6-4717-96E8-401B9197D43F';

/* SQL text to sync 2 entity field value row(s) for entity field ID 87C21F22-DA17-4597-BFA5-6E1C97F3B272 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('7dd69d0d-05fd-406f-a453-b4f3eb319d28', '87C21F22-DA17-4597-BFA5-6E1C97F3B272', 1, 'Active', 'Active', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c82c9277-2b04-4c90-9bbc-b6222ad29416', '87C21F22-DA17-4597-BFA5-6E1C97F3B272', 2, 'Archived', 'Archived', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 87C21F22-DA17-4597-BFA5-6E1C97F3B272 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='87C21F22-DA17-4597-BFA5-6E1C97F3B272';

/* SQL text to sync 3 entity field value row(s) for entity field ID 2CA1B09A-998C-4097-81D7-CE2E04C5DFCA */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('2b1d383f-e8bd-4791-b28a-71b574b4fbf0', '2CA1B09A-998C-4097-81D7-CE2E04C5DFCA', 1, 'Collective', 'Collective', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('1eb8bb96-c705-4115-b62a-8b492408cf98', '2CA1B09A-998C-4097-81D7-CE2E04C5DFCA', 2, 'OneOnOne', 'OneOnOne', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('73383736-845b-47ed-be50-110513ddd484', '2CA1B09A-998C-4097-81D7-CE2E04C5DFCA', 3, 'RoundRobin', 'RoundRobin', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 2CA1B09A-998C-4097-81D7-CE2E04C5DFCA */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='2CA1B09A-998C-4097-81D7-CE2E04C5DFCA';

/* SQL text to sync 3 entity field value row(s) for entity field ID 7444CB61-F2F4-4F5E-B0FB-EBA7BB73C2FF */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('895558cb-1977-48bf-9ee3-ece2a9743120', '7444CB61-F2F4-4F5E-B0FB-EBA7BB73C2FF', 1, 'Balanced', 'Balanced', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('3b39bace-2e95-4fe8-94a9-8185ba34c25a', '7444CB61-F2F4-4F5E-B0FB-EBA7BB73C2FF', 2, 'Priority', 'Priority', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('8acf5e7d-7755-489c-89a8-d648b5a6eacd', '7444CB61-F2F4-4F5E-B0FB-EBA7BB73C2FF', 3, 'Weighted', 'Weighted', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID 7444CB61-F2F4-4F5E-B0FB-EBA7BB73C2FF */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='7444CB61-F2F4-4F5E-B0FB-EBA7BB73C2FF';

/* SQL text to sync 3 entity field value row(s) for entity field ID FF922410-006C-4BD0-9477-D6B9A6A5D942 */
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('87cc7b02-0d1a-4905-83b7-0cffa4fa603b', 'FF922410-006C-4BD0-9477-D6B9A6A5D942', 1, 'Active', 'Active', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('538634f2-ba75-4726-b517-f7055d816a7a', 'FF922410-006C-4BD0-9477-D6B9A6A5D942', 2, 'Archived', 'Archived', 'Check', GETUTCDATE(), GETUTCDATE());
INSERT INTO [${flyway:defaultSchema}].[EntityFieldValue]
                                       ([ID], [EntityFieldID], [Sequence], [Value], [Code], [Source], [__mj_CreatedAt], [__mj_UpdatedAt])
                                    VALUES
                                       ('c1f9b362-634a-4a79-96e5-e2f8c8189ec0', 'FF922410-006C-4BD0-9477-D6B9A6A5D942', 3, 'Paused', 'Paused', 'Check', GETUTCDATE(), GETUTCDATE());

/* SQL text to update ValueListType for entity field ID FF922410-006C-4BD0-9477-D6B9A6A5D942 */
UPDATE [${flyway:defaultSchema}].[EntityField] SET ValueListType='List' WHERE ID='FF922410-006C-4BD0-9477-D6B9A6A5D942';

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


/* Create Entity Relationship: MJ: Scheduling Host Pools -> MJ: Scheduling Bookings (One To Many via HostPoolID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '73d6a91e-df4b-4451-a6cc-5e73e0ee6db7' OR ([EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND [RelatedEntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND [RelatedEntityJoinField] = 'HostPoolID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('73d6a91e-df4b-4451-a6cc-5e73e0ee6db7', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', 'HostPoolID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Scheduling Host Pools -> MJ: Scheduling Event Types (One To Many via HostPoolID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '93e04ea1-5f7e-479f-b18d-df7701d73f01' OR ([EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND [RelatedEntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND [RelatedEntityJoinField] = 'HostPoolID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('93e04ea1-5f7e-479f-b18d-df7701d73f01', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA', '846B31FB-7F11-45CA-AED8-694F84AC6DA9', 'HostPoolID', 'One To Many', 1, 1, 2, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Scheduling Host Pools -> MJ: Scheduling Host Pool Members (One To Many via HostPoolID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'f8a76ba4-7b56-423c-ab2e-9521fca0cbc1' OR ([EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND [RelatedEntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND [RelatedEntityJoinField] = 'HostPoolID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('f8a76ba4-7b56-423c-ab2e-9521fca0cbc1', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', 'HostPoolID', 'One To Many', 1, 1, 3, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Public Endpoints -> MJ: Scheduling Event Types (One To Many via PublicEndpointID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'de12a9b6-0f8f-4e3d-a0c6-60000eeb8c45' OR ([EntityID] = '8B00BCF6-C9FC-47A4-8C9C-5EEA0A7CC34A' AND [RelatedEntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND [RelatedEntityJoinField] = 'PublicEndpointID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('de12a9b6-0f8f-4e3d-a0c6-60000eeb8c45', '8B00BCF6-C9FC-47A4-8C9C-5EEA0A7CC34A', '846B31FB-7F11-45CA-AED8-694F84AC6DA9', 'PublicEndpointID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: Scheduling Host Pools (One To Many via OwnerUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'ff042d00-1612-4596-9370-3dffd5d054b8' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND [RelatedEntityJoinField] = 'OwnerUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('ff042d00-1612-4596-9370-3dffd5d054b8', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA', 'OwnerUserID', 'One To Many', 1, 1, 192, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: Calendar Availability Projections (One To Many via OwnerUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'f802d435-e8a4-4eae-9274-3ee4d6a7d9c1' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E' AND [RelatedEntityJoinField] = 'OwnerUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('f802d435-e8a4-4eae-9274-3ee4d6a7d9c1', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '40148653-124C-4C8B-84D5-3D5603987B4E', 'OwnerUserID', 'One To Many', 1, 1, 193, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: Scheduling Bookings (One To Many via OrganizerUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'c2529ec0-d7c7-4783-ac8d-7f6a590cef48' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND [RelatedEntityJoinField] = 'OrganizerUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('c2529ec0-d7c7-4783-ac8d-7f6a590cef48', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', 'OrganizerUserID', 'One To Many', 1, 1, 194, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: Scheduling Event Types (One To Many via OwnerUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'b4e238f0-f917-4c4c-bcc0-3bf1a9385b3b' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND [RelatedEntityJoinField] = 'OwnerUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('b4e238f0-f917-4c4c-bcc0-3bf1a9385b3b', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '846B31FB-7F11-45CA-AED8-694F84AC6DA9', 'OwnerUserID', 'One To Many', 1, 1, 195, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: Scheduling Host Pool Members (One To Many via UserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '0d5c54aa-87e6-4310-8788-f7eb4e6b1f9e' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND [RelatedEntityJoinField] = 'UserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('0d5c54aa-87e6-4310-8788-f7eb4e6b1f9e', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', 'UserID', 'One To Many', 1, 1, 196, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: Availability Schedules (One To Many via OwnerUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'b8c67681-2862-4d46-8299-68a1f5d39f2b' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND [RelatedEntityJoinField] = 'OwnerUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('b8c67681-2862-4d46-8299-68a1f5d39f2b', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '1CA46694-2076-474F-BF3A-B74ACAC82808', 'OwnerUserID', 'One To Many', 1, 1, 197, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Users -> MJ: Calendar Availability Accounts (One To Many via OwnerUserID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '6f71fae3-98f5-43ae-a646-2a7aaba4bd04' OR ([EntityID] = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND [RelatedEntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND [RelatedEntityJoinField] = 'OwnerUserID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('6f71fae3-98f5-43ae-a646-2a7aaba4bd04', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'E6C7224A-1867-4AFD-8942-C1213372E60D', 'OwnerUserID', 'One To Many', 1, 1, 198, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Scheduling Event Types -> MJ: Scheduling Bookings (One To Many via EventTypeID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'bbf87143-2161-4065-b4f4-c6e6024590fc' OR ([EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND [RelatedEntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND [RelatedEntityJoinField] = 'EventTypeID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('bbf87143-2161-4065-b4f4-c6e6024590fc', '846B31FB-7F11-45CA-AED8-694F84AC6DA9', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', 'EventTypeID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Inbox Accounts -> MJ: Calendar Availability Accounts (One To Many via InboxAccountID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '599c5398-00db-482b-9c77-1167a8ecc12d' OR ([EntityID] = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND [RelatedEntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND [RelatedEntityJoinField] = 'InboxAccountID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('599c5398-00db-482b-9c77-1167a8ecc12d', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'E6C7224A-1867-4AFD-8942-C1213372E60D', 'InboxAccountID', 'One To Many', 1, 1, 3, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: User Connected Accounts -> MJ: Calendar Availability Accounts (One To Many via UserConnectedAccountID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'cc80d981-a776-4867-b538-e1c4d8d4bf1f' OR ([EntityID] = 'B37E9516-3933-4B91-899B-9B192F025C71' AND [RelatedEntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND [RelatedEntityJoinField] = 'UserConnectedAccountID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('cc80d981-a776-4867-b538-e1c4d8d4bf1f', 'B37E9516-3933-4B91-899B-9B192F025C71', 'E6C7224A-1867-4AFD-8942-C1213372E60D', 'UserConnectedAccountID', 'One To Many', 1, 1, 6, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Availability Schedules -> MJ: Scheduling Event Types (One To Many via DefaultScheduleID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'ed37f691-7ab3-414d-830c-eb2a076a4802' OR ([EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND [RelatedEntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND [RelatedEntityJoinField] = 'DefaultScheduleID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('ed37f691-7ab3-414d-830c-eb2a076a4802', '1CA46694-2076-474F-BF3A-B74ACAC82808', '846B31FB-7F11-45CA-AED8-694F84AC6DA9', 'DefaultScheduleID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Availability Schedules -> MJ: Scheduling Host Pool Members (One To Many via AvailabilityScheduleID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'd2368778-8f70-450e-a9e7-687722eb03a0' OR ([EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND [RelatedEntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND [RelatedEntityJoinField] = 'AvailabilityScheduleID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('d2368778-8f70-450e-a9e7-687722eb03a0', '1CA46694-2076-474F-BF3A-B74ACAC82808', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', 'AvailabilityScheduleID', 'One To Many', 1, 1, 2, GETUTCDATE(), GETUTCDATE())
   END;


/* Create Entity Relationship: MJ: Calendar Availability Accounts -> MJ: Calendar Availability Projections (One To Many via AvailabilityAccountID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '229c3160-4e04-46fa-a481-5cc7649f1b3f' OR ([EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND [RelatedEntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E' AND [RelatedEntityJoinField] = 'AvailabilityAccountID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('229c3160-4e04-46fa-a481-5cc7649f1b3f', 'E6C7224A-1867-4AFD-8942-C1213372E60D', '40148653-124C-4C8B-84D5-3D5603987B4E', 'AvailabilityAccountID', 'One To Many', 1, 1, 1, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Calendar Availability Accounts -> MJ: Scheduling Bookings (One To Many via WriteAvailabilityAccountID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = 'ec0581e4-3c78-4c9a-bf69-3d571170e584' OR ([EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND [RelatedEntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND [RelatedEntityJoinField] = 'WriteAvailabilityAccountID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('ec0581e4-3c78-4c9a-bf69-3d571170e584', 'E6C7224A-1867-4AFD-8942-C1213372E60D', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', 'WriteAvailabilityAccountID', 'One To Many', 1, 1, 2, GETUTCDATE(), GETUTCDATE())
   END;
                    
/* Create Entity Relationship: MJ: Calendar Availability Accounts -> MJ: Scheduling Host Pool Members (One To Many via WriteAvailabilityAccountID) */
   IF NOT EXISTS (
      SELECT 1 FROM [${flyway:defaultSchema}].[EntityRelationship] WHERE [ID] = '0cae1c61-5575-45e4-8061-448f833555c2' OR ([EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND [RelatedEntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND [RelatedEntityJoinField] = 'WriteAvailabilityAccountID')
   )
   BEGIN
      INSERT INTO [${flyway:defaultSchema}].[EntityRelationship] ([ID], [EntityID], [RelatedEntityID], [RelatedEntityJoinField], [Type], [BundleInAPI], [DisplayInForm], [Sequence], [__mj_CreatedAt], [__mj_UpdatedAt])
                    VALUES ('0cae1c61-5575-45e4-8061-448f833555c2', 'E6C7224A-1867-4AFD-8942-C1213372E60D', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', 'WriteAvailabilityAccountID', 'One To Many', 1, 1, 3, GETUTCDATE(), GETUTCDATE())
   END;

/* SQL text to update entity field related entity name field map for entity field ID DD16BF28-D3E7-4BD2-A157-668016ED1A3F */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='DD16BF28-D3E7-4BD2-A157-668016ED1A3F', @RelatedEntityNameFieldMap='OwnerUser';

/* SQL text to update entity field related entity name field map for entity field ID 7442077B-4911-425F-A522-9CABFDC71228 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='7442077B-4911-425F-A522-9CABFDC71228', @RelatedEntityNameFieldMap='OwnerUser';

/* SQL text to update entity field related entity name field map for entity field ID FDF03555-71BC-49D3-9B60-4405644621AF */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='FDF03555-71BC-49D3-9B60-4405644621AF', @RelatedEntityNameFieldMap='OwnerUser';

/* Index for Foreign Keys for AvailabilitySchedule */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Availability Schedules
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key OwnerUserID in table AvailabilitySchedule
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_AvailabilitySchedule_OwnerUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[AvailabilitySchedule]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[AvailabilitySchedule]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_AvailabilitySchedule_OwnerUserID ON [${flyway:defaultSchema}].[AvailabilitySchedule] ([OwnerUserID]);

/* Base View SQL for MJ: Availability Schedules */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Availability Schedules
-- Item: vwAvailabilitySchedules
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Availability Schedules
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  AvailabilitySchedule
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwAvailabilitySchedules]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwAvailabilitySchedules];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwAvailabilitySchedules]
AS
SELECT
    a.*,
    MJUser_OwnerUserID.[Name] AS [OwnerUser]
FROM
    [${flyway:defaultSchema}].[AvailabilitySchedule] AS a
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OwnerUserID
  ON
    [a].[OwnerUserID] = MJUser_OwnerUserID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwAvailabilitySchedules] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Availability Schedules */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Availability Schedules
-- Item: Permissions for vwAvailabilitySchedules
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwAvailabilitySchedules] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Availability Schedules */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Availability Schedules
-- Item: spCreateAvailabilitySchedule
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR AvailabilitySchedule
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateAvailabilitySchedule]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateAvailabilitySchedule];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateAvailabilitySchedule]
    @ID uniqueidentifier = NULL,
    @OwnerUserID uniqueidentifier,
    @Name nvarchar(150),
    @TimeZone nvarchar(100) = NULL,
    @WeekStartsOn tinyint = NULL,
    @IsDefault bit = NULL,
    @MaxBookingsPerDay_Clear bit = 0,
    @MaxBookingsPerDay int = NULL,
    @MaxBookingsPerWeek_Clear bit = 0,
    @MaxBookingsPerWeek int = NULL,
    @WeeklyWindowsJSON nvarchar(MAX),
    @DateOverridesJSON_Clear bit = 0,
    @DateOverridesJSON nvarchar(MAX) = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[AvailabilitySchedule]
            (
                [ID],
                [OwnerUserID],
                [Name],
                [TimeZone],
                [WeekStartsOn],
                [IsDefault],
                [MaxBookingsPerDay],
                [MaxBookingsPerWeek],
                [WeeklyWindowsJSON],
                [DateOverridesJSON],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @OwnerUserID,
                @Name,
                ISNULL(@TimeZone, 'America/Chicago'),
                ISNULL(@WeekStartsOn, 0),
                ISNULL(@IsDefault, 0),
                CASE WHEN @MaxBookingsPerDay_Clear = 1 THEN NULL ELSE ISNULL(@MaxBookingsPerDay, NULL) END,
                CASE WHEN @MaxBookingsPerWeek_Clear = 1 THEN NULL ELSE ISNULL(@MaxBookingsPerWeek, NULL) END,
                @WeeklyWindowsJSON,
                CASE WHEN @DateOverridesJSON_Clear = 1 THEN NULL ELSE ISNULL(@DateOverridesJSON, NULL) END,
                ISNULL(@Status, 'Active')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[AvailabilitySchedule]
            (
                [OwnerUserID],
                [Name],
                [TimeZone],
                [WeekStartsOn],
                [IsDefault],
                [MaxBookingsPerDay],
                [MaxBookingsPerWeek],
                [WeeklyWindowsJSON],
                [DateOverridesJSON],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @OwnerUserID,
                @Name,
                ISNULL(@TimeZone, 'America/Chicago'),
                ISNULL(@WeekStartsOn, 0),
                ISNULL(@IsDefault, 0),
                CASE WHEN @MaxBookingsPerDay_Clear = 1 THEN NULL ELSE ISNULL(@MaxBookingsPerDay, NULL) END,
                CASE WHEN @MaxBookingsPerWeek_Clear = 1 THEN NULL ELSE ISNULL(@MaxBookingsPerWeek, NULL) END,
                @WeeklyWindowsJSON,
                CASE WHEN @DateOverridesJSON_Clear = 1 THEN NULL ELSE ISNULL(@DateOverridesJSON, NULL) END,
                ISNULL(@Status, 'Active')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwAvailabilitySchedules] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAvailabilitySchedule] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Availability Schedules */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateAvailabilitySchedule] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Availability Schedules */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Availability Schedules
-- Item: spUpdateAvailabilitySchedule
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR AvailabilitySchedule
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateAvailabilitySchedule]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateAvailabilitySchedule];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateAvailabilitySchedule]
    @ID uniqueidentifier,
    @OwnerUserID uniqueidentifier = NULL,
    @Name nvarchar(150) = NULL,
    @TimeZone nvarchar(100) = NULL,
    @WeekStartsOn tinyint = NULL,
    @IsDefault bit = NULL,
    @MaxBookingsPerDay_Clear bit = 0,
    @MaxBookingsPerDay int = NULL,
    @MaxBookingsPerWeek_Clear bit = 0,
    @MaxBookingsPerWeek int = NULL,
    @WeeklyWindowsJSON nvarchar(MAX) = NULL,
    @DateOverridesJSON_Clear bit = 0,
    @DateOverridesJSON nvarchar(MAX) = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[AvailabilitySchedule]
    SET
        [OwnerUserID] = ISNULL(@OwnerUserID, [OwnerUserID]),
        [Name] = ISNULL(@Name, [Name]),
        [TimeZone] = ISNULL(@TimeZone, [TimeZone]),
        [WeekStartsOn] = ISNULL(@WeekStartsOn, [WeekStartsOn]),
        [IsDefault] = ISNULL(@IsDefault, [IsDefault]),
        [MaxBookingsPerDay] = CASE WHEN @MaxBookingsPerDay_Clear = 1 THEN NULL ELSE ISNULL(@MaxBookingsPerDay, [MaxBookingsPerDay]) END,
        [MaxBookingsPerWeek] = CASE WHEN @MaxBookingsPerWeek_Clear = 1 THEN NULL ELSE ISNULL(@MaxBookingsPerWeek, [MaxBookingsPerWeek]) END,
        [WeeklyWindowsJSON] = ISNULL(@WeeklyWindowsJSON, [WeeklyWindowsJSON]),
        [DateOverridesJSON] = CASE WHEN @DateOverridesJSON_Clear = 1 THEN NULL ELSE ISNULL(@DateOverridesJSON, [DateOverridesJSON]) END,
        [Status] = ISNULL(@Status, [Status]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwAvailabilitySchedules] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwAvailabilitySchedules]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAvailabilitySchedule] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AvailabilitySchedule table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateAvailabilitySchedule]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateAvailabilitySchedule];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateAvailabilitySchedule
ON [${flyway:defaultSchema}].[AvailabilitySchedule]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[AvailabilitySchedule]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[AvailabilitySchedule] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Availability Schedules */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateAvailabilitySchedule] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Availability Schedules */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Availability Schedules
-- Item: spDeleteAvailabilitySchedule
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR AvailabilitySchedule
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteAvailabilitySchedule]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteAvailabilitySchedule];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteAvailabilitySchedule]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[AvailabilitySchedule]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAvailabilitySchedule] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Availability Schedules */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteAvailabilitySchedule] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for CalendarAvailabilityAccount */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Calendar Availability Accounts
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key OwnerUserID in table CalendarAvailabilityAccount
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_CalendarAvailabilityAccount_OwnerUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[CalendarAvailabilityAccount]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[CalendarAvailabilityAccount]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_CalendarAvailabilityAccount_OwnerUserID ON [${flyway:defaultSchema}].[CalendarAvailabilityAccount] ([OwnerUserID]);

-- Index for foreign key UserConnectedAccountID in table CalendarAvailabilityAccount
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_CalendarAvailabilityAccount_UserConnectedAccountID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[CalendarAvailabilityAccount]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[CalendarAvailabilityAccount]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_CalendarAvailabilityAccount_UserConnectedAccountID ON [${flyway:defaultSchema}].[CalendarAvailabilityAccount] ([UserConnectedAccountID]);

-- Index for foreign key InboxAccountID in table CalendarAvailabilityAccount
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_CalendarAvailabilityAccount_InboxAccountID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[CalendarAvailabilityAccount]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[CalendarAvailabilityAccount]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'InboxAccountID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_CalendarAvailabilityAccount_InboxAccountID ON [${flyway:defaultSchema}].[CalendarAvailabilityAccount] ([InboxAccountID]);

/* Base View SQL for MJ: Calendar Availability Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Calendar Availability Accounts
-- Item: vwCalendarAvailabilityAccounts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Calendar Availability Accounts
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  CalendarAvailabilityAccount
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwCalendarAvailabilityAccounts]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwCalendarAvailabilityAccounts];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwCalendarAvailabilityAccounts]
AS
SELECT
    c.*,
    MJUser_OwnerUserID.[Name] AS [OwnerUser]
FROM
    [${flyway:defaultSchema}].[CalendarAvailabilityAccount] AS c
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OwnerUserID
  ON
    [c].[OwnerUserID] = MJUser_OwnerUserID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwCalendarAvailabilityAccounts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Calendar Availability Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Calendar Availability Accounts
-- Item: Permissions for vwCalendarAvailabilityAccounts
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwCalendarAvailabilityAccounts] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Calendar Availability Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Calendar Availability Accounts
-- Item: spCreateCalendarAvailabilityAccount
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR CalendarAvailabilityAccount
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateCalendarAvailabilityAccount]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateCalendarAvailabilityAccount];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateCalendarAvailabilityAccount]
    @ID uniqueidentifier = NULL,
    @OwnerUserID uniqueidentifier,
    @UserConnectedAccountID_Clear bit = 0,
    @UserConnectedAccountID uniqueidentifier = NULL,
    @InboxAccountID_Clear bit = 0,
    @InboxAccountID uniqueidentifier = NULL,
    @ProviderKey nvarchar(64) = NULL,
    @AccountIdentifier nvarchar(255),
    @CalendarID nvarchar(255) = NULL,
    @DisplayName nvarchar(200),
    @IncludeInFreeBusy bit = NULL,
    @AvailabilityScope nvarchar(20) = NULL,
    @ConflictCheckOnly bit = NULL,
    @IsDefaultWriteTarget bit = NULL,
    @BlockTentative bit = NULL,
    @BlockWorkingElsewhere bit = NULL,
    @ShadowSyncConfigJSON_Clear bit = 0,
    @ShadowSyncConfigJSON nvarchar(MAX) = NULL,
    @HealthStatus nvarchar(20) = NULL,
    @LastSyncedAt_Clear bit = 0,
    @LastSyncedAt datetimeoffset = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[CalendarAvailabilityAccount]
            (
                [ID],
                [OwnerUserID],
                [UserConnectedAccountID],
                [InboxAccountID],
                [ProviderKey],
                [AccountIdentifier],
                [CalendarID],
                [DisplayName],
                [IncludeInFreeBusy],
                [AvailabilityScope],
                [ConflictCheckOnly],
                [IsDefaultWriteTarget],
                [BlockTentative],
                [BlockWorkingElsewhere],
                [ShadowSyncConfigJSON],
                [HealthStatus],
                [LastSyncedAt],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @OwnerUserID,
                CASE WHEN @UserConnectedAccountID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountID, NULL) END,
                CASE WHEN @InboxAccountID_Clear = 1 THEN NULL ELSE ISNULL(@InboxAccountID, NULL) END,
                ISNULL(@ProviderKey, 'LocalJson'),
                @AccountIdentifier,
                ISNULL(@CalendarID, 'primary'),
                @DisplayName,
                ISNULL(@IncludeInFreeBusy, 1),
                ISNULL(@AvailabilityScope, 'Both'),
                ISNULL(@ConflictCheckOnly, 0),
                ISNULL(@IsDefaultWriteTarget, 0),
                ISNULL(@BlockTentative, 1),
                ISNULL(@BlockWorkingElsewhere, 0),
                CASE WHEN @ShadowSyncConfigJSON_Clear = 1 THEN NULL ELSE ISNULL(@ShadowSyncConfigJSON, NULL) END,
                ISNULL(@HealthStatus, 'Healthy'),
                CASE WHEN @LastSyncedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastSyncedAt, NULL) END,
                ISNULL(@Status, 'Active')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[CalendarAvailabilityAccount]
            (
                [OwnerUserID],
                [UserConnectedAccountID],
                [InboxAccountID],
                [ProviderKey],
                [AccountIdentifier],
                [CalendarID],
                [DisplayName],
                [IncludeInFreeBusy],
                [AvailabilityScope],
                [ConflictCheckOnly],
                [IsDefaultWriteTarget],
                [BlockTentative],
                [BlockWorkingElsewhere],
                [ShadowSyncConfigJSON],
                [HealthStatus],
                [LastSyncedAt],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @OwnerUserID,
                CASE WHEN @UserConnectedAccountID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountID, NULL) END,
                CASE WHEN @InboxAccountID_Clear = 1 THEN NULL ELSE ISNULL(@InboxAccountID, NULL) END,
                ISNULL(@ProviderKey, 'LocalJson'),
                @AccountIdentifier,
                ISNULL(@CalendarID, 'primary'),
                @DisplayName,
                ISNULL(@IncludeInFreeBusy, 1),
                ISNULL(@AvailabilityScope, 'Both'),
                ISNULL(@ConflictCheckOnly, 0),
                ISNULL(@IsDefaultWriteTarget, 0),
                ISNULL(@BlockTentative, 1),
                ISNULL(@BlockWorkingElsewhere, 0),
                CASE WHEN @ShadowSyncConfigJSON_Clear = 1 THEN NULL ELSE ISNULL(@ShadowSyncConfigJSON, NULL) END,
                ISNULL(@HealthStatus, 'Healthy'),
                CASE WHEN @LastSyncedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastSyncedAt, NULL) END,
                ISNULL(@Status, 'Active')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwCalendarAvailabilityAccounts] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateCalendarAvailabilityAccount] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Calendar Availability Accounts */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateCalendarAvailabilityAccount] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Calendar Availability Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Calendar Availability Accounts
-- Item: spUpdateCalendarAvailabilityAccount
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR CalendarAvailabilityAccount
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateCalendarAvailabilityAccount]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateCalendarAvailabilityAccount];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateCalendarAvailabilityAccount]
    @ID uniqueidentifier,
    @OwnerUserID uniqueidentifier = NULL,
    @UserConnectedAccountID_Clear bit = 0,
    @UserConnectedAccountID uniqueidentifier = NULL,
    @InboxAccountID_Clear bit = 0,
    @InboxAccountID uniqueidentifier = NULL,
    @ProviderKey nvarchar(64) = NULL,
    @AccountIdentifier nvarchar(255) = NULL,
    @CalendarID nvarchar(255) = NULL,
    @DisplayName nvarchar(200) = NULL,
    @IncludeInFreeBusy bit = NULL,
    @AvailabilityScope nvarchar(20) = NULL,
    @ConflictCheckOnly bit = NULL,
    @IsDefaultWriteTarget bit = NULL,
    @BlockTentative bit = NULL,
    @BlockWorkingElsewhere bit = NULL,
    @ShadowSyncConfigJSON_Clear bit = 0,
    @ShadowSyncConfigJSON nvarchar(MAX) = NULL,
    @HealthStatus nvarchar(20) = NULL,
    @LastSyncedAt_Clear bit = 0,
    @LastSyncedAt datetimeoffset = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[CalendarAvailabilityAccount]
    SET
        [OwnerUserID] = ISNULL(@OwnerUserID, [OwnerUserID]),
        [UserConnectedAccountID] = CASE WHEN @UserConnectedAccountID_Clear = 1 THEN NULL ELSE ISNULL(@UserConnectedAccountID, [UserConnectedAccountID]) END,
        [InboxAccountID] = CASE WHEN @InboxAccountID_Clear = 1 THEN NULL ELSE ISNULL(@InboxAccountID, [InboxAccountID]) END,
        [ProviderKey] = ISNULL(@ProviderKey, [ProviderKey]),
        [AccountIdentifier] = ISNULL(@AccountIdentifier, [AccountIdentifier]),
        [CalendarID] = ISNULL(@CalendarID, [CalendarID]),
        [DisplayName] = ISNULL(@DisplayName, [DisplayName]),
        [IncludeInFreeBusy] = ISNULL(@IncludeInFreeBusy, [IncludeInFreeBusy]),
        [AvailabilityScope] = ISNULL(@AvailabilityScope, [AvailabilityScope]),
        [ConflictCheckOnly] = ISNULL(@ConflictCheckOnly, [ConflictCheckOnly]),
        [IsDefaultWriteTarget] = ISNULL(@IsDefaultWriteTarget, [IsDefaultWriteTarget]),
        [BlockTentative] = ISNULL(@BlockTentative, [BlockTentative]),
        [BlockWorkingElsewhere] = ISNULL(@BlockWorkingElsewhere, [BlockWorkingElsewhere]),
        [ShadowSyncConfigJSON] = CASE WHEN @ShadowSyncConfigJSON_Clear = 1 THEN NULL ELSE ISNULL(@ShadowSyncConfigJSON, [ShadowSyncConfigJSON]) END,
        [HealthStatus] = ISNULL(@HealthStatus, [HealthStatus]),
        [LastSyncedAt] = CASE WHEN @LastSyncedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastSyncedAt, [LastSyncedAt]) END,
        [Status] = ISNULL(@Status, [Status]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwCalendarAvailabilityAccounts] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwCalendarAvailabilityAccounts]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateCalendarAvailabilityAccount] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the CalendarAvailabilityAccount table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateCalendarAvailabilityAccount]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateCalendarAvailabilityAccount];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateCalendarAvailabilityAccount
ON [${flyway:defaultSchema}].[CalendarAvailabilityAccount]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[CalendarAvailabilityAccount]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[CalendarAvailabilityAccount] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Calendar Availability Accounts */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateCalendarAvailabilityAccount] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Calendar Availability Accounts */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Calendar Availability Accounts
-- Item: spDeleteCalendarAvailabilityAccount
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR CalendarAvailabilityAccount
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteCalendarAvailabilityAccount]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteCalendarAvailabilityAccount];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteCalendarAvailabilityAccount]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[CalendarAvailabilityAccount]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteCalendarAvailabilityAccount] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Calendar Availability Accounts */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteCalendarAvailabilityAccount] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for CalendarAvailabilityProjection */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Calendar Availability Projections
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key OwnerUserID in table CalendarAvailabilityProjection
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_CalendarAvailabilityProjection_OwnerUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[CalendarAvailabilityProjection]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[CalendarAvailabilityProjection]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_CalendarAvailabilityProjection_OwnerUserID ON [${flyway:defaultSchema}].[CalendarAvailabilityProjection] ([OwnerUserID]);

-- Index for foreign key AvailabilityAccountID in table CalendarAvailabilityProjection
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_CalendarAvailabilityProjection_AvailabilityAccountID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[CalendarAvailabilityProjection]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[CalendarAvailabilityProjection]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AvailabilityAccountID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_CalendarAvailabilityProjection_AvailabilityAccountID ON [${flyway:defaultSchema}].[CalendarAvailabilityProjection] ([AvailabilityAccountID]);

/* Base View SQL for MJ: Calendar Availability Projections */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Calendar Availability Projections
-- Item: vwCalendarAvailabilityProjections
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Calendar Availability Projections
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  CalendarAvailabilityProjection
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwCalendarAvailabilityProjections]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwCalendarAvailabilityProjections];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwCalendarAvailabilityProjections]
AS
SELECT
    c.*,
    MJUser_OwnerUserID.[Name] AS [OwnerUser]
FROM
    [${flyway:defaultSchema}].[CalendarAvailabilityProjection] AS c
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OwnerUserID
  ON
    [c].[OwnerUserID] = MJUser_OwnerUserID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwCalendarAvailabilityProjections] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Calendar Availability Projections */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Calendar Availability Projections
-- Item: Permissions for vwCalendarAvailabilityProjections
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwCalendarAvailabilityProjections] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Calendar Availability Projections */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Calendar Availability Projections
-- Item: spCreateCalendarAvailabilityProjection
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR CalendarAvailabilityProjection
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateCalendarAvailabilityProjection]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateCalendarAvailabilityProjection];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateCalendarAvailabilityProjection]
    @ID uniqueidentifier = NULL,
    @OwnerUserID uniqueidentifier,
    @AvailabilityAccountID uniqueidentifier,
    @StartAt datetimeoffset,
    @EndAt datetimeoffset,
    @BusyStatus nvarchar(20) = NULL,
    @AvailabilityScope nvarchar(20) = NULL,
    @SourceHash nvarchar(64),
    @ProjectedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[CalendarAvailabilityProjection]
            (
                [ID],
                [OwnerUserID],
                [AvailabilityAccountID],
                [StartAt],
                [EndAt],
                [BusyStatus],
                [AvailabilityScope],
                [SourceHash],
                [ProjectedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @OwnerUserID,
                @AvailabilityAccountID,
                @StartAt,
                @EndAt,
                ISNULL(@BusyStatus, 'Busy'),
                ISNULL(@AvailabilityScope, 'Both'),
                @SourceHash,
                ISNULL(@ProjectedAt, getutcdate())
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[CalendarAvailabilityProjection]
            (
                [OwnerUserID],
                [AvailabilityAccountID],
                [StartAt],
                [EndAt],
                [BusyStatus],
                [AvailabilityScope],
                [SourceHash],
                [ProjectedAt]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @OwnerUserID,
                @AvailabilityAccountID,
                @StartAt,
                @EndAt,
                ISNULL(@BusyStatus, 'Busy'),
                ISNULL(@AvailabilityScope, 'Both'),
                @SourceHash,
                ISNULL(@ProjectedAt, getutcdate())
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwCalendarAvailabilityProjections] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateCalendarAvailabilityProjection] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Calendar Availability Projections */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateCalendarAvailabilityProjection] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Calendar Availability Projections */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Calendar Availability Projections
-- Item: spUpdateCalendarAvailabilityProjection
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR CalendarAvailabilityProjection
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateCalendarAvailabilityProjection]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateCalendarAvailabilityProjection];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateCalendarAvailabilityProjection]
    @ID uniqueidentifier,
    @OwnerUserID uniqueidentifier = NULL,
    @AvailabilityAccountID uniqueidentifier = NULL,
    @StartAt datetimeoffset = NULL,
    @EndAt datetimeoffset = NULL,
    @BusyStatus nvarchar(20) = NULL,
    @AvailabilityScope nvarchar(20) = NULL,
    @SourceHash nvarchar(64) = NULL,
    @ProjectedAt datetimeoffset = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[CalendarAvailabilityProjection]
    SET
        [OwnerUserID] = ISNULL(@OwnerUserID, [OwnerUserID]),
        [AvailabilityAccountID] = ISNULL(@AvailabilityAccountID, [AvailabilityAccountID]),
        [StartAt] = ISNULL(@StartAt, [StartAt]),
        [EndAt] = ISNULL(@EndAt, [EndAt]),
        [BusyStatus] = ISNULL(@BusyStatus, [BusyStatus]),
        [AvailabilityScope] = ISNULL(@AvailabilityScope, [AvailabilityScope]),
        [SourceHash] = ISNULL(@SourceHash, [SourceHash]),
        [ProjectedAt] = ISNULL(@ProjectedAt, [ProjectedAt]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwCalendarAvailabilityProjections] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwCalendarAvailabilityProjections]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateCalendarAvailabilityProjection] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the CalendarAvailabilityProjection table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateCalendarAvailabilityProjection]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateCalendarAvailabilityProjection];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateCalendarAvailabilityProjection
ON [${flyway:defaultSchema}].[CalendarAvailabilityProjection]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[CalendarAvailabilityProjection]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[CalendarAvailabilityProjection] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Calendar Availability Projections */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateCalendarAvailabilityProjection] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Calendar Availability Projections */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Calendar Availability Projections
-- Item: spDeleteCalendarAvailabilityProjection
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR CalendarAvailabilityProjection
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteCalendarAvailabilityProjection]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteCalendarAvailabilityProjection];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteCalendarAvailabilityProjection]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[CalendarAvailabilityProjection]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteCalendarAvailabilityProjection] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Calendar Availability Projections */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteCalendarAvailabilityProjection] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for PublicEndpoint */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Public Endpoints
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key ResourceEntityID in table PublicEndpoint
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_PublicEndpoint_ResourceEntityID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[PublicEndpoint]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[PublicEndpoint]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ResourceEntityID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_PublicEndpoint_ResourceEntityID ON [${flyway:defaultSchema}].[PublicEndpoint] ([ResourceEntityID]);

-- Index for foreign key ResourceRecordID in table PublicEndpoint
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_PublicEndpoint_ResourceRecordID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[PublicEndpoint]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[PublicEndpoint]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'ResourceRecordID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_PublicEndpoint_ResourceRecordID ON [${flyway:defaultSchema}].[PublicEndpoint] ([ResourceRecordID]);

-- Index for foreign key CreatedByUserID in table PublicEndpoint
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_PublicEndpoint_CreatedByUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[PublicEndpoint]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[PublicEndpoint]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'CreatedByUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_PublicEndpoint_CreatedByUserID ON [${flyway:defaultSchema}].[PublicEndpoint] ([CreatedByUserID]);

/* Base View SQL for MJ: Public Endpoints */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Public Endpoints
-- Item: vwPublicEndpoints
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Public Endpoints
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  PublicEndpoint
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwPublicEndpoints]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwPublicEndpoints];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwPublicEndpoints]
AS
SELECT
    p.*,
    MJEntity_ResourceEntityID.[Name] AS [ResourceEntity],
    MJUser_CreatedByUserID.[Name] AS [CreatedByUser]
FROM
    [${flyway:defaultSchema}].[PublicEndpoint] AS p
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[Entity] AS MJEntity_ResourceEntityID
  ON
    [p].[ResourceEntityID] = MJEntity_ResourceEntityID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_CreatedByUserID
  ON
    [p].[CreatedByUserID] = MJUser_CreatedByUserID.[ID]
GO
REVOKE SELECT ON [${flyway:defaultSchema}].[vwPublicEndpoints] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwPublicEndpoints] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwPublicEndpoints] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwPublicEndpoints] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Public Endpoints */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Public Endpoints
-- Item: Permissions for vwPublicEndpoints
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

REVOKE SELECT ON [${flyway:defaultSchema}].[vwPublicEndpoints] FROM [cdp_Developer]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwPublicEndpoints] FROM [cdp_Integration]
REVOKE SELECT ON [${flyway:defaultSchema}].[vwPublicEndpoints] FROM [cdp_UI]
GRANT SELECT ON [${flyway:defaultSchema}].[vwPublicEndpoints] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Public Endpoints */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Public Endpoints
-- Item: spCreatePublicEndpoint
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR PublicEndpoint
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreatePublicEndpoint]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreatePublicEndpoint];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreatePublicEndpoint]
    @ID uniqueidentifier = NULL,
    @PublicKey nvarchar(100),
    @Slug_Clear bit = 0,
    @Slug nvarchar(128) = NULL,
    @ResourceType nvarchar(40),
    @ResourceTypeDetails_Clear bit = 0,
    @ResourceTypeDetails nvarchar(200) = NULL,
    @ResourceEntityID uniqueidentifier,
    @ResourceRecordID nvarchar(450),
    @Status nvarchar(20) = NULL,
    @AllowAnyOrigin bit = NULL,
    @AllowedOrigins_Clear bit = 0,
    @AllowedOrigins nvarchar(MAX) = NULL,
    @AllowedFrameDomains_Clear bit = 0,
    @AllowedFrameDomains nvarchar(MAX) = NULL,
    @RequireTurnstile bit = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @CreatedByUserID_Clear bit = 0,
    @CreatedByUserID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[PublicEndpoint]
            (
                [ID],
                [PublicKey],
                [Slug],
                [ResourceType],
                [ResourceTypeDetails],
                [ResourceEntityID],
                [ResourceRecordID],
                [Status],
                [AllowAnyOrigin],
                [AllowedOrigins],
                [AllowedFrameDomains],
                [RequireTurnstile],
                [Configuration],
                [CreatedByUserID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @PublicKey,
                CASE WHEN @Slug_Clear = 1 THEN NULL ELSE ISNULL(@Slug, NULL) END,
                @ResourceType,
                CASE WHEN @ResourceTypeDetails_Clear = 1 THEN NULL ELSE ISNULL(@ResourceTypeDetails, NULL) END,
                @ResourceEntityID,
                @ResourceRecordID,
                ISNULL(@Status, 'Active'),
                ISNULL(@AllowAnyOrigin, 0),
                CASE WHEN @AllowedOrigins_Clear = 1 THEN NULL ELSE ISNULL(@AllowedOrigins, NULL) END,
                CASE WHEN @AllowedFrameDomains_Clear = 1 THEN NULL ELSE ISNULL(@AllowedFrameDomains, NULL) END,
                ISNULL(@RequireTurnstile, 0),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @CreatedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@CreatedByUserID, NULL) END
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[PublicEndpoint]
            (
                [PublicKey],
                [Slug],
                [ResourceType],
                [ResourceTypeDetails],
                [ResourceEntityID],
                [ResourceRecordID],
                [Status],
                [AllowAnyOrigin],
                [AllowedOrigins],
                [AllowedFrameDomains],
                [RequireTurnstile],
                [Configuration],
                [CreatedByUserID]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @PublicKey,
                CASE WHEN @Slug_Clear = 1 THEN NULL ELSE ISNULL(@Slug, NULL) END,
                @ResourceType,
                CASE WHEN @ResourceTypeDetails_Clear = 1 THEN NULL ELSE ISNULL(@ResourceTypeDetails, NULL) END,
                @ResourceEntityID,
                @ResourceRecordID,
                ISNULL(@Status, 'Active'),
                ISNULL(@AllowAnyOrigin, 0),
                CASE WHEN @AllowedOrigins_Clear = 1 THEN NULL ELSE ISNULL(@AllowedOrigins, NULL) END,
                CASE WHEN @AllowedFrameDomains_Clear = 1 THEN NULL ELSE ISNULL(@AllowedFrameDomains, NULL) END,
                ISNULL(@RequireTurnstile, 0),
                CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, NULL) END,
                CASE WHEN @CreatedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@CreatedByUserID, NULL) END
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwPublicEndpoints] WHERE [ID] = @__mj_InsertedID
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreatePublicEndpoint] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreatePublicEndpoint] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreatePublicEndpoint] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Public Endpoints */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreatePublicEndpoint] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spCreatePublicEndpoint] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreatePublicEndpoint] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Public Endpoints */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Public Endpoints
-- Item: spUpdatePublicEndpoint
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR PublicEndpoint
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdatePublicEndpoint]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdatePublicEndpoint];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdatePublicEndpoint]
    @ID uniqueidentifier,
    @PublicKey nvarchar(100) = NULL,
    @Slug_Clear bit = 0,
    @Slug nvarchar(128) = NULL,
    @ResourceType nvarchar(40) = NULL,
    @ResourceTypeDetails_Clear bit = 0,
    @ResourceTypeDetails nvarchar(200) = NULL,
    @ResourceEntityID uniqueidentifier = NULL,
    @ResourceRecordID nvarchar(450) = NULL,
    @Status nvarchar(20) = NULL,
    @AllowAnyOrigin bit = NULL,
    @AllowedOrigins_Clear bit = 0,
    @AllowedOrigins nvarchar(MAX) = NULL,
    @AllowedFrameDomains_Clear bit = 0,
    @AllowedFrameDomains nvarchar(MAX) = NULL,
    @RequireTurnstile bit = NULL,
    @Configuration_Clear bit = 0,
    @Configuration nvarchar(MAX) = NULL,
    @CreatedByUserID_Clear bit = 0,
    @CreatedByUserID uniqueidentifier = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[PublicEndpoint]
    SET
        [PublicKey] = ISNULL(@PublicKey, [PublicKey]),
        [Slug] = CASE WHEN @Slug_Clear = 1 THEN NULL ELSE ISNULL(@Slug, [Slug]) END,
        [ResourceType] = ISNULL(@ResourceType, [ResourceType]),
        [ResourceTypeDetails] = CASE WHEN @ResourceTypeDetails_Clear = 1 THEN NULL ELSE ISNULL(@ResourceTypeDetails, [ResourceTypeDetails]) END,
        [ResourceEntityID] = ISNULL(@ResourceEntityID, [ResourceEntityID]),
        [ResourceRecordID] = ISNULL(@ResourceRecordID, [ResourceRecordID]),
        [Status] = ISNULL(@Status, [Status]),
        [AllowAnyOrigin] = ISNULL(@AllowAnyOrigin, [AllowAnyOrigin]),
        [AllowedOrigins] = CASE WHEN @AllowedOrigins_Clear = 1 THEN NULL ELSE ISNULL(@AllowedOrigins, [AllowedOrigins]) END,
        [AllowedFrameDomains] = CASE WHEN @AllowedFrameDomains_Clear = 1 THEN NULL ELSE ISNULL(@AllowedFrameDomains, [AllowedFrameDomains]) END,
        [RequireTurnstile] = ISNULL(@RequireTurnstile, [RequireTurnstile]),
        [Configuration] = CASE WHEN @Configuration_Clear = 1 THEN NULL ELSE ISNULL(@Configuration, [Configuration]) END,
        [CreatedByUserID] = CASE WHEN @CreatedByUserID_Clear = 1 THEN NULL ELSE ISNULL(@CreatedByUserID, [CreatedByUserID]) END,
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwPublicEndpoints] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwPublicEndpoints]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdatePublicEndpoint] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdatePublicEndpoint] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdatePublicEndpoint] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the PublicEndpoint table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdatePublicEndpoint]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdatePublicEndpoint];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdatePublicEndpoint
ON [${flyway:defaultSchema}].[PublicEndpoint]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[PublicEndpoint]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[PublicEndpoint] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Public Endpoints */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdatePublicEndpoint] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spUpdatePublicEndpoint] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdatePublicEndpoint] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Public Endpoints */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Public Endpoints
-- Item: spDeletePublicEndpoint
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR PublicEndpoint
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeletePublicEndpoint]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeletePublicEndpoint];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeletePublicEndpoint]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[PublicEndpoint]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeletePublicEndpoint] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeletePublicEndpoint] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeletePublicEndpoint] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Public Endpoints */

REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeletePublicEndpoint] FROM [cdp_Developer]
REVOKE EXECUTE ON [${flyway:defaultSchema}].[spDeletePublicEndpoint] FROM [cdp_Integration]
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeletePublicEndpoint] TO [cdp_Developer], [cdp_Integration];

/* SQL text to update entity field related entity name field map for entity field ID 791B8131-0356-462B-8CB1-42CF953CEA0E */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='791B8131-0356-462B-8CB1-42CF953CEA0E', @RelatedEntityNameFieldMap='EventType';

/* SQL text to update entity field related entity name field map for entity field ID B57A1D3B-B147-4FC2-B444-B04AEB52B28C */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='B57A1D3B-B147-4FC2-B444-B04AEB52B28C', @RelatedEntityNameFieldMap='OwnerUser';

/* SQL text to update entity field related entity name field map for entity field ID 62DD5D14-3253-42D8-B182-29320C384A5C */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='62DD5D14-3253-42D8-B182-29320C384A5C', @RelatedEntityNameFieldMap='HostPool';

/* SQL text to update entity field related entity name field map for entity field ID CFD1F36D-2273-4366-ADCE-814E07622E51 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='CFD1F36D-2273-4366-ADCE-814E07622E51', @RelatedEntityNameFieldMap='HostPool';

/* SQL text to update entity field related entity name field map for entity field ID B4FEFF1F-B029-4984-9B8D-4B881BBDC5A1 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='B4FEFF1F-B029-4984-9B8D-4B881BBDC5A1', @RelatedEntityNameFieldMap='User';

/* SQL text to update entity field related entity name field map for entity field ID FED7A0E8-9677-45B5-9ABA-6912F0ED6DE7 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='FED7A0E8-9677-45B5-9ABA-6912F0ED6DE7', @RelatedEntityNameFieldMap='HostPool';

/* SQL text to update entity field related entity name field map for entity field ID 7EF244C7-BCDF-4060-93F1-3DE642ECBB0B */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='7EF244C7-BCDF-4060-93F1-3DE642ECBB0B', @RelatedEntityNameFieldMap='DefaultSchedule';

/* SQL text to update entity field related entity name field map for entity field ID A32EF0CE-5C3A-441D-ADA2-363C87B2057C */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='A32EF0CE-5C3A-441D-ADA2-363C87B2057C', @RelatedEntityNameFieldMap='AvailabilitySchedule';

/* SQL text to update entity field related entity name field map for entity field ID 2F7E49FB-23D9-4664-9F75-96D313097956 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='2F7E49FB-23D9-4664-9F75-96D313097956', @RelatedEntityNameFieldMap='OrganizerUser';

/* Index for Foreign Keys for SchedulingBooking */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Bookings
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key EventTypeID in table SchedulingBooking
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SchedulingBooking_EventTypeID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingBooking]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingBooking]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'EventTypeID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SchedulingBooking_EventTypeID ON [${flyway:defaultSchema}].[SchedulingBooking] ([EventTypeID]);

-- Index for foreign key HostPoolID in table SchedulingBooking
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SchedulingBooking_HostPoolID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingBooking]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingBooking]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'HostPoolID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SchedulingBooking_HostPoolID ON [${flyway:defaultSchema}].[SchedulingBooking] ([HostPoolID]);

-- Index for foreign key OrganizerUserID in table SchedulingBooking
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SchedulingBooking_OrganizerUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingBooking]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingBooking]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'OrganizerUserID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SchedulingBooking_OrganizerUserID ON [${flyway:defaultSchema}].[SchedulingBooking] ([OrganizerUserID]);

-- Index for foreign key WriteAvailabilityAccountID in table SchedulingBooking
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SchedulingBooking_WriteAvailabilityAccountID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingBooking]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingBooking]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'WriteAvailabilityAccountID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SchedulingBooking_WriteAvailabilityAccountID ON [${flyway:defaultSchema}].[SchedulingBooking] ([WriteAvailabilityAccountID]);

/* Base View SQL for MJ: Scheduling Bookings */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Bookings
-- Item: vwSchedulingBookings
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Scheduling Bookings
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  SchedulingBooking
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwSchedulingBookings]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwSchedulingBookings];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwSchedulingBookings]
AS
SELECT
    s.*,
    MJSchedulingEventType_EventTypeID.[Name] AS [EventType],
    MJSchedulingHostPool_HostPoolID.[Name] AS [HostPool],
    MJUser_OrganizerUserID.[Name] AS [OrganizerUser]
FROM
    [${flyway:defaultSchema}].[SchedulingBooking] AS s
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[SchedulingEventType] AS MJSchedulingEventType_EventTypeID
  ON
    [s].[EventTypeID] = MJSchedulingEventType_EventTypeID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[SchedulingHostPool] AS MJSchedulingHostPool_HostPoolID
  ON
    [s].[HostPoolID] = MJSchedulingHostPool_HostPoolID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OrganizerUserID
  ON
    [s].[OrganizerUserID] = MJUser_OrganizerUserID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwSchedulingBookings] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Scheduling Bookings */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Bookings
-- Item: Permissions for vwSchedulingBookings
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwSchedulingBookings] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Scheduling Bookings */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Bookings
-- Item: spCreateSchedulingBooking
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR SchedulingBooking
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateSchedulingBooking]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateSchedulingBooking];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateSchedulingBooking]
    @ID uniqueidentifier = NULL,
    @EventTypeID_Clear bit = 0,
    @EventTypeID uniqueidentifier = NULL,
    @HostPoolID_Clear bit = 0,
    @HostPoolID uniqueidentifier = NULL,
    @OrganizerUserID uniqueidentifier,
    @AssignedHostUserIDsJSON nvarchar(MAX),
    @WriteAvailabilityAccountID_Clear bit = 0,
    @WriteAvailabilityAccountID uniqueidentifier = NULL,
    @Title nvarchar(255),
    @StartAt datetimeoffset,
    @EndAt datetimeoffset,
    @ProtectedStartAt datetimeoffset,
    @ProtectedEndAt datetimeoffset,
    @AnchorTimeZone nvarchar(100),
    @LocalStart nvarchar(32),
    @BookingOffsetMinutes int,
    @HostLocalDate nvarchar(10),
    @InviteeName nvarchar(200),
    @InviteeEmail nvarchar(255),
    @InviteeTimeZone nvarchar(100) = NULL,
    @AdditionalGuestsJSON_Clear bit = 0,
    @AdditionalGuestsJSON nvarchar(MAX) = NULL,
    @IntakeAnswersJSON_Clear bit = 0,
    @IntakeAnswersJSON nvarchar(MAX) = NULL,
    @DurationMinutes int,
    @Origin nvarchar(30) = NULL,
    @OperationKey nvarchar(128),
    @Status nvarchar(30) = NULL,
    @RiskLevel nvarchar(20) = NULL,
    @VerificationStatus nvarchar(20) = NULL,
    @VerificationCodeHash_Clear bit = 0,
    @VerificationCodeHash nvarchar(128) = NULL,
    @HoldExpiresAt_Clear bit = 0,
    @HoldExpiresAt datetimeoffset = NULL,
    @ExternalEventID_Clear bit = 0,
    @ExternalEventID nvarchar(500) = NULL,
    @ICalUID_Clear bit = 0,
    @ICalUID nvarchar(500) = NULL,
    @ConferenceURL_Clear bit = 0,
    @ConferenceURL nvarchar(1000) = NULL,
    @ConferenceStatus nvarchar(30) = NULL,
    @CancellationReason_Clear bit = 0,
    @CancellationReason nvarchar(500) = NULL,
    @Revision int = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[SchedulingBooking]
            (
                [ID],
                [EventTypeID],
                [HostPoolID],
                [OrganizerUserID],
                [AssignedHostUserIDsJSON],
                [WriteAvailabilityAccountID],
                [Title],
                [StartAt],
                [EndAt],
                [ProtectedStartAt],
                [ProtectedEndAt],
                [AnchorTimeZone],
                [LocalStart],
                [BookingOffsetMinutes],
                [HostLocalDate],
                [InviteeName],
                [InviteeEmail],
                [InviteeTimeZone],
                [AdditionalGuestsJSON],
                [IntakeAnswersJSON],
                [DurationMinutes],
                [Origin],
                [OperationKey],
                [Status],
                [RiskLevel],
                [VerificationStatus],
                [VerificationCodeHash],
                [HoldExpiresAt],
                [ExternalEventID],
                [ICalUID],
                [ConferenceURL],
                [ConferenceStatus],
                [CancellationReason],
                [Revision]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                CASE WHEN @EventTypeID_Clear = 1 THEN NULL ELSE ISNULL(@EventTypeID, NULL) END,
                CASE WHEN @HostPoolID_Clear = 1 THEN NULL ELSE ISNULL(@HostPoolID, NULL) END,
                @OrganizerUserID,
                @AssignedHostUserIDsJSON,
                CASE WHEN @WriteAvailabilityAccountID_Clear = 1 THEN NULL ELSE ISNULL(@WriteAvailabilityAccountID, NULL) END,
                @Title,
                @StartAt,
                @EndAt,
                @ProtectedStartAt,
                @ProtectedEndAt,
                @AnchorTimeZone,
                @LocalStart,
                @BookingOffsetMinutes,
                @HostLocalDate,
                @InviteeName,
                @InviteeEmail,
                ISNULL(@InviteeTimeZone, 'UTC'),
                CASE WHEN @AdditionalGuestsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AdditionalGuestsJSON, NULL) END,
                CASE WHEN @IntakeAnswersJSON_Clear = 1 THEN NULL ELSE ISNULL(@IntakeAnswersJSON, NULL) END,
                @DurationMinutes,
                ISNULL(@Origin, 'PublicBooking'),
                @OperationKey,
                ISNULL(@Status, 'Held'),
                ISNULL(@RiskLevel, 'Low'),
                ISNULL(@VerificationStatus, 'NotRequired'),
                CASE WHEN @VerificationCodeHash_Clear = 1 THEN NULL ELSE ISNULL(@VerificationCodeHash, NULL) END,
                CASE WHEN @HoldExpiresAt_Clear = 1 THEN NULL ELSE ISNULL(@HoldExpiresAt, NULL) END,
                CASE WHEN @ExternalEventID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalEventID, NULL) END,
                CASE WHEN @ICalUID_Clear = 1 THEN NULL ELSE ISNULL(@ICalUID, NULL) END,
                CASE WHEN @ConferenceURL_Clear = 1 THEN NULL ELSE ISNULL(@ConferenceURL, NULL) END,
                ISNULL(@ConferenceStatus, 'NotApplicable'),
                CASE WHEN @CancellationReason_Clear = 1 THEN NULL ELSE ISNULL(@CancellationReason, NULL) END,
                ISNULL(@Revision, 1)
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[SchedulingBooking]
            (
                [EventTypeID],
                [HostPoolID],
                [OrganizerUserID],
                [AssignedHostUserIDsJSON],
                [WriteAvailabilityAccountID],
                [Title],
                [StartAt],
                [EndAt],
                [ProtectedStartAt],
                [ProtectedEndAt],
                [AnchorTimeZone],
                [LocalStart],
                [BookingOffsetMinutes],
                [HostLocalDate],
                [InviteeName],
                [InviteeEmail],
                [InviteeTimeZone],
                [AdditionalGuestsJSON],
                [IntakeAnswersJSON],
                [DurationMinutes],
                [Origin],
                [OperationKey],
                [Status],
                [RiskLevel],
                [VerificationStatus],
                [VerificationCodeHash],
                [HoldExpiresAt],
                [ExternalEventID],
                [ICalUID],
                [ConferenceURL],
                [ConferenceStatus],
                [CancellationReason],
                [Revision]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                CASE WHEN @EventTypeID_Clear = 1 THEN NULL ELSE ISNULL(@EventTypeID, NULL) END,
                CASE WHEN @HostPoolID_Clear = 1 THEN NULL ELSE ISNULL(@HostPoolID, NULL) END,
                @OrganizerUserID,
                @AssignedHostUserIDsJSON,
                CASE WHEN @WriteAvailabilityAccountID_Clear = 1 THEN NULL ELSE ISNULL(@WriteAvailabilityAccountID, NULL) END,
                @Title,
                @StartAt,
                @EndAt,
                @ProtectedStartAt,
                @ProtectedEndAt,
                @AnchorTimeZone,
                @LocalStart,
                @BookingOffsetMinutes,
                @HostLocalDate,
                @InviteeName,
                @InviteeEmail,
                ISNULL(@InviteeTimeZone, 'UTC'),
                CASE WHEN @AdditionalGuestsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AdditionalGuestsJSON, NULL) END,
                CASE WHEN @IntakeAnswersJSON_Clear = 1 THEN NULL ELSE ISNULL(@IntakeAnswersJSON, NULL) END,
                @DurationMinutes,
                ISNULL(@Origin, 'PublicBooking'),
                @OperationKey,
                ISNULL(@Status, 'Held'),
                ISNULL(@RiskLevel, 'Low'),
                ISNULL(@VerificationStatus, 'NotRequired'),
                CASE WHEN @VerificationCodeHash_Clear = 1 THEN NULL ELSE ISNULL(@VerificationCodeHash, NULL) END,
                CASE WHEN @HoldExpiresAt_Clear = 1 THEN NULL ELSE ISNULL(@HoldExpiresAt, NULL) END,
                CASE WHEN @ExternalEventID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalEventID, NULL) END,
                CASE WHEN @ICalUID_Clear = 1 THEN NULL ELSE ISNULL(@ICalUID, NULL) END,
                CASE WHEN @ConferenceURL_Clear = 1 THEN NULL ELSE ISNULL(@ConferenceURL, NULL) END,
                ISNULL(@ConferenceStatus, 'NotApplicable'),
                CASE WHEN @CancellationReason_Clear = 1 THEN NULL ELSE ISNULL(@CancellationReason, NULL) END,
                ISNULL(@Revision, 1)
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwSchedulingBookings] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateSchedulingBooking] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Scheduling Bookings */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateSchedulingBooking] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Scheduling Bookings */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Bookings
-- Item: spUpdateSchedulingBooking
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR SchedulingBooking
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateSchedulingBooking]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateSchedulingBooking];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateSchedulingBooking]
    @ID uniqueidentifier,
    @EventTypeID_Clear bit = 0,
    @EventTypeID uniqueidentifier = NULL,
    @HostPoolID_Clear bit = 0,
    @HostPoolID uniqueidentifier = NULL,
    @OrganizerUserID uniqueidentifier = NULL,
    @AssignedHostUserIDsJSON nvarchar(MAX) = NULL,
    @WriteAvailabilityAccountID_Clear bit = 0,
    @WriteAvailabilityAccountID uniqueidentifier = NULL,
    @Title nvarchar(255) = NULL,
    @StartAt datetimeoffset = NULL,
    @EndAt datetimeoffset = NULL,
    @ProtectedStartAt datetimeoffset = NULL,
    @ProtectedEndAt datetimeoffset = NULL,
    @AnchorTimeZone nvarchar(100) = NULL,
    @LocalStart nvarchar(32) = NULL,
    @BookingOffsetMinutes int = NULL,
    @HostLocalDate nvarchar(10) = NULL,
    @InviteeName nvarchar(200) = NULL,
    @InviteeEmail nvarchar(255) = NULL,
    @InviteeTimeZone nvarchar(100) = NULL,
    @AdditionalGuestsJSON_Clear bit = 0,
    @AdditionalGuestsJSON nvarchar(MAX) = NULL,
    @IntakeAnswersJSON_Clear bit = 0,
    @IntakeAnswersJSON nvarchar(MAX) = NULL,
    @DurationMinutes int = NULL,
    @Origin nvarchar(30) = NULL,
    @OperationKey nvarchar(128) = NULL,
    @Status nvarchar(30) = NULL,
    @RiskLevel nvarchar(20) = NULL,
    @VerificationStatus nvarchar(20) = NULL,
    @VerificationCodeHash_Clear bit = 0,
    @VerificationCodeHash nvarchar(128) = NULL,
    @HoldExpiresAt_Clear bit = 0,
    @HoldExpiresAt datetimeoffset = NULL,
    @ExternalEventID_Clear bit = 0,
    @ExternalEventID nvarchar(500) = NULL,
    @ICalUID_Clear bit = 0,
    @ICalUID nvarchar(500) = NULL,
    @ConferenceURL_Clear bit = 0,
    @ConferenceURL nvarchar(1000) = NULL,
    @ConferenceStatus nvarchar(30) = NULL,
    @CancellationReason_Clear bit = 0,
    @CancellationReason nvarchar(500) = NULL,
    @Revision int = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[SchedulingBooking]
    SET
        [EventTypeID] = CASE WHEN @EventTypeID_Clear = 1 THEN NULL ELSE ISNULL(@EventTypeID, [EventTypeID]) END,
        [HostPoolID] = CASE WHEN @HostPoolID_Clear = 1 THEN NULL ELSE ISNULL(@HostPoolID, [HostPoolID]) END,
        [OrganizerUserID] = ISNULL(@OrganizerUserID, [OrganizerUserID]),
        [AssignedHostUserIDsJSON] = ISNULL(@AssignedHostUserIDsJSON, [AssignedHostUserIDsJSON]),
        [WriteAvailabilityAccountID] = CASE WHEN @WriteAvailabilityAccountID_Clear = 1 THEN NULL ELSE ISNULL(@WriteAvailabilityAccountID, [WriteAvailabilityAccountID]) END,
        [Title] = ISNULL(@Title, [Title]),
        [StartAt] = ISNULL(@StartAt, [StartAt]),
        [EndAt] = ISNULL(@EndAt, [EndAt]),
        [ProtectedStartAt] = ISNULL(@ProtectedStartAt, [ProtectedStartAt]),
        [ProtectedEndAt] = ISNULL(@ProtectedEndAt, [ProtectedEndAt]),
        [AnchorTimeZone] = ISNULL(@AnchorTimeZone, [AnchorTimeZone]),
        [LocalStart] = ISNULL(@LocalStart, [LocalStart]),
        [BookingOffsetMinutes] = ISNULL(@BookingOffsetMinutes, [BookingOffsetMinutes]),
        [HostLocalDate] = ISNULL(@HostLocalDate, [HostLocalDate]),
        [InviteeName] = ISNULL(@InviteeName, [InviteeName]),
        [InviteeEmail] = ISNULL(@InviteeEmail, [InviteeEmail]),
        [InviteeTimeZone] = ISNULL(@InviteeTimeZone, [InviteeTimeZone]),
        [AdditionalGuestsJSON] = CASE WHEN @AdditionalGuestsJSON_Clear = 1 THEN NULL ELSE ISNULL(@AdditionalGuestsJSON, [AdditionalGuestsJSON]) END,
        [IntakeAnswersJSON] = CASE WHEN @IntakeAnswersJSON_Clear = 1 THEN NULL ELSE ISNULL(@IntakeAnswersJSON, [IntakeAnswersJSON]) END,
        [DurationMinutes] = ISNULL(@DurationMinutes, [DurationMinutes]),
        [Origin] = ISNULL(@Origin, [Origin]),
        [OperationKey] = ISNULL(@OperationKey, [OperationKey]),
        [Status] = ISNULL(@Status, [Status]),
        [RiskLevel] = ISNULL(@RiskLevel, [RiskLevel]),
        [VerificationStatus] = ISNULL(@VerificationStatus, [VerificationStatus]),
        [VerificationCodeHash] = CASE WHEN @VerificationCodeHash_Clear = 1 THEN NULL ELSE ISNULL(@VerificationCodeHash, [VerificationCodeHash]) END,
        [HoldExpiresAt] = CASE WHEN @HoldExpiresAt_Clear = 1 THEN NULL ELSE ISNULL(@HoldExpiresAt, [HoldExpiresAt]) END,
        [ExternalEventID] = CASE WHEN @ExternalEventID_Clear = 1 THEN NULL ELSE ISNULL(@ExternalEventID, [ExternalEventID]) END,
        [ICalUID] = CASE WHEN @ICalUID_Clear = 1 THEN NULL ELSE ISNULL(@ICalUID, [ICalUID]) END,
        [ConferenceURL] = CASE WHEN @ConferenceURL_Clear = 1 THEN NULL ELSE ISNULL(@ConferenceURL, [ConferenceURL]) END,
        [ConferenceStatus] = ISNULL(@ConferenceStatus, [ConferenceStatus]),
        [CancellationReason] = CASE WHEN @CancellationReason_Clear = 1 THEN NULL ELSE ISNULL(@CancellationReason, [CancellationReason]) END,
        [Revision] = ISNULL(@Revision, [Revision]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwSchedulingBookings] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwSchedulingBookings]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateSchedulingBooking] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the SchedulingBooking table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateSchedulingBooking]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateSchedulingBooking];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateSchedulingBooking
ON [${flyway:defaultSchema}].[SchedulingBooking]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[SchedulingBooking]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[SchedulingBooking] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Scheduling Bookings */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateSchedulingBooking] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Scheduling Bookings */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Bookings
-- Item: spDeleteSchedulingBooking
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR SchedulingBooking
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteSchedulingBooking]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteSchedulingBooking];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteSchedulingBooking]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[SchedulingBooking]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteSchedulingBooking] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Scheduling Bookings */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteSchedulingBooking] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for SchedulingEventType */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Event Types
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key OwnerUserID in table SchedulingEventType
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SchedulingEventType_OwnerUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingEventType]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingEventType]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_SchedulingEventType_OwnerUserID ON [${flyway:defaultSchema}].[SchedulingEventType] ([OwnerUserID]);

-- Index for foreign key HostPoolID in table SchedulingEventType
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SchedulingEventType_HostPoolID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingEventType]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingEventType]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'HostPoolID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SchedulingEventType_HostPoolID ON [${flyway:defaultSchema}].[SchedulingEventType] ([HostPoolID]);

-- Index for foreign key DefaultScheduleID in table SchedulingEventType
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SchedulingEventType_DefaultScheduleID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingEventType]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingEventType]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'DefaultScheduleID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SchedulingEventType_DefaultScheduleID ON [${flyway:defaultSchema}].[SchedulingEventType] ([DefaultScheduleID]);

-- Index for foreign key PublicEndpointID in table SchedulingEventType
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SchedulingEventType_PublicEndpointID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingEventType]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingEventType]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'PublicEndpointID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SchedulingEventType_PublicEndpointID ON [${flyway:defaultSchema}].[SchedulingEventType] ([PublicEndpointID]);

/* Base View SQL for MJ: Scheduling Event Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Event Types
-- Item: vwSchedulingEventTypes
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Scheduling Event Types
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  SchedulingEventType
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwSchedulingEventTypes]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwSchedulingEventTypes];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwSchedulingEventTypes]
AS
SELECT
    s.*,
    MJUser_OwnerUserID.[Name] AS [OwnerUser],
    MJSchedulingHostPool_HostPoolID.[Name] AS [HostPool],
    MJAvailabilitySchedule_DefaultScheduleID.[Name] AS [DefaultSchedule]
FROM
    [${flyway:defaultSchema}].[SchedulingEventType] AS s
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OwnerUserID
  ON
    [s].[OwnerUserID] = MJUser_OwnerUserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[SchedulingHostPool] AS MJSchedulingHostPool_HostPoolID
  ON
    [s].[HostPoolID] = MJSchedulingHostPool_HostPoolID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AvailabilitySchedule] AS MJAvailabilitySchedule_DefaultScheduleID
  ON
    [s].[DefaultScheduleID] = MJAvailabilitySchedule_DefaultScheduleID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwSchedulingEventTypes] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Scheduling Event Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Event Types
-- Item: Permissions for vwSchedulingEventTypes
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwSchedulingEventTypes] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Scheduling Event Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Event Types
-- Item: spCreateSchedulingEventType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR SchedulingEventType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateSchedulingEventType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateSchedulingEventType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateSchedulingEventType]
    @ID uniqueidentifier = NULL,
    @OwnerUserID uniqueidentifier,
    @HostPoolID uniqueidentifier,
    @DefaultScheduleID_Clear bit = 0,
    @DefaultScheduleID uniqueidentifier = NULL,
    @PublicEndpointID_Clear bit = 0,
    @PublicEndpointID uniqueidentifier = NULL,
    @ProfileSlug nvarchar(100),
    @EventSlug nvarchar(100),
    @Name nvarchar(200),
    @Description_Clear bit = 0,
    @Description nvarchar(1000) = NULL,
    @HostMode nvarchar(20) = NULL,
    @DefaultDurationMinutes int = NULL,
    @AllowedDurationsJSON nvarchar(200) = NULL,
    @StartIncrementMinutes int = NULL,
    @BufferBeforeMinutes int = NULL,
    @BufferAfterMinutes int = NULL,
    @MinimumNoticeMinutes int = NULL,
    @RollingHorizonDays int = NULL,
    @MaxBookingsPerDay_Clear bit = 0,
    @MaxBookingsPerDay int = NULL,
    @MaxBookingsPerWeek_Clear bit = 0,
    @MaxBookingsPerWeek int = NULL,
    @LocationMode nvarchar(30) = NULL,
    @LocationDetails_Clear bit = 0,
    @LocationDetails nvarchar(500) = NULL,
    @VerificationPolicy nvarchar(20) = NULL,
    @AllowGuests bit = NULL,
    @MaxAdditionalGuests int = NULL,
    @AllowReschedule bit = NULL,
    @AllowCancel bit = NULL,
    @ChangeNoticeMinutes int = NULL,
    @InlineQuestionsJSON_Clear bit = 0,
    @InlineQuestionsJSON nvarchar(MAX) = NULL,
    @LinkedFormID_Clear bit = 0,
    @LinkedFormID uniqueidentifier = NULL,
    @PolicyRevision int = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[SchedulingEventType]
            (
                [ID],
                [OwnerUserID],
                [HostPoolID],
                [DefaultScheduleID],
                [PublicEndpointID],
                [ProfileSlug],
                [EventSlug],
                [Name],
                [Description],
                [HostMode],
                [DefaultDurationMinutes],
                [AllowedDurationsJSON],
                [StartIncrementMinutes],
                [BufferBeforeMinutes],
                [BufferAfterMinutes],
                [MinimumNoticeMinutes],
                [RollingHorizonDays],
                [MaxBookingsPerDay],
                [MaxBookingsPerWeek],
                [LocationMode],
                [LocationDetails],
                [VerificationPolicy],
                [AllowGuests],
                [MaxAdditionalGuests],
                [AllowReschedule],
                [AllowCancel],
                [ChangeNoticeMinutes],
                [InlineQuestionsJSON],
                [LinkedFormID],
                [PolicyRevision],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @OwnerUserID,
                @HostPoolID,
                CASE WHEN @DefaultScheduleID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultScheduleID, NULL) END,
                CASE WHEN @PublicEndpointID_Clear = 1 THEN NULL ELSE ISNULL(@PublicEndpointID, NULL) END,
                @ProfileSlug,
                @EventSlug,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@HostMode, 'OneOnOne'),
                ISNULL(@DefaultDurationMinutes, 30),
                ISNULL(@AllowedDurationsJSON, '[30]'),
                ISNULL(@StartIncrementMinutes, 15),
                ISNULL(@BufferBeforeMinutes, 0),
                ISNULL(@BufferAfterMinutes, 0),
                ISNULL(@MinimumNoticeMinutes, 60),
                ISNULL(@RollingHorizonDays, 30),
                CASE WHEN @MaxBookingsPerDay_Clear = 1 THEN NULL ELSE ISNULL(@MaxBookingsPerDay, NULL) END,
                CASE WHEN @MaxBookingsPerWeek_Clear = 1 THEN NULL ELSE ISNULL(@MaxBookingsPerWeek, NULL) END,
                ISNULL(@LocationMode, 'AutoConference'),
                CASE WHEN @LocationDetails_Clear = 1 THEN NULL ELSE ISNULL(@LocationDetails, NULL) END,
                ISNULL(@VerificationPolicy, 'RiskBased'),
                ISNULL(@AllowGuests, 0),
                ISNULL(@MaxAdditionalGuests, 0),
                ISNULL(@AllowReschedule, 1),
                ISNULL(@AllowCancel, 1),
                ISNULL(@ChangeNoticeMinutes, 60),
                CASE WHEN @InlineQuestionsJSON_Clear = 1 THEN NULL ELSE ISNULL(@InlineQuestionsJSON, NULL) END,
                CASE WHEN @LinkedFormID_Clear = 1 THEN NULL ELSE ISNULL(@LinkedFormID, NULL) END,
                ISNULL(@PolicyRevision, 1),
                ISNULL(@Status, 'Published')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[SchedulingEventType]
            (
                [OwnerUserID],
                [HostPoolID],
                [DefaultScheduleID],
                [PublicEndpointID],
                [ProfileSlug],
                [EventSlug],
                [Name],
                [Description],
                [HostMode],
                [DefaultDurationMinutes],
                [AllowedDurationsJSON],
                [StartIncrementMinutes],
                [BufferBeforeMinutes],
                [BufferAfterMinutes],
                [MinimumNoticeMinutes],
                [RollingHorizonDays],
                [MaxBookingsPerDay],
                [MaxBookingsPerWeek],
                [LocationMode],
                [LocationDetails],
                [VerificationPolicy],
                [AllowGuests],
                [MaxAdditionalGuests],
                [AllowReschedule],
                [AllowCancel],
                [ChangeNoticeMinutes],
                [InlineQuestionsJSON],
                [LinkedFormID],
                [PolicyRevision],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @OwnerUserID,
                @HostPoolID,
                CASE WHEN @DefaultScheduleID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultScheduleID, NULL) END,
                CASE WHEN @PublicEndpointID_Clear = 1 THEN NULL ELSE ISNULL(@PublicEndpointID, NULL) END,
                @ProfileSlug,
                @EventSlug,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@HostMode, 'OneOnOne'),
                ISNULL(@DefaultDurationMinutes, 30),
                ISNULL(@AllowedDurationsJSON, '[30]'),
                ISNULL(@StartIncrementMinutes, 15),
                ISNULL(@BufferBeforeMinutes, 0),
                ISNULL(@BufferAfterMinutes, 0),
                ISNULL(@MinimumNoticeMinutes, 60),
                ISNULL(@RollingHorizonDays, 30),
                CASE WHEN @MaxBookingsPerDay_Clear = 1 THEN NULL ELSE ISNULL(@MaxBookingsPerDay, NULL) END,
                CASE WHEN @MaxBookingsPerWeek_Clear = 1 THEN NULL ELSE ISNULL(@MaxBookingsPerWeek, NULL) END,
                ISNULL(@LocationMode, 'AutoConference'),
                CASE WHEN @LocationDetails_Clear = 1 THEN NULL ELSE ISNULL(@LocationDetails, NULL) END,
                ISNULL(@VerificationPolicy, 'RiskBased'),
                ISNULL(@AllowGuests, 0),
                ISNULL(@MaxAdditionalGuests, 0),
                ISNULL(@AllowReschedule, 1),
                ISNULL(@AllowCancel, 1),
                ISNULL(@ChangeNoticeMinutes, 60),
                CASE WHEN @InlineQuestionsJSON_Clear = 1 THEN NULL ELSE ISNULL(@InlineQuestionsJSON, NULL) END,
                CASE WHEN @LinkedFormID_Clear = 1 THEN NULL ELSE ISNULL(@LinkedFormID, NULL) END,
                ISNULL(@PolicyRevision, 1),
                ISNULL(@Status, 'Published')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwSchedulingEventTypes] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateSchedulingEventType] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Scheduling Event Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateSchedulingEventType] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Scheduling Event Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Event Types
-- Item: spUpdateSchedulingEventType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR SchedulingEventType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateSchedulingEventType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateSchedulingEventType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateSchedulingEventType]
    @ID uniqueidentifier,
    @OwnerUserID uniqueidentifier = NULL,
    @HostPoolID uniqueidentifier = NULL,
    @DefaultScheduleID_Clear bit = 0,
    @DefaultScheduleID uniqueidentifier = NULL,
    @PublicEndpointID_Clear bit = 0,
    @PublicEndpointID uniqueidentifier = NULL,
    @ProfileSlug nvarchar(100) = NULL,
    @EventSlug nvarchar(100) = NULL,
    @Name nvarchar(200) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(1000) = NULL,
    @HostMode nvarchar(20) = NULL,
    @DefaultDurationMinutes int = NULL,
    @AllowedDurationsJSON nvarchar(200) = NULL,
    @StartIncrementMinutes int = NULL,
    @BufferBeforeMinutes int = NULL,
    @BufferAfterMinutes int = NULL,
    @MinimumNoticeMinutes int = NULL,
    @RollingHorizonDays int = NULL,
    @MaxBookingsPerDay_Clear bit = 0,
    @MaxBookingsPerDay int = NULL,
    @MaxBookingsPerWeek_Clear bit = 0,
    @MaxBookingsPerWeek int = NULL,
    @LocationMode nvarchar(30) = NULL,
    @LocationDetails_Clear bit = 0,
    @LocationDetails nvarchar(500) = NULL,
    @VerificationPolicy nvarchar(20) = NULL,
    @AllowGuests bit = NULL,
    @MaxAdditionalGuests int = NULL,
    @AllowReschedule bit = NULL,
    @AllowCancel bit = NULL,
    @ChangeNoticeMinutes int = NULL,
    @InlineQuestionsJSON_Clear bit = 0,
    @InlineQuestionsJSON nvarchar(MAX) = NULL,
    @LinkedFormID_Clear bit = 0,
    @LinkedFormID uniqueidentifier = NULL,
    @PolicyRevision int = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[SchedulingEventType]
    SET
        [OwnerUserID] = ISNULL(@OwnerUserID, [OwnerUserID]),
        [HostPoolID] = ISNULL(@HostPoolID, [HostPoolID]),
        [DefaultScheduleID] = CASE WHEN @DefaultScheduleID_Clear = 1 THEN NULL ELSE ISNULL(@DefaultScheduleID, [DefaultScheduleID]) END,
        [PublicEndpointID] = CASE WHEN @PublicEndpointID_Clear = 1 THEN NULL ELSE ISNULL(@PublicEndpointID, [PublicEndpointID]) END,
        [ProfileSlug] = ISNULL(@ProfileSlug, [ProfileSlug]),
        [EventSlug] = ISNULL(@EventSlug, [EventSlug]),
        [Name] = ISNULL(@Name, [Name]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [HostMode] = ISNULL(@HostMode, [HostMode]),
        [DefaultDurationMinutes] = ISNULL(@DefaultDurationMinutes, [DefaultDurationMinutes]),
        [AllowedDurationsJSON] = ISNULL(@AllowedDurationsJSON, [AllowedDurationsJSON]),
        [StartIncrementMinutes] = ISNULL(@StartIncrementMinutes, [StartIncrementMinutes]),
        [BufferBeforeMinutes] = ISNULL(@BufferBeforeMinutes, [BufferBeforeMinutes]),
        [BufferAfterMinutes] = ISNULL(@BufferAfterMinutes, [BufferAfterMinutes]),
        [MinimumNoticeMinutes] = ISNULL(@MinimumNoticeMinutes, [MinimumNoticeMinutes]),
        [RollingHorizonDays] = ISNULL(@RollingHorizonDays, [RollingHorizonDays]),
        [MaxBookingsPerDay] = CASE WHEN @MaxBookingsPerDay_Clear = 1 THEN NULL ELSE ISNULL(@MaxBookingsPerDay, [MaxBookingsPerDay]) END,
        [MaxBookingsPerWeek] = CASE WHEN @MaxBookingsPerWeek_Clear = 1 THEN NULL ELSE ISNULL(@MaxBookingsPerWeek, [MaxBookingsPerWeek]) END,
        [LocationMode] = ISNULL(@LocationMode, [LocationMode]),
        [LocationDetails] = CASE WHEN @LocationDetails_Clear = 1 THEN NULL ELSE ISNULL(@LocationDetails, [LocationDetails]) END,
        [VerificationPolicy] = ISNULL(@VerificationPolicy, [VerificationPolicy]),
        [AllowGuests] = ISNULL(@AllowGuests, [AllowGuests]),
        [MaxAdditionalGuests] = ISNULL(@MaxAdditionalGuests, [MaxAdditionalGuests]),
        [AllowReschedule] = ISNULL(@AllowReschedule, [AllowReschedule]),
        [AllowCancel] = ISNULL(@AllowCancel, [AllowCancel]),
        [ChangeNoticeMinutes] = ISNULL(@ChangeNoticeMinutes, [ChangeNoticeMinutes]),
        [InlineQuestionsJSON] = CASE WHEN @InlineQuestionsJSON_Clear = 1 THEN NULL ELSE ISNULL(@InlineQuestionsJSON, [InlineQuestionsJSON]) END,
        [LinkedFormID] = CASE WHEN @LinkedFormID_Clear = 1 THEN NULL ELSE ISNULL(@LinkedFormID, [LinkedFormID]) END,
        [PolicyRevision] = ISNULL(@PolicyRevision, [PolicyRevision]),
        [Status] = ISNULL(@Status, [Status]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwSchedulingEventTypes] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwSchedulingEventTypes]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateSchedulingEventType] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the SchedulingEventType table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateSchedulingEventType]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateSchedulingEventType];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateSchedulingEventType
ON [${flyway:defaultSchema}].[SchedulingEventType]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[SchedulingEventType]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[SchedulingEventType] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Scheduling Event Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateSchedulingEventType] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Scheduling Event Types */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Event Types
-- Item: spDeleteSchedulingEventType
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR SchedulingEventType
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteSchedulingEventType]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteSchedulingEventType];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteSchedulingEventType]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[SchedulingEventType]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteSchedulingEventType] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Scheduling Event Types */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteSchedulingEventType] TO [cdp_Developer], [cdp_Integration];

/* Index for Foreign Keys for SchedulingHostPoolMember */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Host Pool Members
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key HostPoolID in table SchedulingHostPoolMember
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SchedulingHostPoolMember_HostPoolID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingHostPoolMember]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingHostPoolMember]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'HostPoolID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SchedulingHostPoolMember_HostPoolID ON [${flyway:defaultSchema}].[SchedulingHostPoolMember] ([HostPoolID]);

-- Index for foreign key UserID in table SchedulingHostPoolMember
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SchedulingHostPoolMember_UserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingHostPoolMember]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingHostPoolMember]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_SchedulingHostPoolMember_UserID ON [${flyway:defaultSchema}].[SchedulingHostPoolMember] ([UserID]);

-- Index for foreign key WriteAvailabilityAccountID in table SchedulingHostPoolMember
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SchedulingHostPoolMember_WriteAvailabilityAccountID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingHostPoolMember]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingHostPoolMember]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'WriteAvailabilityAccountID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SchedulingHostPoolMember_WriteAvailabilityAccountID ON [${flyway:defaultSchema}].[SchedulingHostPoolMember] ([WriteAvailabilityAccountID]);

-- Index for foreign key AvailabilityScheduleID in table SchedulingHostPoolMember
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SchedulingHostPoolMember_AvailabilityScheduleID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingHostPoolMember]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingHostPoolMember]')
    AND i.has_filter = 0
    AND i.is_disabled = 0
    AND i.is_hypothetical = 0
    AND (
        SELECT COUNT(*)
        FROM sys.index_columns ic
        WHERE ic.object_id = i.object_id
        AND ic.index_id = i.index_id
        AND ic.is_included_column = 0
        AND ((ic.key_ordinal = 1 AND COL_NAME(ic.object_id, ic.column_id) = 'AvailabilityScheduleID'))
    ) = 1
)
CREATE INDEX IDX_AUTO_MJ_FKEY_SchedulingHostPoolMember_AvailabilityScheduleID ON [${flyway:defaultSchema}].[SchedulingHostPoolMember] ([AvailabilityScheduleID]);

/* Base View SQL for MJ: Scheduling Host Pool Members */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Host Pool Members
-- Item: vwSchedulingHostPoolMembers
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Scheduling Host Pool Members
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  SchedulingHostPoolMember
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwSchedulingHostPoolMembers]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwSchedulingHostPoolMembers];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwSchedulingHostPoolMembers]
AS
SELECT
    s.*,
    MJSchedulingHostPool_HostPoolID.[Name] AS [HostPool],
    MJUser_UserID.[Name] AS [User],
    MJAvailabilitySchedule_AvailabilityScheduleID.[Name] AS [AvailabilitySchedule]
FROM
    [${flyway:defaultSchema}].[SchedulingHostPoolMember] AS s
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[SchedulingHostPool] AS MJSchedulingHostPool_HostPoolID
  ON
    [s].[HostPoolID] = MJSchedulingHostPool_HostPoolID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_UserID
  ON
    [s].[UserID] = MJUser_UserID.[ID]
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[AvailabilitySchedule] AS MJAvailabilitySchedule_AvailabilityScheduleID
  ON
    [s].[AvailabilityScheduleID] = MJAvailabilitySchedule_AvailabilityScheduleID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwSchedulingHostPoolMembers] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Scheduling Host Pool Members */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Host Pool Members
-- Item: Permissions for vwSchedulingHostPoolMembers
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwSchedulingHostPoolMembers] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Scheduling Host Pool Members */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Host Pool Members
-- Item: spCreateSchedulingHostPoolMember
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR SchedulingHostPoolMember
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateSchedulingHostPoolMember]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateSchedulingHostPoolMember];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateSchedulingHostPoolMember]
    @ID uniqueidentifier = NULL,
    @HostPoolID uniqueidentifier,
    @UserID uniqueidentifier,
    @HostRole nvarchar(20) = NULL,
    @WriteAvailabilityAccountID_Clear bit = 0,
    @WriteAvailabilityAccountID uniqueidentifier = NULL,
    @AvailabilityScheduleID_Clear bit = 0,
    @AvailabilityScheduleID uniqueidentifier = NULL,
    @Weight int = NULL,
    @Priority int = NULL,
    @ConsentStatus nvarchar(20) = NULL,
    @ConsentedPolicyRevision_Clear bit = 0,
    @ConsentedPolicyRevision int = NULL,
    @ConsentedAt_Clear bit = 0,
    @ConsentedAt datetimeoffset = NULL,
    @LastAssignedAt_Clear bit = 0,
    @LastAssignedAt datetimeoffset = NULL,
    @ColdStartBaselineCount int = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[SchedulingHostPoolMember]
            (
                [ID],
                [HostPoolID],
                [UserID],
                [HostRole],
                [WriteAvailabilityAccountID],
                [AvailabilityScheduleID],
                [Weight],
                [Priority],
                [ConsentStatus],
                [ConsentedPolicyRevision],
                [ConsentedAt],
                [LastAssignedAt],
                [ColdStartBaselineCount],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @HostPoolID,
                @UserID,
                ISNULL(@HostRole, 'PoolMember'),
                CASE WHEN @WriteAvailabilityAccountID_Clear = 1 THEN NULL ELSE ISNULL(@WriteAvailabilityAccountID, NULL) END,
                CASE WHEN @AvailabilityScheduleID_Clear = 1 THEN NULL ELSE ISNULL(@AvailabilityScheduleID, NULL) END,
                ISNULL(@Weight, 1),
                ISNULL(@Priority, 100),
                ISNULL(@ConsentStatus, 'Pending'),
                CASE WHEN @ConsentedPolicyRevision_Clear = 1 THEN NULL ELSE ISNULL(@ConsentedPolicyRevision, NULL) END,
                CASE WHEN @ConsentedAt_Clear = 1 THEN NULL ELSE ISNULL(@ConsentedAt, NULL) END,
                CASE WHEN @LastAssignedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastAssignedAt, NULL) END,
                ISNULL(@ColdStartBaselineCount, 0),
                ISNULL(@Status, 'Active')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[SchedulingHostPoolMember]
            (
                [HostPoolID],
                [UserID],
                [HostRole],
                [WriteAvailabilityAccountID],
                [AvailabilityScheduleID],
                [Weight],
                [Priority],
                [ConsentStatus],
                [ConsentedPolicyRevision],
                [ConsentedAt],
                [LastAssignedAt],
                [ColdStartBaselineCount],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @HostPoolID,
                @UserID,
                ISNULL(@HostRole, 'PoolMember'),
                CASE WHEN @WriteAvailabilityAccountID_Clear = 1 THEN NULL ELSE ISNULL(@WriteAvailabilityAccountID, NULL) END,
                CASE WHEN @AvailabilityScheduleID_Clear = 1 THEN NULL ELSE ISNULL(@AvailabilityScheduleID, NULL) END,
                ISNULL(@Weight, 1),
                ISNULL(@Priority, 100),
                ISNULL(@ConsentStatus, 'Pending'),
                CASE WHEN @ConsentedPolicyRevision_Clear = 1 THEN NULL ELSE ISNULL(@ConsentedPolicyRevision, NULL) END,
                CASE WHEN @ConsentedAt_Clear = 1 THEN NULL ELSE ISNULL(@ConsentedAt, NULL) END,
                CASE WHEN @LastAssignedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastAssignedAt, NULL) END,
                ISNULL(@ColdStartBaselineCount, 0),
                ISNULL(@Status, 'Active')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwSchedulingHostPoolMembers] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateSchedulingHostPoolMember] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Scheduling Host Pool Members */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateSchedulingHostPoolMember] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Scheduling Host Pool Members */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Host Pool Members
-- Item: spUpdateSchedulingHostPoolMember
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR SchedulingHostPoolMember
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateSchedulingHostPoolMember]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateSchedulingHostPoolMember];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateSchedulingHostPoolMember]
    @ID uniqueidentifier,
    @HostPoolID uniqueidentifier = NULL,
    @UserID uniqueidentifier = NULL,
    @HostRole nvarchar(20) = NULL,
    @WriteAvailabilityAccountID_Clear bit = 0,
    @WriteAvailabilityAccountID uniqueidentifier = NULL,
    @AvailabilityScheduleID_Clear bit = 0,
    @AvailabilityScheduleID uniqueidentifier = NULL,
    @Weight int = NULL,
    @Priority int = NULL,
    @ConsentStatus nvarchar(20) = NULL,
    @ConsentedPolicyRevision_Clear bit = 0,
    @ConsentedPolicyRevision int = NULL,
    @ConsentedAt_Clear bit = 0,
    @ConsentedAt datetimeoffset = NULL,
    @LastAssignedAt_Clear bit = 0,
    @LastAssignedAt datetimeoffset = NULL,
    @ColdStartBaselineCount int = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[SchedulingHostPoolMember]
    SET
        [HostPoolID] = ISNULL(@HostPoolID, [HostPoolID]),
        [UserID] = ISNULL(@UserID, [UserID]),
        [HostRole] = ISNULL(@HostRole, [HostRole]),
        [WriteAvailabilityAccountID] = CASE WHEN @WriteAvailabilityAccountID_Clear = 1 THEN NULL ELSE ISNULL(@WriteAvailabilityAccountID, [WriteAvailabilityAccountID]) END,
        [AvailabilityScheduleID] = CASE WHEN @AvailabilityScheduleID_Clear = 1 THEN NULL ELSE ISNULL(@AvailabilityScheduleID, [AvailabilityScheduleID]) END,
        [Weight] = ISNULL(@Weight, [Weight]),
        [Priority] = ISNULL(@Priority, [Priority]),
        [ConsentStatus] = ISNULL(@ConsentStatus, [ConsentStatus]),
        [ConsentedPolicyRevision] = CASE WHEN @ConsentedPolicyRevision_Clear = 1 THEN NULL ELSE ISNULL(@ConsentedPolicyRevision, [ConsentedPolicyRevision]) END,
        [ConsentedAt] = CASE WHEN @ConsentedAt_Clear = 1 THEN NULL ELSE ISNULL(@ConsentedAt, [ConsentedAt]) END,
        [LastAssignedAt] = CASE WHEN @LastAssignedAt_Clear = 1 THEN NULL ELSE ISNULL(@LastAssignedAt, [LastAssignedAt]) END,
        [ColdStartBaselineCount] = ISNULL(@ColdStartBaselineCount, [ColdStartBaselineCount]),
        [Status] = ISNULL(@Status, [Status]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwSchedulingHostPoolMembers] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwSchedulingHostPoolMembers]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateSchedulingHostPoolMember] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the SchedulingHostPoolMember table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateSchedulingHostPoolMember]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateSchedulingHostPoolMember];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateSchedulingHostPoolMember
ON [${flyway:defaultSchema}].[SchedulingHostPoolMember]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[SchedulingHostPoolMember]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[SchedulingHostPoolMember] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Scheduling Host Pool Members */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateSchedulingHostPoolMember] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Scheduling Host Pool Members */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Host Pool Members
-- Item: spDeleteSchedulingHostPoolMember
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR SchedulingHostPoolMember
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteSchedulingHostPoolMember]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteSchedulingHostPoolMember];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteSchedulingHostPoolMember]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[SchedulingHostPoolMember]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteSchedulingHostPoolMember] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Scheduling Host Pool Members */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteSchedulingHostPoolMember] TO [cdp_Developer], [cdp_Integration];

/* SQL text to update entity field related entity name field map for entity field ID B435276B-E6A5-4D7D-A5B1-A987D56620D4 */
EXEC [${flyway:defaultSchema}].[spUpdateEntityFieldRelatedEntityNameFieldMap] @EntityFieldID='B435276B-E6A5-4D7D-A5B1-A987D56620D4', @RelatedEntityNameFieldMap='OwnerUser';

/* Index for Foreign Keys for SchedulingHostPool */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Host Pools
-- Item: Index for Foreign Keys
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------
-- Index for foreign key OwnerUserID in table SchedulingHostPool
-- Skipped when the index exists or another unfiltered index already leads with the column.
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = 'IDX_AUTO_MJ_FKEY_SchedulingHostPool_OwnerUserID'
    AND object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingHostPool]')
    UNION ALL
    SELECT 1
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('[${flyway:defaultSchema}].[SchedulingHostPool]')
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
CREATE INDEX IDX_AUTO_MJ_FKEY_SchedulingHostPool_OwnerUserID ON [${flyway:defaultSchema}].[SchedulingHostPool] ([OwnerUserID]);

/* Base View SQL for MJ: Scheduling Host Pools */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Host Pools
-- Item: vwSchedulingHostPools
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Scheduling Host Pools
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  SchedulingHostPool
-----               PRIMARY KEY: ID
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[vwSchedulingHostPools]', 'V') IS NOT NULL
    DROP VIEW [${flyway:defaultSchema}].[vwSchedulingHostPools];
GO

CREATE VIEW [${flyway:defaultSchema}].[vwSchedulingHostPools]
AS
SELECT
    s.*,
    MJUser_OwnerUserID.[Name] AS [OwnerUser]
FROM
    [${flyway:defaultSchema}].[SchedulingHostPool] AS s
LEFT OUTER JOIN
    [${flyway:defaultSchema}].[User] AS MJUser_OwnerUserID
  ON
    [s].[OwnerUserID] = MJUser_OwnerUserID.[ID]
GO
GRANT SELECT ON [${flyway:defaultSchema}].[vwSchedulingHostPools] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* Base View Permissions SQL for MJ: Scheduling Host Pools */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Host Pools
-- Item: Permissions for vwSchedulingHostPools
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

GRANT SELECT ON [${flyway:defaultSchema}].[vwSchedulingHostPools] TO [cdp_UI], [cdp_Developer], [cdp_Integration];

/* spCreate SQL for MJ: Scheduling Host Pools */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Host Pools
-- Item: spCreateSchedulingHostPool
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- CREATE PROCEDURE FOR SchedulingHostPool
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spCreateSchedulingHostPool]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spCreateSchedulingHostPool];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spCreateSchedulingHostPool]
    @ID uniqueidentifier = NULL,
    @OwnerUserID uniqueidentifier,
    @Name nvarchar(150),
    @Description_Clear bit = 0,
    @Description nvarchar(500) = NULL,
    @HostMode nvarchar(20) = NULL,
    @DistributionPolicy nvarchar(20) = NULL,
    @FairnessWindowDays int = NULL,
    @PolicyRevision int = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @InsertedRow TABLE ([ID] UNIQUEIDENTIFIER)

    IF @ID IS NOT NULL
    BEGIN
        -- User provided a value, use it
        INSERT INTO [${flyway:defaultSchema}].[SchedulingHostPool]
            (
                [ID],
                [OwnerUserID],
                [Name],
                [Description],
                [HostMode],
                [DistributionPolicy],
                [FairnessWindowDays],
                [PolicyRevision],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @ID,
                @OwnerUserID,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@HostMode, 'OneOnOne'),
                ISNULL(@DistributionPolicy, 'Balanced'),
                ISNULL(@FairnessWindowDays, 30),
                ISNULL(@PolicyRevision, 1),
                ISNULL(@Status, 'Active')
            )
    END
    ELSE
    BEGIN
        -- No value provided, let database use its default (e.g., NEWSEQUENTIALID())
        INSERT INTO [${flyway:defaultSchema}].[SchedulingHostPool]
            (
                [OwnerUserID],
                [Name],
                [Description],
                [HostMode],
                [DistributionPolicy],
                [FairnessWindowDays],
                [PolicyRevision],
                [Status]
            )
        OUTPUT INSERTED.[ID] INTO @InsertedRow
        VALUES
            (
                @OwnerUserID,
                @Name,
                CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, NULL) END,
                ISNULL(@HostMode, 'OneOnOne'),
                ISNULL(@DistributionPolicy, 'Balanced'),
                ISNULL(@FairnessWindowDays, 30),
                ISNULL(@PolicyRevision, 1),
                ISNULL(@Status, 'Active')
            )
    END
    -- return the new record from the base view, which might have some calculated fields
    DECLARE @__mj_InsertedID UNIQUEIDENTIFIER = (SELECT TOP (1) [ID] FROM @InsertedRow);
    SELECT * FROM [${flyway:defaultSchema}].[vwSchedulingHostPools] WHERE [ID] = @__mj_InsertedID
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateSchedulingHostPool] TO [cdp_Developer], [cdp_Integration];

/* spCreate Permissions for MJ: Scheduling Host Pools */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spCreateSchedulingHostPool] TO [cdp_Developer], [cdp_Integration];

/* spUpdate SQL for MJ: Scheduling Host Pools */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Host Pools
-- Item: spUpdateSchedulingHostPool
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- UPDATE PROCEDURE FOR SchedulingHostPool
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spUpdateSchedulingHostPool]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spUpdateSchedulingHostPool];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spUpdateSchedulingHostPool]
    @ID uniqueidentifier,
    @OwnerUserID uniqueidentifier = NULL,
    @Name nvarchar(150) = NULL,
    @Description_Clear bit = 0,
    @Description nvarchar(500) = NULL,
    @HostMode nvarchar(20) = NULL,
    @DistributionPolicy nvarchar(20) = NULL,
    @FairnessWindowDays int = NULL,
    @PolicyRevision int = NULL,
    @Status nvarchar(20) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE
        [${flyway:defaultSchema}].[SchedulingHostPool]
    SET
        [OwnerUserID] = ISNULL(@OwnerUserID, [OwnerUserID]),
        [Name] = ISNULL(@Name, [Name]),
        [Description] = CASE WHEN @Description_Clear = 1 THEN NULL ELSE ISNULL(@Description, [Description]) END,
        [HostMode] = ISNULL(@HostMode, [HostMode]),
        [DistributionPolicy] = ISNULL(@DistributionPolicy, [DistributionPolicy]),
        [FairnessWindowDays] = ISNULL(@FairnessWindowDays, [FairnessWindowDays]),
        [PolicyRevision] = ISNULL(@PolicyRevision, [PolicyRevision]),
        [Status] = ISNULL(@Status, [Status]),
        [__mj_UpdatedAt] = GETUTCDATE()
    WHERE
        [ID] = @ID

    -- Check if the update was successful
    IF @@ROWCOUNT = 0
        -- Nothing was updated, return no rows, but column structure from base view intact, semantically correct this way.
        SELECT TOP 0 * FROM [${flyway:defaultSchema}].[vwSchedulingHostPools] WHERE 1=0
    ELSE
        -- Return the updated record so the caller can see the updated values and any calculated fields
        SELECT
                                        *
                                    FROM
                                        [${flyway:defaultSchema}].[vwSchedulingHostPools]
                                    WHERE
                                        [ID] = @ID
                                    
END
GO

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateSchedulingHostPool] TO [cdp_Developer], [cdp_Integration]
GO

------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the SchedulingHostPool table
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[trgUpdateSchedulingHostPool]', 'TR') IS NOT NULL
    DROP TRIGGER [${flyway:defaultSchema}].[trgUpdateSchedulingHostPool];
GO
CREATE TRIGGER [${flyway:defaultSchema}].trgUpdateSchedulingHostPool
ON [${flyway:defaultSchema}].[SchedulingHostPool]
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT UPDATE([__mj_UpdatedAt])
    BEGIN
        UPDATE
            [${flyway:defaultSchema}].[SchedulingHostPool]
        SET
            __mj_UpdatedAt = GETUTCDATE()
        FROM
            [${flyway:defaultSchema}].[SchedulingHostPool] AS _organicTable
        INNER JOIN
            INSERTED AS I ON
            _organicTable.[ID] = I.[ID];
    END
END;
GO

/* spUpdate Permissions for MJ: Scheduling Host Pools */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spUpdateSchedulingHostPool] TO [cdp_Developer], [cdp_Integration];

/* spDelete SQL for MJ: Scheduling Host Pools */
-----------------------------------------------------------------
-- SQL Code Generation
-- Entity: MJ: Scheduling Host Pools
-- Item: spDeleteSchedulingHostPool
--
-- This was generated by the MemberJunction CodeGen tool.
-- This file should NOT be edited by hand.
-----------------------------------------------------------------

------------------------------------------------------------
----- DELETE PROCEDURE FOR SchedulingHostPool
------------------------------------------------------------
IF OBJECT_ID('[${flyway:defaultSchema}].[spDeleteSchedulingHostPool]', 'P') IS NOT NULL
    DROP PROCEDURE [${flyway:defaultSchema}].[spDeleteSchedulingHostPool];
GO

CREATE PROCEDURE [${flyway:defaultSchema}].[spDeleteSchedulingHostPool]
    @ID uniqueidentifier
AS
BEGIN
    SET NOCOUNT ON;

    DELETE FROM
        [${flyway:defaultSchema}].[SchedulingHostPool]
    WHERE
        [ID] = @ID


    -- Check if the delete was successful
    IF @@ROWCOUNT = 0
        SELECT NULL AS [ID] -- Return NULL for all primary key fields to indicate no record was deleted
    ELSE
        SELECT @ID AS [ID] -- Return the primary key values to indicate we successfully deleted the record
END
GO
GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteSchedulingHostPool] TO [cdp_Developer], [cdp_Integration];

/* spDelete Permissions for MJ: Scheduling Host Pools */

GRANT EXECUTE ON [${flyway:defaultSchema}].[spDeleteSchedulingHostPool] TO [cdp_Developer], [cdp_Integration];

/* SQL text to insert 13 new entity field(s) */

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a32cb2da-8b43-4b59-9ba7-388705f8b768' OR (EntityID = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND Name = 'OwnerUser')) BEGIN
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
            'a32cb2da-8b43-4b59-9ba7-388705f8b768',
            'FAC5924A-43DA-42E6-903B-135C3D04EDEA', -- Entity: MJ: Scheduling Host Pools
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '5cdcc99e-7e1b-4fa8-8aa1-901fd323cbaa' OR (EntityID = '40148653-124C-4C8B-84D5-3D5603987B4E' AND Name = 'OwnerUser')) BEGIN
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
            '5cdcc99e-7e1b-4fa8-8aa1-901fd323cbaa',
            '40148653-124C-4C8B-84D5-3D5603987B4E', -- Entity: MJ: Calendar Availability Projections
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '40148653-124C-4C8B-84D5-3D5603987B4E'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '7d3bd5e8-4416-4f1c-be76-ca90213d2893' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'EventType')) BEGIN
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
            '7d3bd5e8-4416-4f1c-be76-ca90213d2893',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'EventType',
            'Event Type',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'd3577872-cba5-418e-b883-bce5bc3a0e50' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'HostPool')) BEGIN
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
            'd3577872-cba5-418e-b883-bce5bc3a0e50',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'HostPool',
            'Host Pool',
            NULL,
            'nvarchar',
            300,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '36281100-ac22-45e0-8e31-9f42a789909a' OR (EntityID = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND Name = 'OrganizerUser')) BEGIN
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
            '36281100-ac22-45e0-8e31-9f42a789909a',
            'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', -- Entity: MJ: Scheduling Bookings
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'),
            'OrganizerUser',
            'Organizer User',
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b574866b-9219-4e67-8328-227379d42fd7' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'OwnerUser')) BEGIN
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
            'b574866b-9219-4e67-8328-227379d42fd7',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'a0ae9bcb-9842-40fb-97b9-bab46dccacd2' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'HostPool')) BEGIN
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
            'a0ae9bcb-9842-40fb-97b9-bab46dccacd2',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'HostPool',
            'Host Pool',
            NULL,
            'nvarchar',
            300,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '95356b58-1512-41c3-959f-adb031f0bc6f' OR (EntityID = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND Name = 'DefaultSchedule')) BEGIN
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
            '95356b58-1512-41c3-959f-adb031f0bc6f',
            '846B31FB-7F11-45CA-AED8-694F84AC6DA9', -- Entity: MJ: Scheduling Event Types
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'),
            'DefaultSchedule',
            'Default Schedule',
            NULL,
            'nvarchar',
            300,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '08cc8cad-2c35-4273-8a14-0a834e8e6fd4' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = 'HostPool')) BEGIN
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
            '08cc8cad-2c35-4273-8a14-0a834e8e6fd4',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
            'HostPool',
            'Host Pool',
            NULL,
            'nvarchar',
            300,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'ac598bb2-3317-470d-8e5c-a9b25966cfe4' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = 'User')) BEGIN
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
            'ac598bb2-3317-470d-8e5c-a9b25966cfe4',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '2d12e037-d576-4f34-8386-01876ca41d0f' OR (EntityID = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND Name = 'AvailabilitySchedule')) BEGIN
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
            '2d12e037-d576-4f34-8386-01876ca41d0f',
            '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', -- Entity: MJ: Scheduling Host Pool Members
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'),
            'AvailabilitySchedule',
            'Availability Schedule',
            NULL,
            'nvarchar',
            300,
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = 'b3e2c995-036e-49ed-be23-3d66915d6fbe' OR (EntityID = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND Name = 'OwnerUser')) BEGIN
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
            'b3e2c995-036e-49ed-be23-3d66915d6fbe',
            '1CA46694-2076-474F-BF3A-B74ACAC82808', -- Entity: MJ: Availability Schedules
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = '1CA46694-2076-474F-BF3A-B74ACAC82808'),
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

      IF NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE ID = '32749840-9a19-4166-91ff-53e40fcf4e60' OR (EntityID = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND Name = 'OwnerUser')) BEGIN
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
            '32749840-9a19-4166-91ff-53e40fcf4e60',
            'E6C7224A-1867-4AFD-8942-C1213372E60D', -- Entity: MJ: Calendar Availability Accounts
            (SELECT COALESCE(MAX([Sequence]), 0) + 1 FROM [${flyway:defaultSchema}].[EntityField] WHERE [EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D'),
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

/* SQL text to sync entity indexes (12 added, 0 updated, 0 removed) */
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'c2a7d739-0bfe-48b5-ae2f-b2a4e1252181', '846B31FB-7F11-45CA-AED8-694F84AC6DA9', 'IDX_AUTO_MJ_FKEY_SchedulingEventType_DefaultScheduleID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingEventType_DefaultScheduleID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '8730a51c-69a1-465f-97df-535730ae7701', ei.[ID], '7EF244C7-BCDF-4060-93F1-3DE642ECBB0B', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingEventType_DefaultScheduleID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'f7a7b6c0-84c7-4ff2-b004-a6ad9d0e419e', '846B31FB-7F11-45CA-AED8-694F84AC6DA9', 'IDX_AUTO_MJ_FKEY_SchedulingEventType_HostPoolID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingEventType_HostPoolID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '4148f6b9-b74a-4efc-9fd4-55282660cf65', ei.[ID], 'CFD1F36D-2273-4366-ADCE-814E07622E51', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingEventType_HostPoolID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'f6fc2f55-cf83-4f8b-b11b-5098f4eecd40', '846B31FB-7F11-45CA-AED8-694F84AC6DA9', 'IDX_AUTO_MJ_FKEY_SchedulingEventType_OwnerUserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingEventType_OwnerUserID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'fd962705-229d-4077-8d7f-21fdc344d362', ei.[ID], 'B57A1D3B-B147-4FC2-B444-B04AEB52B28C', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingEventType_OwnerUserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '62ba78ee-653e-48f5-8b54-9769cff3d864', '846B31FB-7F11-45CA-AED8-694F84AC6DA9', 'IDX_AUTO_MJ_FKEY_SchedulingEventType_PublicEndpointID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingEventType_PublicEndpointID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '88e124f4-3be4-4929-bbae-efbf94376351', ei.[ID], 'AC5381DC-0D6D-4651-831C-C805504FCAEC', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingEventType_PublicEndpointID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'c7491f7f-1313-47bb-9c98-367b54a23d5c', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', 'IDX_AUTO_MJ_FKEY_SchedulingHostPoolMember_AvailabilityScheduleID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingHostPoolMember_AvailabilityScheduleID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '463dc013-06e8-4741-9ea4-a06af6ff3e87', ei.[ID], 'A32EF0CE-5C3A-441D-ADA2-363C87B2057C', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingHostPoolMember_AvailabilityScheduleID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '070617ae-ab27-4120-9793-4d0c651a86eb', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', 'IDX_AUTO_MJ_FKEY_SchedulingHostPoolMember_UserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingHostPoolMember_UserID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT '51bee8d7-aa19-43b8-a4d5-9eddc731a693', ei.[ID], 'B4FEFF1F-B029-4984-9B8D-4B881BBDC5A1', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingHostPoolMember_UserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '2a479043-6cef-474c-8bc4-2363b1a36b12', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', 'IDX_AUTO_MJ_FKEY_SchedulingHostPoolMember_WriteAvailabilityAccountID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingHostPoolMember_WriteAvailabilityAccountID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'f31a6a20-45d8-4797-a703-a30379ceb98e', ei.[ID], '961AADB7-E02B-4BD6-9CAB-0B285098A35D', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingHostPoolMember_WriteAvailabilityAccountID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '98a1394d-629f-4ca2-bf98-0e89cdb50d67', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', 'IDX_AUTO_MJ_FKEY_SchedulingBooking_HostPoolID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingBooking_HostPoolID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b4506e3b-5ea7-48a7-9215-5f35a803da74', ei.[ID], 'FED7A0E8-9677-45B5-9ABA-6912F0ED6DE7', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingBooking_HostPoolID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '84b0e01d-69e0-4e30-887c-bae9e5e05946', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', 'IDX_AUTO_MJ_FKEY_SchedulingBooking_WriteAvailabilityAccountID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingBooking_WriteAvailabilityAccountID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'c5bdb90b-7b7a-4a91-83d3-4c5f4164bf2a', ei.[ID], '7D729D4F-F03F-4FD5-BE72-1BA7AADE9BE9', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingBooking_WriteAvailabilityAccountID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT 'cac359ab-8bf5-42e7-b38b-cde4a633b823', 'E6C7224A-1867-4AFD-8942-C1213372E60D', 'IDX_AUTO_MJ_FKEY_CalendarAvailabilityAccount_InboxAccountID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_CalendarAvailabilityAccount_InboxAccountID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'e4bce482-7f8a-4d2d-98c6-bf44ae80272c', ei.[ID], 'ED82D435-0163-4019-A6C3-623B93C9934F', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_CalendarAvailabilityAccount_InboxAccountID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8ecd9214-032c-4d91-90a2-a9b6b8a87c5b', 'E6C7224A-1867-4AFD-8942-C1213372E60D', 'IDX_AUTO_MJ_FKEY_CalendarAvailabilityAccount_UserConnectedAccountID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_CalendarAvailabilityAccount_UserConnectedAccountID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'bfb2d0c0-a99b-4735-af0c-8b5f74f114a9', ei.[ID], 'FF0D8F71-3AAC-4970-9702-B7A16297A188', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_CalendarAvailabilityAccount_UserConnectedAccountID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);
INSERT INTO [${flyway:defaultSchema}].[EntityIndex] ([ID], [EntityID], [Name], [IndexType], [NativeType], [IsUnique], [IsPrimaryKey], [IsClustered], [FilterDefinition], [HasExpressions], [Source], [Status], [Description]) SELECT '8be7b33c-2bf8-4624-8ad2-3288d196805f', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA', 'IDX_AUTO_MJ_FKEY_SchedulingHostPool_OwnerUserID', 'BTree', 'NONCLUSTERED', 0, 0, 0, NULL, 0, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndex] existing WHERE existing.[EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND existing.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingHostPool_OwnerUserID');
INSERT INTO [${flyway:defaultSchema}].[EntityIndexField] ([ID], [EntityIndexID], [EntityFieldID], [Expression], [Sequence], [Role], [SortDirection]) SELECT 'b9055838-ccf7-4c15-8999-139c285618d2', ei.[ID], 'B435276B-E6A5-4D7D-A5B1-A987D56620D4', NULL, 1, 'Key', 'ASC' FROM [${flyway:defaultSchema}].[EntityIndex] ei WHERE ei.[EntityID] = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND ei.[Name] = 'IDX_AUTO_MJ_FKEY_SchedulingHostPool_OwnerUserID' AND ei.[Status] = 'Active' AND NOT EXISTS (SELECT 1 FROM [${flyway:defaultSchema}].[EntityIndexField] existingField WHERE existingField.[EntityIndexID] = ei.[ID] AND existingField.[Sequence] = 1);

